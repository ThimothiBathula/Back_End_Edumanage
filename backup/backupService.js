const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const logger = require("../utils/logger");
const {
  BACKUP_TIERS,
  buildBackupFilename,
  determineTiersForDate,
  getBackupTempRoot,
  parseEncryptionKey,
  redactSecrets,
  resolveDatabaseUrl,
} = require("./config");
const {
  computeFileChecksums,
  encryptFile,
  verifyEncryptedBackup,
} = require("./crypto");
const {
  createCustomDump,
  verifyCustomDumpIntegrity,
} = require("./pgDump");
const {
  createDriveClient,
  ensureTierFolders,
  uploadEncryptedBackup,
  enforceRetentionPolicy,
} = require("./googleDrive");
const { acquireBackupLock } = require("./lock");

/**
 * Executes a full end-to-end encrypted PostgreSQL backup cycle:
 *   1. Validate config & encryption key before opening DB connections
 *   2. Acquire overlap prevention lock (local + Drive root lock marker)
 *   3. Create PostgreSQL custom-format dump (`pg_dump -Fc`) in isolated temp dir
 *   4. Verify dump integrity (`PGDMP` header + `pg_restore --list` non-empty TOC)
 *   5. Encrypt dump using AES-256-GCM (`EDUBKP01`), delete plaintext `.dump` immediately
 *   6. Verify encrypted artifact integrity (AES-256-GCM auth tag + decrypted PGDMP header in memory)
 *   7. Ensure `daily`, `weekly`, `monthly` folders exist in private Google Drive folder
 *   8. Upload encrypted archive to each due tier folder & verify size/MD5/SHA256/privacy on Drive
 *   9. Enforce retention policy (30d daily / 12w weekly / 12m monthly) protecting latest verified backup
 *  10. Delete all temporary files and release lock in `finally`
 */
