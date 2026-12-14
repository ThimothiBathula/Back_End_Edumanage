const os = require("os");
const path = require("path");

const BACKUP_TIERS = Object.freeze({
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
});

const RETENTION_POLICY = Object.freeze({
  daily: { days: 30, label: "30 days" },
  weekly: { weeks: 12, label: "12 weeks" },
  monthly: { months: 12, label: "12 months" },
});

const BACKUP_TIMEZONE = "Asia/Kolkata";

function redactSecrets(text) {
  if (typeof text !== "string") return text;
  return text
    .replace(/(postgres(?:ql)?):\/\/([^:\s]+):([^@\s]+)@/gi, "$1://[REDACTED]:[REDACTED]@")
    .replace(/Bearer\s+[A-Za-z0-9\-_.=/+]+/gi, "Bearer [REDACTED]")
    .replace(/(client_secret|refresh_token|access_token|password)=([^&\s]+)/gi, "$1=[REDACTED]");
}

function parseEncryptionKey(rawKey) {
  const value = String(rawKey || "").trim();
  if (!value) {
    throw new Error("Missing BACKUP_ENCRYPTION_KEY environment variable.");
  }

  // Prefer 64 hex chars (256-bit raw key)
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, "hex");
  }

  // Also support 32-byte base64 key
  if (/^[A-Za-z0-9+/=]{43,44}$/.test(value)) {
    const buf = Buffer.from(value, "base64");
    if (buf.length === 32) {
      return buf;
    }
  }

  throw new Error(
    "Invalid BACKUP_ENCRYPTION_KEY format. Expected a 64-character hex string or 32-byte base64 key (256 bits)."
  );
}

function resolveDatabaseUrl(env = process.env) {
  const url = String(env.BACKUP_DATABASE_URL || env.DIRECT_URL || env.DATABASE_URL || "").trim();
  if (!url) {
    throw new Error("Missing database connection URL (set BACKUP_DATABASE_URL, DIRECT_URL, or DATABASE_URL).");
  }
  if (!/^postgres(ql)?:\/\//i.test(url)) {
    throw new Error("Invalid PostgreSQL connection URL scheme.");
  }
  return url;
}

function resolveGoogleOAuthConfig(env = process.env) {
  const clientId = String(env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = String(env.GOOGLE_CLIENT_SECRET || "").trim();
  const redirectUri = String(
    env.GOOGLE_REDIRECT_URI || "https://developers.google.com/oauthplayground"
  ).trim();
  const refreshToken = String(env.GOOGLE_REFRESH_TOKEN || "").trim();
  const folderId = String(env.GOOGLE_DRIVE_FOLDER_ID || "").trim();

  const missing = [];
  if (!clientId) missing.push("GOOGLE_CLIENT_ID");
  if (!clientSecret) missing.push("GOOGLE_CLIENT_SECRET");
  if (!refreshToken) missing.push("GOOGLE_REFRESH_TOKEN");
  if (!folderId) missing.push("GOOGLE_DRIVE_FOLDER_ID");

  if (missing.length > 0) {
    const err = new Error(`Missing required Google Drive OAuth environment variables: ${missing.join(", ")}`);
    err.code = "MISSING_GOOGLE_CONFIG";
    err.missingKeys = missing;
    throw err;
  }

  return { clientId, clientSecret, redirectUri, refreshToken, folderId };
}

/**
 * Resolves which backup tiers should run for a given timestamp evaluated in IST (Asia/Kolkata).
 * - Daily: every day
 * - Weekly: Sunday in IST
 * - Monthly: 1st day of month in IST
 */
function determineTiersForDate(date = new Date(), timezone = BACKUP_TIMEZONE) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    day: "numeric",
  }).formatToParts(date);

  const weekday = parts.find((p) => p.type === "weekday")?.value;
  const dayOfMonth = Number(parts.find((p) => p.type === "day")?.value);

  const tiers = [BACKUP_TIERS.DAILY];
  if (weekday === "Sun") {
    tiers.push(BACKUP_TIERS.WEEKLY);
  }
  if (dayOfMonth === 1) {
    tiers.push(BACKUP_TIERS.MONTHLY);
  }
  return tiers;
}

function getBackupTempRoot(env = process.env) {
  return path.resolve(env.BACKUP_TEMP_DIR || os.tmpdir());
}

function buildBackupFilename(tier, date = new Date()) {
  const iso = date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const stamp = iso.replace("T", "-");
  return `edumanage-${tier}-${stamp}.dump.enc`;
}

function getRetentionCutoff(tier, now = new Date()) {
  const ref = new Date(now.getTime());
  if (tier === BACKUP_TIERS.DAILY) {
    ref.setUTCDate(ref.getUTCDate() - RETENTION_POLICY.daily.days);
    return ref;
  }
  if (tier === BACKUP_TIERS.WEEKLY) {
    ref.setUTCDate(ref.getUTCDate() - RETENTION_POLICY.weekly.weeks * 7);
    return ref;
  }
  if (tier === BACKUP_TIERS.MONTHLY) {
    ref.setUTCMonth(ref.getUTCMonth() - RETENTION_POLICY.monthly.months);
    return ref;
  }
  throw new Error(`Unsupported retention tier: ${tier}`);
}

module.exports = {
  BACKUP_TIERS,
  RETENTION_POLICY,
  BACKUP_TIMEZONE,
  redactSecrets,
  parseEncryptionKey,
  resolveDatabaseUrl,
  resolveGoogleOAuthConfig,
  determineTiersForDate,
  getBackupTempRoot,
  buildBackupFilename,
  getRetentionCutoff,
};
