/**
 * Centralized Winston Logger with Daily Rotation, 30-Day Retention & PII/Secret Redaction (OBS-01)
 */

const fs = require("fs");
const path = require("path");
const winston = require("winston");
const DailyRotateFile = require("winston-daily-rotate-file");

const SENSITIVE_KEY_PATTERNS = [
  /password/i,
  /^pass$/i,
  /pwd/i,
  /token/i,
  /^jwt$/i,
  /authorization/i,
  /cookie/i,
  /signature/i,
  /^otp$/i,
  /otpcode/i,
  /secret/i,
  /apikey/i,
  /api_key/i,
  /database_url/i,
  /connectionstring/i,
  /credential/i,
  /phone/i,
  /fathername/i,
  /mothername/i,
  /address/i,
  /^dob$/i,
  /^email$/i,
  /utrnumber/i,
  /transactionid/i,
  /cardnumber/i,
  /bankaccount/i,
  /accountnumber/i,
  /cvv/i,
];

function isSensitiveKey(key) {
  const k = String(key || "").trim();
  return SENSITIVE_KEY_PATTERNS.some((re) => re.test(k));
}

function redactString(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/(postgresql|postgres|mysql|mongodb(\+srv)?):\/\/[^@\s]+@/gi, "$1://[REDACTED]@")
    .replace(/Bearer\s+[A-Za-z0-9\-_.=]+/gi, "Bearer [REDACTED]")
    .replace(/accessToken=[^;\s]+/gi, "accessToken=[REDACTED]");
}

function redactSensitiveData(input, seen = new WeakSet(), depth = 0) {
  if (input === null || input === undefined) return input;
  if (depth > 8) return "[MAX_DEPTH]";

  if (typeof input === "string") return redactString(input);
  if (typeof input !== "object") return input;

  if (input instanceof Error) {
    return {
      name: input.name,
      message: redactString(input.message),
      status: input.status,
      code: input.code,
      stack: typeof input.stack === "string" ? redactString(input.stack) : undefined,
    };
  }

  if (Buffer.isBuffer(input)) return "[BUFFER]";
  if (input instanceof Date) return input.toISOString();

  if (seen.has(input)) return "[CIRCULAR]";
  seen.add(input);

  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveData(item, seen, depth + 1));
  }

  const sanitized = {};
  for (const [key, val] of Object.entries(input)) {
    if (isSensitiveKey(key)) {
      sanitized[key] = "[REDACTED]";
    } else {
      sanitized[key] = redactSensitiveData(val, seen, depth + 1);
    }
  }
  return sanitized;
}

const redactionFormat = winston.format((info) => {
  const clean = { ...info };
  for (const key of Object.keys(clean)) {
    if (key === "level" || key === "timestamp") continue;
    if (key === "message" && typeof clean.message === "string") {
      clean.message = redactString(clean.message);
    } else if (isSensitiveKey(key)) {
      clean[key] = "[REDACTED]";
    } else {
      clean[key] = redactSensitiveData(clean[key]);
    }
  }
  return clean;
});

function createAppLogger(options = {}) {
  const logDir = options.logDir || process.env.LOG_DIR || path.join(__dirname, "..", "logs");
  const level =
    options.level ||
    process.env.LOG_LEVEL ||
    (process.env.NODE_ENV === "production" ? "info" : "debug");
  const maxFiles = options.maxFiles || process.env.LOG_RETENTION_DAYS || "30d";
  const enableConsole = options.enableConsole !== undefined
    ? options.enableConsole
    : process.env.NODE_ENV !== "test";

  const transports = [];

  try {
    fs.mkdirSync(logDir, { recursive: true });

    const appRotateTransport = new DailyRotateFile({
      dirname: logDir,
      filename: "application-%DATE%.log",
      datePattern: "YYYY-MM-DD",
      maxFiles,
      maxSize: options.maxSize || "20m",
      zippedArchive: false,
      level,
    });

    const errorRotateTransport = new DailyRotateFile({
      dirname: logDir,
      filename: "error-%DATE%.log",
      datePattern: "YYYY-MM-DD",
      maxFiles,
      maxSize: options.maxSize || "20m",
      zippedArchive: false,
      level: "error",
    });

    // Fail-safe: transport errors must never crash application requests
    appRotateTransport.on("error", () => {});
    errorRotateTransport.on("error", () => {});

    transports.push(appRotateTransport, errorRotateTransport);
  } catch {
    // Fallback gracefully to console if filesystem log directory cannot be created
  }

  if (enableConsole || transports.length === 0) {
    const isDev = process.env.NODE_ENV !== "production";
    transports.push(
      new winston.transports.Console({
        level,
        silent: process.env.NODE_ENV === "test" && options.enableConsole !== true,
        format: isDev
          ? winston.format.combine(
              winston.format.colorize(),
              winston.format.printf(({ timestamp, level: lvl, message, ...meta }) => {
                const extra = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : "";
                return `[${timestamp}] ${lvl}: ${message}${extra}`;
              })
            )
          : winston.format.json(),
      })
    );
  }

  const instance = winston.createLogger({
    level,
    exitOnError: false,
    format: winston.format.combine(
      winston.format.timestamp({ format: "YYYY-MM-DDTHH:mm:ss.SSSZ" }),
      winston.format.errors({ stack: true }),
      redactionFormat(),
      winston.format.json()
    ),
    transports,
  });

  instance.on("error", () => {});

  return {
    logger: instance,
    logDir,
    maxFiles,
    transports,
  };
}

const defaultLoggerBundle = createAppLogger();
const logger = defaultLoggerBundle.logger;

function safeLog(lvl, message, meta = {}) {
  try {
    if (typeof logger[lvl] === "function") {
      logger[lvl](message, meta);
    }
  } catch {
    // Never propagate logging failures into application flow
  }
}

module.exports = {
  logger,
  info: (msg, meta) => safeLog("info", msg, meta),
  warn: (msg, meta) => safeLog("warn", msg, meta),
  error: (msg, meta) => safeLog("error", msg, meta),
  debug: (msg, meta) => safeLog("debug", msg, meta),
  redactSensitiveData,
  redactString,
  createAppLogger,
  DEFAULT_LOG_DIR: defaultLoggerBundle.logDir,
  DEFAULT_RETENTION: defaultLoggerBundle.maxFiles,
};
