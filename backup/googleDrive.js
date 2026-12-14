const fs = require("fs");
const { google } = require("googleapis");
const {
  BACKUP_TIERS,
  getRetentionCutoff,
  resolveGoogleOAuthConfig,
  redactSecrets,
} = require("./config");

const DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive"];

function createOAuth2Client({ clientId, clientSecret, redirectUri, refreshToken }) {
  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  if (refreshToken) {
    oauth2Client.setCredentials({ refresh_token: refreshToken });
  }
  return oauth2Client;
}

function createDriveClient(env = process.env) {
  const cfg = resolveGoogleOAuthConfig(env);
  const auth = createOAuth2Client(cfg);
  const drive = google.drive({ version: "v3", auth });
  return { drive, auth, folderId: cfg.folderId };
}

async function verifyFolderAccess(drive, folderId) {
  try {
    const res = await drive.files.get({
      fileId: folderId,
      fields: "id,name,mimeType,trashed,shared",
      supportsAllDrives: true,
    });
    const folder = res.data;
    if (!folder || folder.trashed) {
      throw new Error("Target Google Drive backup folder is trashed or unavailable.");
    }
    if (folder.mimeType !== "application/vnd.google-apps.folder") {
      throw new Error("GOOGLE_DRIVE_FOLDER_ID does not reference a Google Drive folder.");
    }
    return folder;
  } catch (err) {
    throw new Error(`Google Drive folder verification failed: ${redactSecrets(err.message)}`);
  }
}

