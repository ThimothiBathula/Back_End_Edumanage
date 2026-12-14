/**
 * Non-blocking HTTP Request Logger Middleware (OBS-01)
 * Logs concise request metadata without exposing tokens, passwords, or PII.
 */

const logger = require("../utils/logger");

module.exports = (req, res, next) => {
  const startHr = process.hrtime.bigint();

  res.on("finish", () => {
    try {
      const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6;
      const safePath = String(req.originalUrl || req.url || "").split("?")[0];
      const meta = {
        method: req.method,
        path: safePath,
        statusCode: res.statusCode,
        durationMs: Number(durationMs.toFixed(2)),
        userId: req.user?.id || null,
        role: req.user?.role || null,
        schoolId: req.user?.schoolId ?? null,
      };

      if (res.statusCode >= 500) {
        logger.error("HTTP request failed", meta);
      } else if (res.statusCode >= 400) {
        logger.warn("HTTP client error", meta);
      } else {
        logger.info("HTTP request completed", meta);
      }
    } catch {
      // Never impact response lifecycle on logging failure
    }
  });

  next();
};
