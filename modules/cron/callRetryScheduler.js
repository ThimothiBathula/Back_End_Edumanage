/**
 * DB-Backed AI Call Retry Scheduler (node-cron)
 *
 * Runs every minute to check for eligible AICallRequest entries:
 * - isLocked = false
 * - attemptCount < 3 (maxAttempts)
 * - requestStatus in ["PENDING", "SCHEDULED"]
 * - nextRetryAt <= now
 *
 * Uses atomic DB claiming (processingToken + processingStartedAt) in callRequest.service
 * so multiple backend instances or app restarts never double-dial or lose retries.
 * Automatically backs off with concise structured warnings when PostgreSQL is unreachable.
 */

const cron = require("node-cron");
const callRequestService = require("../calling/callRequest.service");
const logger = require("../../utils/logger");

let isTickRunning = false;
let consecutiveDbFailures = 0;
let nextAllowedTickAt = 0;

function isDatabaseConnectivityError(err) {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "");
  return (
    code === "P1001" ||
    code === "P1002" ||
    code === "P1008" ||
    /Can't reach database server|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i.test(msg)
  );
}

async function runSchedulerTick() {
  if (process.env.DISABLE_CRON === "true") {
    return { processed: 0, skippedReason: "DISABLE_CRON=true" };
  }
  if (isTickRunning) return { processed: 0, skippedReason: "Tick already running" };
  if (Date.now() < nextAllowedTickAt) {
    return { processed: 0, skippedReason: "DB connectivity backoff active" };
  }

  isTickRunning = true;

  try {
    const result = await callRequestService.processDueCallRetries();
    if (consecutiveDbFailures > 0) {
      logger.info("[CallRetryScheduler] Database connection recovered.");
      consecutiveDbFailures = 0;
      nextAllowedTickAt = 0;
    }
    if (result.processed > 0) {
      logger.info(`[CallRetryScheduler] Processed ${result.processed} scheduled AI call retry attempt(s).`);
    }
    return result;
  } catch (err) {
    if (isDatabaseConnectivityError(err)) {
      consecutiveDbFailures += 1;
      const backoffMinutes = Math.min(15, Math.pow(2, Math.min(consecutiveDbFailures - 1, 4)));
      nextAllowedTickAt = Date.now() + backoffMinutes * 60 * 1000;
      const hostMatch = String(err.message || "").match(/at `([^`]+)`/);
      const target = hostMatch ? hostMatch[1] : "configured PostgreSQL host";

      // Log concisely on first failure and every 15-min interval to prevent multiline stack spam
      if (consecutiveDbFailures === 1 || backoffMinutes >= 15) {
        logger.warn(
          `[CallRetryScheduler] Database unreachable (${target}). Pausing retry polls for ${backoffMinutes} min.`,
          { code: err.code || "DB_UNREACHABLE", attempt: consecutiveDbFailures }
        );
      }
    } else {
      logger.error(`[CallRetryScheduler Error] ${String(err.message || err).split("\n")[0]}`, {
        code: err.code
      });
    }
    return { processed: 0, error: true };
  } finally {
    isTickRunning = false;
  }
}

cron.schedule("* * * * *", runSchedulerTick);

module.exports = {
  runSchedulerTick,
  resetBackoffState: () => {
    consecutiveDbFailures = 0;
    nextAllowedTickAt = 0;
  }
};