async function findOrCreateSubfolder(drive, parentFolderId, folderName) {
  const escapedName = folderName.replace(/'/g, "\\'");
  const listRes = await drive.files.list({
    q: `'${parentFolderId}' in parents and name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id,name)",
    spaces: "drive",
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });

  if (listRes.data.files && listRes.data.files.length > 0) {
    return listRes.data.files[0];
  }

  const createRes = await drive.files.create({
    requestBody: {
      name: folderName,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentFolderId],
    },
    fields: "id,name",
    supportsAllDrives: true,
  });
  return createRes.data;
}

async function ensureTierFolders(drive, rootFolderId) {
  await verifyFolderAccess(drive, rootFolderId);
  const [daily, weekly, monthly] = await Promise.all([
    findOrCreateSubfolder(drive, rootFolderId, BACKUP_TIERS.DAILY),
    findOrCreateSubfolder(drive, rootFolderId, BACKUP_TIERS.WEEKLY),
    findOrCreateSubfolder(drive, rootFolderId, BACKUP_TIERS.MONTHLY),
  ]);
  return {
    daily: daily.id,
    weekly: weekly.id,
    monthly: monthly.id,
  };
}

async function assertPrivatePermissions(drive, fileId, fileMeta) {
  let permissions = fileMeta.permissions;
  if (!permissions) {
    const permRes = await drive.permissions.list({
      fileId,
      fields: "permissions(id,type,role)",
      supportsAllDrives: true,
    });
    permissions = permRes.data.permissions || [];
  }

  const publicPerms = permissions.filter((p) => p.type === "anyone");
  for (const pub of publicPerms) {
    await drive.permissions.delete({
      fileId,
      permissionId: pub.id,
      supportsAllDrives: true,
    });
  }

  return publicPerms.length === 0;
}

async function uploadEncryptedBackup({
  drive,
  folderId,
  localFilePath,
  fileName,
  expectedSize,
  expectedMd5,
  expectedSha256,
  tier,
  dumpMeta = {},
}) {
  const mediaStream = fs.createReadStream(localFilePath);
  let uploaded;
  try {
    const createRes = await drive.files.create({
      requestBody: {
        name: fileName,
        parents: [folderId],
        description: `Encrypted EduManage Pro PostgreSQL ${tier} backup (AES-256-GCM + pg_dump custom format)`,
        appProperties: {
          tier: String(tier),
          encrypted: "true",
          encryptionAlg: "aes-256-gcm",
          format: "pg_custom",
          sha256: String(expectedSha256),
          md5: String(expectedMd5),
          verified: "true",
          tocEntries: String(dumpMeta.tocEntries || ""),
          createdAtIso: new Date().toISOString(),
        },
      },
      media: {
        mimeType: "application/octet-stream",
        body: mediaStream,
      },
      fields: "id,name,size,md5Checksum,sha256Checksum,parents,trashed,shared,createdTime,appProperties",
      supportsAllDrives: true,
    });
    uploaded = createRes.data;
  } finally {
    if (!mediaStream.destroyed) {
      mediaStream.destroy();
    }
  }
  if (!uploaded?.id) {
    throw new Error("Google Drive upload did not return a file ID.");
  }

  // Re-fetch metadata from Drive to verify committed upload integrity and privacy
  const verifyRes = await drive.files.get({
    fileId: uploaded.id,
    fields: "id,name,size,md5Checksum,sha256Checksum,parents,trashed,shared,createdTime,permissions,appProperties",
    supportsAllDrives: true,
  });

  const remote = verifyRes.data;
  if (!remote || remote.trashed) {
    throw new Error("Uploaded backup file is missing or trashed on Google Drive.");
  }
  if (Number(remote.size) !== Number(expectedSize)) {
    throw new Error(`Uploaded file size mismatch: expected ${expectedSize} bytes, got ${remote.size}.`);
  }
  if (remote.md5Checksum && expectedMd5 && remote.md5Checksum !== expectedMd5) {
    throw new Error("Uploaded file MD5 checksum mismatch against local encrypted backup.");
  }
  if (remote.sha256Checksum && expectedSha256 && remote.sha256Checksum !== expectedSha256) {
    throw new Error("Uploaded file SHA-256 checksum mismatch against local encrypted backup.");
  }

  await assertPrivatePermissions(drive, remote.id, remote);

  return {
    fileId: remote.id,
    name: remote.name,
    size: Number(remote.size),
    md5Checksum: remote.md5Checksum || expectedMd5,
    sha256Checksum: remote.sha256Checksum || expectedSha256,
    createdTime: remote.createdTime,
    tier,
  };
}

/**
 * Deletes expired backups in a tier folder while NEVER deleting the latest verified backup
 * (or any ID explicitly listed in protectedFileIds).
 */
async function enforceRetentionPolicy({
  drive,
  folderId,
  tier,
  now = new Date(),
  protectedFileIds = [],
}) {
  const cutoff = getRetentionCutoff(tier, now);
  const allFiles = [];
  let pageToken;

  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`,
      fields: "nextPageToken,files(id,name,createdTime,size,appProperties)",
      orderBy: "createdTime desc",
      pageSize: 100,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    if (res.data.files) {
      allFiles.push(...res.data.files);
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);

  const sorted = [...allFiles].sort(
    (a, b) => new Date(b.createdTime).getTime() - new Date(a.createdTime).getTime()
  );

  // Never delete the latest verified backup even if its timestamp is older than the cutoff
  const latestVerified = sorted.find(
    (f) =>
      f.name?.endsWith(".dump.enc") &&
      (f.appProperties?.verified === "true" || Number(f.size) > 0)
  );

  const protectedSet = new Set(protectedFileIds.filter(Boolean));
  if (latestVerified?.id) {
    protectedSet.add(latestVerified.id);
  }

  const deleted = [];
  const skippedProtected = [];

  for (const file of sorted) {
    if (!file.name || !file.name.endsWith(".dump.enc")) continue;
    const createdAt = new Date(file.createdTime);
    if (Number.isNaN(createdAt.getTime()) || createdAt >= cutoff) {
      continue;
    }

    if (protectedSet.has(file.id)) {
      skippedProtected.push({ id: file.id, name: file.name, createdTime: file.createdTime });
      continue;
    }

    await drive.files.delete({
      fileId: file.id,
      supportsAllDrives: true,
    });
    deleted.push({ id: file.id, name: file.name, createdTime: file.createdTime });
  }

  return {
    tier,
    cutoffIso: cutoff.toISOString(),
    totalExamined: sorted.length,
    latestVerifiedProtectedId: latestVerified?.id || null,
    deletedCount: deleted.length,
    deleted,
    skippedProtected,
  };
}

async function downloadBackupFile(drive, fileId, destPath) {
  const meta = await drive.files.get({
    fileId,
    fields: "id,name,size,md5Checksum,sha256Checksum,trashed,appProperties",
    supportsAllDrives: true,
  });

  if (!meta.data || meta.data.trashed) {
    throw new Error("Backup file not found or trashed in Google Drive.");
  }

  const res = await drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "stream" }
  );

  await new Promise((resolve, reject) => {
    const writeStream = fs.createWriteStream(destPath, { mode: 0o600 });
    res.data.on("error", reject);
    writeStream.on("error", reject);
    writeStream.on("finish", resolve);
    res.data.pipe(writeStream);
  });

  return meta.data;
}

module.exports = {
  DRIVE_SCOPES,
  createOAuth2Client,
  createDriveClient,
  verifyFolderAccess,
  findOrCreateSubfolder,
  ensureTierFolders,
  assertPrivatePermissions,
  uploadEncryptedBackup,
  enforceRetentionPolicy,
  downloadBackupFile,
};
