const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const {
  BACKUP_TIERS,
  buildBackupFilename,
  determineTiersForDate,
  getRetentionCutoff,
  parseEncryptionKey,
  redactSecrets,
} = require("../backup/config");
const {
  PG_CUSTOM_DUMP_MAGIC,
  computeFileChecksums,
  encryptFile,
  decryptFile,
  generateEncryptionKey,
  verifyEncryptedBackup,
} = require("../backup/crypto");
const {
  ensureTierFolders,
  uploadEncryptedBackup,
  enforceRetentionPolicy,
} = require("../backup/googleDrive");
const { acquireBackupLock } = require("../backup/lock");
const { verifyCustomDumpIntegrity } = require("../backup/pgDump");
const { runBackupJob } = require("../backup/backupService");

describe("Automated PostgreSQL Backup System", () => {
  let tmpDir;
  let validKey;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "edumanage-backup-test-"));
    validKey = generateEncryptionKey();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("Encryption & decryption round-trip succeeds and rejects wrong key or tampered data", async () => {
    const plainPath = path.join(tmpDir, "sample.dump");
    const encPath = path.join(tmpDir, "sample.dump.enc");
    const decPath = path.join(tmpDir, "restored.dump");

    const samplePayload = Buffer.concat([
      PG_CUSTOM_DUMP_MAGIC,
      Buffer.from("-MOCK-PG-CUSTOM-ARCHIVE-PAYLOAD-1234567890", "utf8"),
    ]);
    fs.writeFileSync(plainPath, samplePayload);

    const encMeta = await encryptFile(plainPath, encPath, validKey);
    expect(encMeta.algorithm).toBe("aes-256-gcm");
    expect(fs.readFileSync(encPath).includes("MOCK-PG-CUSTOM-ARCHIVE")).toBe(false);

    const verifyMeta = await verifyEncryptedBackup(encPath, validKey);
    expect(verifyMeta.verified).toBe(true);

    await decryptFile(encPath, decPath, validKey);
    expect(fs.readFileSync(decPath)).toEqual(samplePayload);

    // Wrong key fails authentication
    const wrongKey = generateEncryptionKey();
    await expect(verifyEncryptedBackup(encPath, wrongKey)).rejects.toThrow(/integrity check failed/i);

    // Tampered ciphertext byte fails GCM authentication tag
    const tampered = fs.readFileSync(encPath);
    tampered[25] = tampered[25] ^ 0xff;
    fs.writeFileSync(encPath, tampered);
    await expect(decryptFile(encPath, path.join(tmpDir, "bad.dump"), validKey)).rejects.toThrow(
      /authentication failed/i
    );
  });

  test("parseEncryptionKey rejects short or weak keys and redactSecrets strips DB credentials", () => {
    expect(() => parseEncryptionKey("")).toThrow(/Missing BACKUP_ENCRYPTION_KEY/);
    expect(() => parseEncryptionKey("short-key")).toThrow(/Invalid BACKUP_ENCRYPTION_KEY/);
    expect(parseEncryptionKey(validKey).length).toBe(32);

    const leaked = "pg_dump failed on postgresql://postgres:SuperSecret99@db.supabase.co:5432/postgres";
    const safe = redactSecrets(leaked);
    expect(safe).not.toContain("SuperSecret99");
    expect(safe).toContain("postgresql://[REDACTED]:[REDACTED]@db.supabase.co:5432/postgres");
  });

  test("IST schedule resolution triggers daily, weekly (Sunday IST), and monthly (1st IST)", () => {
    // 2026-12-08T20:30:00Z = 2026-12-09 02:00:00 IST (Wednesday)
    expect(determineTiersForDate(new Date("2026-12-08T20:30:00Z"))).toEqual([BACKUP_TIERS.DAILY]);

    // 2026-12-05T20:30:00Z = 2026-12-06 02:00:00 IST (Sunday)
    expect(determineTiersForDate(new Date("2026-12-05T20:30:00Z"))).toEqual([
      BACKUP_TIERS.DAILY,
      BACKUP_TIERS.WEEKLY,
    ]);

    // 2026-11-30T20:30:00Z = 2026-12-01 02:00:00 IST (1st of month, Tuesday)
    expect(determineTiersForDate(new Date("2026-11-30T20:30:00Z"))).toEqual([
      BACKUP_TIERS.DAILY,
      BACKUP_TIERS.MONTHLY,
    ]);

    // 2026-10-31T20:30:00Z = 2026-11-01 02:00:00 IST (Sunday AND 1st of month)
    expect(determineTiersForDate(new Date("2026-10-31T20:30:00Z"))).toEqual([
      BACKUP_TIERS.DAILY,
      BACKUP_TIERS.WEEKLY,
      BACKUP_TIERS.MONTHLY,
    ]);
  });

  test("Google Drive folder creation, private upload & checksum verification", async () => {
    const plain = path.join(tmpDir, "enc.dump.enc");
    fs.writeFileSync(plain, Buffer.from("encrypted-bytes-content"));
    const sums = await computeFileChecksums(plain);

    const mockDrive = {
      files: {
        get: jest.fn(async ({ fileId }) => {
          if (fileId === "root-folder") {
            return { data: { id: "root-folder", name: "Backups", mimeType: "application/vnd.google-apps.folder", trashed: false } };
          }
          return {
            data: {
              id: "drv-file-1",
              name: "edumanage-daily.dump.enc",
              size: String(sums.size),
              md5Checksum: sums.md5,
              sha256Checksum: sums.sha256,
              trashed: false,
              permissions: [{ id: "p1", type: "user", role: "owner" }],
            },
          };
        }),
        list: jest.fn(async () => ({ data: { files: [] } })),
        create: jest.fn(async ({ requestBody, media }) => {
          if (media?.body) {
            for await (const _chunk of media.body) {
              // drain stream
            }
          }
          if (requestBody.mimeType === "application/vnd.google-apps.folder") {
            return { data: { id: `folder-${requestBody.name}`, name: requestBody.name } };
          }
          return { data: { id: "drv-file-1", name: requestBody.name } };
        }),
      },
      permissions: {
        list: jest.fn(async () => ({ data: { permissions: [{ id: "p1", type: "user", role: "owner" }] } })),
        delete: jest.fn(),
      },
    };

    const folders = await ensureTierFolders(mockDrive, "root-folder");
    expect(folders).toEqual({
      daily: "folder-daily",
      weekly: "folder-weekly",
      monthly: "folder-monthly",
    });

    const uploaded = await uploadEncryptedBackup({
      drive: mockDrive,
      folderId: folders.daily,
      localFilePath: plain,
      fileName: buildBackupFilename("daily", new Date("2026-12-11T00:00:00Z")),
      expectedSize: sums.size,
      expectedMd5: sums.md5,
      expectedSha256: sums.sha256,
      tier: "daily",
      dumpMeta: { tocEntries: 42 },
    });

    expect(uploaded.fileId).toBe("drv-file-1");
    expect(uploaded.sha256Checksum).toBe(sums.sha256);

    // Mismatched Drive checksum fails upload verification cleanly
    mockDrive.files.get.mockResolvedValueOnce({
      data: {
        id: "drv-file-2",
        name: "bad.dump.enc",
        size: String(sums.size),
        md5Checksum: "00000000000000000000000000000000",
        trashed: false,
        permissions: [],
      },
    });
    await expect(
      uploadEncryptedBackup({
        drive: mockDrive,
        folderId: folders.daily,
        localFilePath: plain,
        fileName: "bad.dump.enc",
        expectedSize: sums.size,
        expectedMd5: sums.md5,
        expectedSha256: sums.sha256,
        tier: "daily",
      })
    ).rejects.toThrow(/MD5 checksum mismatch/i);
  });

  test("Retention policy prunes expired backups (30d/12w/12m) without ever deleting the latest verified backup", async () => {
    const now = new Date("2026-12-11T02:00:00Z");
    expect(getRetentionCutoff("daily", now).toISOString()).toBe("2026-11-11T02:00:00.000Z");
    expect(getRetentionCutoff("weekly", now).toISOString()).toBe("2026-09-18T02:00:00.000Z");
    expect(getRetentionCutoff("monthly", now).toISOString()).toBe("2025-12-11T02:00:00.000Z");

    const deletedIds = [];
    const mockDrive = {
      files: {
        list: jest.fn(async () => ({
          data: {
            files: [
              // All files older than 30d; newest verified MUST stay protected!
              { id: "latest-verified-old", name: "edumanage-daily-3.dump.enc", createdTime: "2026-10-20T02:00:00Z", size: "100", appProperties: { verified: "true" } },
              { id: "expired-1", name: "edumanage-daily-2.dump.enc", createdTime: "2026-10-10T02:00:00Z", size: "100", appProperties: { verified: "true" } },
              { id: "expired-2", name: "edumanage-daily-1.dump.enc", createdTime: "2026-09-01T02:00:00Z", size: "100", appProperties: { verified: "true" } },
            ],
          },
        })),
        delete: jest.fn(async ({ fileId }) => {
          deletedIds.push(fileId);
        }),
      },
    };

    const result = await enforceRetentionPolicy({
      drive: mockDrive,
      folderId: "folder-daily",
      tier: "daily",
      now,
    });

    expect(result.latestVerifiedProtectedId).toBe("latest-verified-old");
    expect(result.deletedCount).toBe(2);
    expect(deletedIds).toEqual(["expired-1", "expired-2"]);
    expect(deletedIds).not.toContain("latest-verified-old");
  });

  test("Lock prevents overlapping backup jobs cleanly", async () => {
    const lockPath = path.join(tmpDir, "backup.lock");
    const first = await acquireBackupLock({ lockFilePath: lockPath });

    await expect(acquireBackupLock({ lockFilePath: lockPath })).rejects.toThrow(/already running/i);

    await first.release();
    const second = await acquireBackupLock({ lockFilePath: lockPath });
    await second.release();
  });

  test("Backup integrity check rejects non-PGDMP corrupt file", async () => {
    const corrupt = path.join(tmpDir, "corrupt.dump");
    fs.writeFileSync(corrupt, "NOT_A_PG_CUSTOM_ARCHIVE");
    await expect(verifyCustomDumpIntegrity({ dumpPath: corrupt })).rejects.toThrow(/PGDMP/);
  });

  test("runBackupJob executes dump -> verify -> encrypt -> upload -> prune and cleans up temp files", async () => {
    const tempRoot = path.join(tmpDir, "job-tmp");
    const logs = [];
    const mockLogger = {
      info: jest.fn((msg, meta) => logs.push({ level: "info", msg, meta })),
      error: jest.fn((msg, meta) => logs.push({ level: "error", msg, meta })),
    };

    const driveStore = { files: new Map(), folders: new Map() };
    const fakeDrive = {
      files: {
        get: jest.fn(async ({ fileId }) => {
          if (fileId === "root-folder") {
            return { data: { id: "root-folder", name: "Backups", mimeType: "application/vnd.google-apps.folder", trashed: false } };
          }
          const stored = driveStore.files.get(fileId);
          return { data: stored };
        }),
        list: jest.fn(async ({ q }) => {
          if (q.includes(".edumanage-backup-in-progress.lock")) return { data: { files: [] } };
          if (q.includes("application/vnd.google-apps.folder")) return { data: { files: [] } };
          return { data: { files: Array.from(driveStore.files.values()) } };
        }),
        create: jest.fn(async ({ requestBody, media }) => {
          if (requestBody.mimeType === "application/vnd.google-apps.folder") {
            const id = `dir-${requestBody.name}`;
            driveStore.folders.set(id, { id, name: requestBody.name });
            return { data: { id, name: requestBody.name } };
          }
          if (requestBody.name === ".edumanage-backup-in-progress.lock") {
            return { data: { id: "lock-1" } };
          }
          const chunks = [];
          for await (const c of media.body) chunks.push(c);
          const buf = Buffer.concat(chunks);
          const id = `file-${driveStore.files.size + 1}`;
          const md5 = crypto.createHash("md5").update(buf).digest("hex");
          const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
          const meta = {
            id,
            name: requestBody.name,
            size: String(buf.length),
            md5Checksum: md5,
            sha256Checksum: sha256,
            createdTime: new Date().toISOString(),
            trashed: false,
            appProperties: requestBody.appProperties,
            permissions: [{ id: "owner", type: "user", role: "owner" }],
          };
          driveStore.files.set(id, meta);
          return { data: meta };
        }),
        delete: jest.fn(async () => ({})),
      },
      permissions: {
        list: jest.fn(async () => ({ data: { permissions: [] } })),
        delete: jest.fn(),
      },
    };

    const result = await runBackupJob(
      {
        tier: "daily",
        encryptionKey: validKey,
        databaseUrl: "postgresql://postgres:Secret123@db.example.supabase.co:5432/postgres",
        tempRoot,
      },
      {
        logger: mockLogger,
        createDriveClient: () => ({ drive: fakeDrive, folderId: "root-folder" }),
        pgDump: {
          createCustomDump: async ({ outputPath }) => {
            fs.writeFileSync(outputPath, Buffer.concat([PG_CUSTOM_DUMP_MAGIC, Buffer.from("REAL-TABLE-DATA")]));
            return { pgDumpVersion: "pg_dump (PostgreSQL) 17.0", dumpSizeBytes: 20, outputPath };
          },
          verifyCustomDumpIntegrity: async () => ({ verified: true, tocEntries: 15, dumpSizeBytes: 20 }),
        },
      }
    );

    expect(result.success).toBe(true);
    expect(result.uploads).toHaveLength(1);
    expect(result.uploads[0].tier).toBe("daily");
    // Ensure zero leftover temp files remain on disk
    const leftover = fs.existsSync(tempRoot) ? fs.readdirSync(tempRoot) : [];
    expect(leftover).toEqual([]);
  });

  test("runBackupJob handles upload and DB failures safely and removes temp artifacts + redacts secrets", async () => {
    const tempRoot = path.join(tmpDir, "fail-tmp");
    const mockLogger = { info: jest.fn(), error: jest.fn() };
    const fakeDrive = {
      files: {
        list: jest.fn(async () => ({ data: { files: [] } })),
        create: jest.fn(async ({ requestBody }) => {
          if (requestBody.name === ".edumanage-backup-in-progress.lock") return { data: { id: "lock-f" } };
          throw new Error("Simulated Drive failure");
        }),
        delete: jest.fn(async () => ({})),
      },
    };

    await expect(
      runBackupJob(
        {
          tier: "daily",
          encryptionKey: validKey,
          databaseUrl: "postgresql://postgres:VerySecretPw@db.example.com:5432/postgres",
          tempRoot,
        },
        {
          logger: mockLogger,
          createDriveClient: () => ({ drive: fakeDrive, folderId: "root-folder" }),
          pgDump: {
            createCustomDump: async () => {
              throw new Error("pg_dump failed connecting to postgresql://postgres:VerySecretPw@db.example.com:5432/postgres");
            },
            verifyCustomDumpIntegrity: jest.fn(),
          },
        }
      )
    ).rejects.toThrow("postgresql://[REDACTED]:[REDACTED]@db.example.com:5432/postgres");

    expect(fs.readdirSync(tempRoot)).toEqual([]);
  });

  test("Manual restore script refuses execution without --approve-production-restore", () => {
    let errOutput = "";
    try {
      execFileSync("node", ["backup/restore.js", "--file-id=abc123"], {
        cwd: path.resolve(__dirname, ".."),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      errOutput = err.stderr || err.message;
    }
    expect(errOutput).toMatch(/--approve-production-restore/i);
  });
});
