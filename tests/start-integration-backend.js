/**
 * Integration Test Backend Server Entrypoint
 *
 * - Connects exclusively to the isolated PostgreSQL test database (never production .env).
 * - Mocks external email (Nodemailer), SMS (SMS_PROVIDER=mock), AI voice (simulation engine),
 *   and Cloudinary credentials so ZERO real external network calls are made.
 */

const fs = require("fs");
const path = require("path");

// Force isolated test DB & safe mocked external providers BEFORE loading app/config modules
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || "postgresql://postgres@127.0.0.1:5439/edumanage_test";
process.env.TEST_DATABASE_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = process.env.JWT_SECRET || "integration-test-jwt-secret";
process.env.CORS_ORIGIN = process.env.CORS_ORIGIN || "http://localhost:5173";
process.env.SMS_PROVIDER = "mock";
process.env.BLAND_AI_API_KEY = "";
process.env.CLOUDINARY_CLOUD_NAME = "";
process.env.CLOUDINARY_API_KEY = "";
process.env.CLOUDINARY_API_SECRET = "";
process.env.EMAIL_USER = "noreply@edumanage-test.local";
process.env.EMAIL_PASS = "mock-pass";

const emailLogPath =
  process.env.MOCK_EMAIL_LOG ||
  path.join(__dirname, "..", "..", ".integration-mock-emails.jsonl");

try {
  fs.writeFileSync(emailLogPath, "", "utf8");
} catch {
  // Ignore if not writable
}

// Prevent localhost automated Playwright suite from hitting per-IP 200 req/min rate limit across 6 roles
const rateLimitPath = require.resolve("express-rate-limit");
const realRateLimit = require(rateLimitPath);
const patchedRateLimit = (opts = {}) => realRateLimit({ ...opts, max: 10000 });
Object.assign(patchedRateLimit, realRateLimit);
require.cache[rateLimitPath].exports = patchedRateLimit;

// Intercept nodemailer BEFORE utils/sendEmail.js is required by app.js
const nodemailer = require("nodemailer");
nodemailer.createTransport = () => ({
  sendMail: async (mailOptions) => {
    const entry = {
      timestamp: new Date().toISOString(),
      to: mailOptions.to,
      subject: mailOptions.subject,
      text: mailOptions.text,
    };
    try {
      fs.appendFileSync(emailLogPath, JSON.stringify(entry) + "\n", "utf8");
    } catch {
      // ignore
    }
    return { messageId: `mock-msg-${Date.now()}`, accepted: [mailOptions.to] };
  },
});

const app = require("../app");
const PORT = Number(process.env.PORT || 5000);

const server = app.listen(PORT, () => {
  console.log(`INTEGRATION_BACKEND_READY http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
