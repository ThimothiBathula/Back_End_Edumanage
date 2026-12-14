/**
 * Tests for Centralized Winston Logging, Redaction, Daily Rotation & 30d Retention (OBS-01)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { createAppLogger, redactSensitiveData } = require("../utils/logger");

describe("Centralized Winston Structured Logging (OBS-01)", () => {
  let tempDir;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "edumanage-logs-"));
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore Windows handle timing on cleanup
    }
  });

  test("Writes structured JSON application and error logs with daily date pattern and 30d retention config", async () => {
    const bundle = createAppLogger({ logDir: tempDir, level: "debug", enableConsole: false });

    bundle.logger.info("Server booted cleanly", { port: 5000, service: "edumanage" });
    bundle.logger.error("Unhandled failure during export", {
      error: new Error("Simulated export failure"),
      requestPath: "/api/fees/export",
    });

    // Wait briefly for stream flush and close transports cleanly before inspecting files
    await new Promise((r) => setTimeout(r, 250));
    await Promise.all(
      bundle.transports.map(
        (t) =>
          new Promise((resolve) => {
            if (typeof t.close === "function") {
              t.on("finish", resolve);
              t.close();
              setTimeout(resolve, 200);
            } else {
              resolve();
            }
          })
      )
    );

    const files = fs.readdirSync(tempDir);
    const appLog = files.find((f) => f.startsWith("application-") && f.endsWith(".log"));
    const errLog = files.find((f) => f.startsWith("error-") && f.endsWith(".log"));

    expect(appLog).toBeDefined();
    expect(errLog).toBeDefined();

    const appContent = fs.readFileSync(path.join(tempDir, appLog), "utf8");
    const errContent = fs.readFileSync(path.join(tempDir, errLog), "utf8");

    expect(appContent).toContain("Server booted cleanly");
    expect(errContent).toContain("Simulated export failure");

    // Verify daily rotation & 30-day automatic cleanup settings on file-stream transports
    const rotateTransports = bundle.transports.filter((t) => t.options);
    expect(rotateTransports.length).toBe(2);
    for (const rt of rotateTransports) {
      expect(rt.options.datePattern).toBe("YYYY-MM-DD");
      expect(rt.options.maxFiles).toBe("30d");
    }
  });

  test("Redacts passwords, JWTs, cookies, OTPs, secrets, DB URLs, parent PII and payment details", () => {
    const payload = {
      password: "SuperSecretPassword!",
      accessToken: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
      cookie: "accessToken=secretjwt123; HttpOnly",
      otp: "482910",
      bland_ai_api_key: "sk-live-bland-999",
      webhookSecret: "whsec-12345",
      database_url: "postgresql://dbuser:topsecret@ep-db.neon.tech/neondb",
      parentPhone: "9876543210",
      fatherName: "Rajesh Rao",
      utrNumber: "UTR99887766",
      transactionId: "TXN55443322",
      safeField: "Class 10-A",
      error: new Error("Failed connecting to postgresql://admin:pw123@host/db with Bearer eyJabc.def.ghi"),
    };

    const clean = redactSensitiveData(payload);

    expect(clean.password).toBe("[REDACTED]");
    expect(clean.accessToken).toBe("[REDACTED]");
    expect(clean.cookie).toBe("[REDACTED]");
    expect(clean.otp).toBe("[REDACTED]");
    expect(clean.bland_ai_api_key).toBe("[REDACTED]");
    expect(clean.webhookSecret).toBe("[REDACTED]");
    expect(clean.database_url).toBe("[REDACTED]");
    expect(clean.parentPhone).toBe("[REDACTED]");
    expect(clean.fatherName).toBe("[REDACTED]");
    expect(clean.utrNumber).toBe("[REDACTED]");
    expect(clean.transactionId).toBe("[REDACTED]");
    expect(clean.safeField).toBe("Class 10-A");
    expect(clean.error.message).not.toContain("pw123");
    expect(clean.error.message).not.toContain("eyJabc.def.ghi");
    expect(clean.error.message).toContain("[REDACTED]");
  });

  test("Does not crash when log directory creation fails or transport emits an error", () => {
    // Point to an invalid path containing null byte -> forces mkdirSync failure safely
    const bundle = createAppLogger({ logDir: "\0invalid-dir", enableConsole: false });
    expect(() => bundle.logger.info("Safe fallback log")).not.toThrow();
    expect(() => bundle.logger.emit("error", new Error("transport write failure"))).not.toThrow();
  });
});
