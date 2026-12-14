require("dotenv").config();

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const {
  getBackupTempRoot,
  parseEncryptionKey,
  redactSecrets,
  resolveDatabaseUrl,
} = require("./config");
const { decryptFile, computeFileChecksums } = require("./crypto");
const { createDriveClient, downloadBackupFile } = require("./googleDrive");
const { findBinary, verifyCustomDumpIntegrity } = require("./pgDump");

function parseRestoreArgs(argv) {
  const opts = {
    fileId: "",
    approveRestore: false,
    dryRun: false,
    targetDbUrl: "",
  };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith("--file-id=")) opts.fileId = arg.slice("--file-id=".length).trim();
    else if (arg === "--approve-production-restore") opts.approveRestore = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg.startsWith("--target-db=")) opts.targetDbUrl = arg.slice("--target-db=".length).trim();
  }
  return opts;
}

async function runRestore() {
  const args = parseRestoreArgs(process.argv);

  if (!args.fileId) {
    throw new Error("Missing required --file-id=<GOOGLE_DRIVE_FILE_ID>.");
  }

  // Enforce explicit manual approval safeguard (Security rule 6)
  if (!args.dryRun && !args.approveRestore) {
    throw new Error(
      "Manual restoration aborted: pass --approve-production-restore explicitly after human review (or use --dry-run to decrypt & inspect TOC only)."
    );
  }

  const encryptionKey = process.env.BACKUP_ENCRYPTION_KEY;
  parseEncryptionKey(encryptionKey);

  const runDir = path.join(getBackupTempRoot(), `edumanage-restore-${crypto.randomBytes(6).toString("hex")}`);
  const encPath = path.join(runDir, "downloaded.dump.enc");
  const decPath = path.join(runDir, "restored.dump");

  try {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });

    const { drive } = createDriveClient();
    const remoteMeta = await downloadBackupFile(drive, args.fileId, encPath);

    const localChecksums = await computeFileChecksums(encPath);
    if (remoteMeta.md5Checksum && localChecksums.md5 !== remoteMeta.md5Checksum) {
      throw new Error("Downloaded encrypted backup failed MD5 integrity check.");
    }
    if (remoteMeta.appProperties?.sha256 && localChecksums.sha256 !== remoteMeta.appProperties.sha256) {
      throw new Error("Downloaded encrypted backup failed SHA-256 metadata integrity check.");
    }

    await decryptFile(encPath, decPath, encryptionKey);
    const toc = await verifyCustomDumpIntegrity({ dumpPath: decPath });

    if (args.dryRun) {
      console.log(
        JSON.stringify({
          status: "dry_run_verified",
          fileId: args.fileId,
          name: remoteMeta.name,
          tocEntries: toc.tocEntries,
          sha256: localChecksums.sha256,
        })
      );
      return;
    }

    const dbUrl = args.targetDbUrl || resolveDatabaseUrl(process.env);
    const pgRestoreBin = findBinary(process.env.PG_RESTORE_BIN, "pg_restore");

    await new Promise((resolve, reject) => {
      const child = spawn(
        pgRestoreBin,
        ["--clean", "--if-exists", "--no-owner", "--no-acl", `--dbname=${dbUrl}`, decPath],
        { shell: false, stdio: ["ignore", "pipe", "pipe"] }
      );
      let stderr = "";
      child.stderr.on("data", (d) => {
        if (stderr.length < 16384) stderr += d.toString("utf8");
      });
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new Error(`pg_restore failed with exit code ${code}: ${redactSecrets(stderr)}`));
          return;
        }
        resolve();
      });
    });

    console.log(JSON.stringify({ status: "restored", fileId: args.fileId, name: remoteMeta.name }));
  } finally {
    try {
      fs.rmSync(runDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

runRestore().catch((err) => {
  console.error(`[Restore Error] ${redactSecrets(err.message || String(err))}`);
  process.exit(1);
});
