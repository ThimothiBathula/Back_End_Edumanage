/**
 * Webhook Signature, Timestamp & Replay Verification Middleware (SEC-08)
 *
 * Supports both Edesy Voice Agent and Bland AI raw-body HMAC-SHA256 webhooks:
 * 1. Edesy Standard Webhook header: `X-Webhook-Signature: t=<unix_sec>,v1=<hex>`
 *    signed over `${t}.${rawBody}` using `EDESY_WEBHOOK_SECRET` (or `BLAND_AI_WEBHOOK_SECRET`).
 * 2. Edesy Classic headers: `X-Edesy-Signature: sha256=<hex>` + `X-Edesy-Timestamp: <unix>`
 *    signed over `${ts}.${rawBody}` (or rawBody) using `EDESY_WEBHOOK_SECRET`.
 * 3. Bland AI raw-body signature header: `X-Webhook-Signature: <hex>` (or `sha256=<hex>`)
 *    + optional `X-Webhook-Timestamp` using `BLAND_AI_WEBHOOK_SECRET`.
 */

const crypto = require("crypto");

const DEFAULT_TOLERANCE_SEC = 300;
const REPLAY_TTL_MS = 10 * 60 * 1000;
const MAX_REPLAY_ENTRIES = 5000;

const seenWebhookSignatures = new Map();

function pruneReplayCache(now = Date.now()) {
  for (const [key, expiresAt] of seenWebhookSignatures.entries()) {
    if (expiresAt <= now) {
      seenWebhookSignatures.delete(key);
    }
  }
}

function resetWebhookReplayCache() {
  seenWebhookSignatures.clear();
}

function parseTimestampMs(rawTs) {
  if (rawTs === undefined || rawTs === null || rawTs === "") return null;
  const trimmed = String(rawTs).trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? NaN : parsed;
}

function getConfiguredWebhookSecrets() {
  return [...new Set([
    process.env.EDESY_WEBHOOK_SECRET,
    process.env.BLAND_AI_WEBHOOK_SECRET
  ].filter((s) => typeof s === "string" && s.trim()))];
}

function safeHexEqual(hexA, hexB) {
  if (!/^[a-f0-9]{64}$/i.test(hexA) || !/^[a-f0-9]{64}$/i.test(hexB)) return false;
  const bufA = Buffer.from(hexA.toLowerCase(), "utf8");
  const bufB = Buffer.from(hexB.toLowerCase(), "utf8");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifyCallingWebhook(req, res, next) {
  const secrets = getConfiguredWebhookSecrets();
  if (secrets.length === 0) {
    return res.status(401).json({
      success: false,
      message: "Webhook authentication is not configured"
    });
  }

  const edesySigHeader = req.headers["x-edesy-signature"];
  const stdSigHeader = req.headers["x-webhook-signature"];
  const rawSigHeader = edesySigHeader || stdSigHeader;

  if (!rawSigHeader || typeof rawSigHeader !== "string" || !rawSigHeader.trim()) {
    return res.status(401).json({
      success: false,
      message: "Missing X-Webhook-Signature header"
    });
  }

  let rawBuffer;
  if (Buffer.isBuffer(req.rawBody)) {
    rawBuffer = req.rawBody;
  } else if (Buffer.isBuffer(req.body)) {
    rawBuffer = req.body;
    req.rawBody = rawBuffer;
  } else {
    return res.status(400).json({
      success: false,
      message: "Raw webhook body is required for signature verification"
    });
  }

  const toleranceSec = Math.max(1, Number(process.env.WEBHOOK_TIMESTAMP_TOLERANCE_SEC) || DEFAULT_TOLERANCE_SEC);
  let effectiveTs = req.headers["x-edesy-timestamp"] ?? req.headers["x-webhook-timestamp"];
  let providedSig = "";
  let isStructuredTimestampSig = false;

  // Format A: `t=<unix>,v1=<hex>` (Edesy subscription webhooks)
  const trimmedHeader = rawSigHeader.trim();
  if (/^t=[^,]+,\s*v1=[a-f0-9]{64}$/i.test(trimmedHeader)) {
    isStructuredTimestampSig = true;
    const parts = Object.fromEntries(trimmedHeader.split(",").map((kv) => kv.trim().split("=")));
    effectiveTs = parts.t;
    providedSig = parts.v1.toLowerCase();
  } else {
    providedSig = trimmedHeader.replace(/^sha256=/i, "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(providedSig)) {
      return res.status(401).json({
        success: false,
        message: "Malformed webhook signature"
      });
    }
  }

  // Validate timestamp if provided, embedded (`t=`), or required by env
  if (effectiveTs !== undefined) {
    const tsMs = parseTimestampMs(effectiveTs);
    if (tsMs === null || Number.isNaN(tsMs)) {
      return res.status(401).json({
        success: false,
        message: "Malformed webhook timestamp"
      });
    }
    const diffSec = Math.abs(Date.now() - tsMs) / 1000;
    if (diffSec > toleranceSec) {
      return res.status(401).json({
        success: false,
        message: "Expired webhook timestamp"
      });
    }
  } else if (process.env.WEBHOOK_REQUIRE_TIMESTAMP === "true") {
    return res.status(401).json({
      success: false,
      message: "Missing webhook timestamp header"
    });
  }

  // Verify HMAC-SHA256 against rawBody or `${timestamp}.${rawBody}`
  let matched = false;
  for (const secret of secrets) {
    if (edesySigHeader || isStructuredTimestampSig) {
      if (effectiveTs !== undefined) {
        const tsDotPayload = Buffer.concat([Buffer.from(`${String(effectiveTs).trim()}.`, "utf8"), rawBuffer]);
        const tsHex = crypto.createHmac("sha256", secret).update(tsDotPayload).digest("hex");
        if (safeHexEqual(providedSig, tsHex)) {
          matched = true;
          break;
        }
      }
      if (!isStructuredTimestampSig) {
        const rawHex = crypto.createHmac("sha256", secret).update(rawBuffer).digest("hex");
        if (safeHexEqual(providedSig, rawHex)) {
          matched = true;
          break;
        }
      }
    } else {
      const expectedHex = crypto.createHmac("sha256", secret).update(rawBuffer).digest("hex");
      if (safeHexEqual(providedSig, expectedHex)) {
        matched = true;
        break;
      }
    }
  }

  if (!matched) {
    return res.status(401).json({
      success: false,
      message: "Invalid webhook signature"
    });
  }

  // Replay protection
  const now = Date.now();
  pruneReplayCache(now);
  const replayKey = `${providedSig}:${effectiveTs ? String(effectiveTs).trim() : "notimestamp"}`;
  if (seenWebhookSignatures.has(replayKey)) {
    return res.status(409).json({
      success: false,
      replayed: true,
      message: "Replayed webhook event rejected"
    });
  }

  let parsedBody;
  try {
    const text = rawBuffer.toString("utf8").trim();
    if (!text) {
      return res.status(400).json({
        success: false,
        message: "Empty webhook payload"
      });
    }
    parsedBody = JSON.parse(text);
  } catch {
    return res.status(400).json({
      success: false,
      message: "Malformed JSON webhook payload"
    });
  }

  if (seenWebhookSignatures.size >= MAX_REPLAY_ENTRIES) {
    const firstKey = seenWebhookSignatures.keys().next().value;
    if (firstKey) seenWebhookSignatures.delete(firstKey);
  }
  seenWebhookSignatures.set(replayKey, now + REPLAY_TTL_MS);

  req.body = parsedBody;
  next();
}

module.exports = verifyCallingWebhook;
module.exports.resetWebhookReplayCache = resetWebhookReplayCache;
