const XLSX = require("xlsx");

const FORBIDDEN_EXPORT_KEYS = new Set([
  "password",
  "passwordhash",
  "token",
  "accesstoken",
  "refreshtoken",
  "secret",
  "apikey",
  "jwt",
  "otp",
  "webhooksecret"
]);

/**
 * Neutralize Excel/CSV formula injection (=, +, -, @, tab, CR).
 * Preserves finite numbers, booleans, and formatted dates.
 */
function sanitizeExcelCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? value : "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  }

  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Sanitize every field in an export row and strip forbidden sensitive keys.
 */
function sanitizeExcelRow(row) {
  if (!row || typeof row !== "object") return {};
  const clean = {};
  for (const [key, val] of Object.entries(row)) {
    const normalizedKey = String(key).replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    if (FORBIDDEN_EXPORT_KEYS.has(normalizedKey)) continue;
    clean[key] = sanitizeExcelCell(val);
  }
  return clean;
}

function formatIsoDate(value) {
  if (!value) return "";
  const dt = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toISOString().slice(0, 10);
}

function formatInrCurrency(amount) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return "₹0.00";
  const prefix = num < 0 ? "-" : "";
  const formatted = `${prefix}₹${Math.abs(num).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
  return sanitizeExcelCell(formatted);
}

/**
 * Build a valid .xlsx Buffer with sanitized rows (and header row when empty).
 */
function buildWorkbookBuffer(sheetName, rows = [], columns = []) {
  const safeRows = Array.isArray(rows) ? rows.map(sanitizeExcelRow) : [];
  let ws;
  if (safeRows.length > 0) {
    ws = XLSX.utils.json_to_sheet(safeRows, columns.length > 0 ? { header: columns } : undefined);
  } else {
    const headerRow = columns.length > 0 ? columns : ["No matching records"];
    ws = XLSX.utils.aoa_to_sheet([headerRow]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, String(sheetName || "Report").slice(0, 31));
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

function sendWorkbookResponse(res, buffer, filename) {
  const safeName = String(filename || "Report.xlsx").replace(/[^a-zA-Z0-9._-]/g, "_");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  return res.status(200).send(buffer);
}

module.exports = {
  sanitizeExcelCell,
  sanitizeExcelRow,
  formatIsoDate,
  formatInrCurrency,
  buildWorkbookBuffer,
  sendWorkbookResponse
};
