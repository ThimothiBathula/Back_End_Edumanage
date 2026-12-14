const fs = require("fs");
const path = require("path");
const { getBackupTempRoot } = require("./config");

const DEFAULT_LOCK_STALE_MS = 2 * 60 * 60 * 1000; // 2 hours
const DRIVE_LOCK_FILENAME = ".edumanage-backup-in-progress.lock";

function isPidRunning(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Prevents overlapping backup jobs locally (exclusive lockfile) and optionally across
 * ephemeral Render containers via a lock marker file inside the Drive backup root folder.
 */
async function acquireBackupLock({
  lockFilePath = path.join(getBackupTempRoot(), "edumanage-pg-backup.lock"),
  staleMs = DEFAULT_LOCK_STALE_MS,
  drive = null,
  rootFolderId = null,
} = {}) {
  fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });

  const tryCreateLocal = () => {
    const payload = JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
    });
    fs.writeFileSync(lockFilePath, payload, { flag: "wx", mode: 0o600 });
  };

  try {
    tryCreateLocal();
  } catch (err) {
    if (err.code !== "EEXIST") throw err;

    let stale = false;
    try {
      const existing = JSON.parse(fs.readFileSync(lockFilePath, "utf8"));
      const age = Date.now() - new Date(existing.startedAt).getTime();
      if (Number.isNaN(age) || age > staleMs || !isPidRunning(existing.pid)) {
        stale = true;
      }
    } catch {
      stale = true;
    }

    if (!stale) {
      const overlapErr = new Error("Another backup job is already running on this host.");
      overlapErr.code = "BACKUP_IN_PROGRESS";
      throw overlapErr;
    }

    fs.rmSync(lockFilePath, { force: true });
    tryCreateLocal();
  }

  let driveLockFileId = null;

  if (drive && rootFolderId) {
    try {
      const listRes = await drive.files.list({
        q: `'${rootFolderId}' in parents and name = '${DRIVE_LOCK_FILENAME}' and trashed = false`,
        fields: "files(id,name,createdTime)",
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });

      const activeLocks = listRes.data.files || [];
      for (const lockObj of activeLocks) {
        const ageMs = Date.now() - new Date(lockObj.createdTime).getTime();
        if (!Number.isNaN(ageMs) && ageMs < staleMs) {
          fs.rmSync(lockFilePath, { force: true });
          const remoteErr = new Error(
            "An overlapping backup job holds the remote Google Drive lock marker."
          );
          remoteErr.code = "BACKUP_IN_PROGRESS";
          throw remoteErr;
        }
        // Clean stale lock marker
        await drive.files.delete({ fileId: lockObj.id, supportsAllDrives: true }).catch(() => {});
      }

      const lockRes = await drive.files.create({
        requestBody: {
          name: DRIVE_LOCK_FILENAME,
          parents: [rootFolderId],
          mimeType: "text/plain",
        },
        media: {
          mimeType: "text/plain",
          body: JSON.stringify({ startedAt: new Date().toISOString(), hostPid: process.pid }),
        },
        fields: "id",
        supportsAllDrives: true,
      });
      driveLockFileId = lockRes.data?.id || null;
    } catch (err) {
      fs.rmSync(lockFilePath, { force: true });
      throw err;
    }
  }

  let released = false;
  return {
    lockFilePath,
    driveLockFileId,
    async release() {
      if (released) return;
      released = true;
      try {
        fs.rmSync(lockFilePath, { force: true });
      } catch {
        // ignore local lock cleanup error
      }
      if (drive && driveLockFileId) {
        try {
          await drive.files.delete({ fileId: driveLockFileId, supportsAllDrives: true });
        } catch {
          // ignore remote lock cleanup error
        }
      }
    },
  };
}

module.exports = {
  DRIVE_LOCK_FILENAME,
  acquireBackupLock,
};