async function runBackupJob(options = {}, deps = {}) {
  const {
    tier = "auto",
    skipRetention = false,
    now = new Date(),
  } = options;

  const log = deps.logger || logger;
  const pgDumpImpl = deps.pgDump || { createCustomDump, verifyCustomDumpIntegrity };
  const cryptoImpl = deps.crypto || { computeFileChecksums, encryptFile, verifyEncryptedBackup };
  const lockImpl = deps.lock || { acquireBackupLock };
  const driveFactory = deps.createDriveClient || createDriveClient;
  const driveOps = deps.driveOps || {
    ensureTierFolders,
    uploadEncryptedBackup,
    enforceRetentionPolicy,
  };

  // Validate encryption key and DB URL upfront so misconfiguration fails fast with zero side effects
  const encryptionKey = options.encryptionKey || process.env.BACKUP_ENCRYPTION_KEY;
  parseEncryptionKey(encryptionKey);
  const databaseUrl = options.databaseUrl || resolveDatabaseUrl(process.env);

  const dueTiers =
    tier === "auto"
      ? determineTiersForDate(now)
      : [tier].filter((t) => Object.values(BACKUP_TIERS).includes(t));

  if (dueTiers.length === 0) {
    throw new Error(`Invalid backup tier "${tier}". Expected auto, daily, weekly, or monthly.`);
  }

  const { drive, folderId: rootFolderId } = driveFactory();
  const runId = crypto.randomBytes(6).toString("hex");
  const tempRoot = options.tempRoot || getBackupTempRoot();
  const runTempDir = path.join(tempRoot, `edumanage-backup-${runId}`);
  const plainDumpPath = path.join(runTempDir, "backup.dump");
  const encryptedPath = path.join(runTempDir, "backup.dump.enc");

  let lockHandle = null;

  try {
    log.info("Database backup job starting", {
      runId,
      tiers: dueTiers,
      timestamp: now.toISOString(),
    });

    lockHandle = await lockImpl.acquireBackupLock({
      lockFilePath: options.lockFilePath || path.join(tempRoot, "edumanage-pg-backup.lock"),
      drive,
      rootFolderId,
    });

    fs.mkdirSync(runTempDir, { recursive: true, mode: 0o700 });

    // Step 1: pg_dump custom format
    const dumpResult = await pgDumpImpl.createCustomDump({
      databaseUrl,
      outputPath: plainDumpPath,
    });

    // Step 2: Verify pg_dump archive integrity
    const integrityResult = await pgDumpImpl.verifyCustomDumpIntegrity({
      dumpPath: plainDumpPath,
    });

    // Step 3: Encrypt before any network/upload step
    const encResult = await cryptoImpl.encryptFile(plainDumpPath, encryptedPath, encryptionKey);

    // Delete unencrypted plaintext dump immediately after encryption succeeds
    if (fs.existsSync(plainDumpPath)) {
      fs.rmSync(plainDumpPath, { force: true });
    }

    // Step 4: Verify encrypted archive authentication tag & decrypted magic bytes in memory
    await cryptoImpl.verifyEncryptedBackup(encryptedPath, encryptionKey, {
      expectPgDumpHeader: options.expectPgDumpHeader !== false,
    });

    const checksums = await cryptoImpl.computeFileChecksums(encryptedPath);

    // Step 5: Ensure private Drive folders exist
    const tierFolders = await driveOps.ensureTierFolders(drive, rootFolderId);

    const uploads = [];
    const retentionResults = [];

    // Step 6: Upload & verify per due tier, then prune expired tier backups safely
    for (const currentTier of dueTiers) {
      const targetFolderId = tierFolders[currentTier];
      if (!targetFolderId) {
        throw new Error(`Missing target Google Drive folder ID for tier "${currentTier}".`);
      }

      const fileName = buildBackupFilename(currentTier, now);
      const uploaded = await driveOps.uploadEncryptedBackup({
        drive,
        folderId: targetFolderId,
        localFilePath: encryptedPath,
        fileName,
        expectedSize: checksums.size,
        expectedMd5: checksums.md5,
        expectedSha256: checksums.sha256,
        tier: currentTier,
        dumpMeta: integrityResult,
      });

      uploads.push(uploaded);
      log.info("Encrypted backup uploaded and verified on Google Drive", {
        runId,
        tier: currentTier,
        fileId: uploaded.fileId,
        fileName: uploaded.name,
        size: uploaded.size,
        sha256: uploaded.sha256Checksum,
      });

      if (!skipRetention) {
        const pruneSummary = await driveOps.enforceRetentionPolicy({
          drive,
          folderId: targetFolderId,
          tier: currentTier,
          now,
          protectedFileIds: [uploaded.fileId],
        });
        retentionResults.push(pruneSummary);
        log.info("Backup retention policy enforced", {
          runId,
          tier: currentTier,
          deletedCount: pruneSummary.deletedCount,
          latestVerifiedProtectedId: pruneSummary.latestVerifiedProtectedId,
        });
      }
    }

    return {
      success: true,
      runId,
      tiers: dueTiers,
      dumpResult: {
        pgDumpVersion: dumpResult.pgDumpVersion,
        dumpSizeBytes: dumpResult.dumpSizeBytes,
        tocEntries: integrityResult.tocEntries,
      },
      encryptedResult: {
        algorithm: encResult.algorithm,
        size: checksums.size,
        md5: checksums.md5,
        sha256: checksums.sha256,
      },
      uploads,
      retentionResults,
    };
  } catch (err) {
    const safeMsg = redactSecrets(err.message || "Unknown backup failure");
    log.error("Database backup job failed", {
      runId,
      errorCode: err.code || null,
      message: safeMsg,
    });
    const safeErr = new Error(safeMsg);
    safeErr.code = err.code;
    throw safeErr;
  } finally {
    // Always remove temporary plaintext/encrypted artifacts from disk
    try {
      fs.rmSync(runTempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
    if (lockHandle) {
      await lockHandle.release();
    }
  }
}

module.exports = {
  runBackupJob,
};
