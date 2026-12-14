const prisma = require("../config/prisma");

const SENSITIVE_AUDIT_KEYS = new Set([
  "password",
  "passwordhash",
  "token",
  "accesstoken",
  "refreshtoken",
  "secret",
  "apikey",
  "otp",
  "webhooksecret"
]);

const sanitizeForAudit = (data) => {
  if (data === null || data === undefined) return null;
  if (data instanceof Date) return data.toISOString();
  if (Array.isArray(data)) return data.map(sanitizeForAudit);
  if (typeof data !== "object") return data;

  const clean = {};
  for (const [key, val] of Object.entries(data)) {
    const normalized = String(key).replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    if (SENSITIVE_AUDIT_KEYS.has(normalized)) continue;
    clean[key] = sanitizeForAudit(val);
  }
  return clean;
};

function getSevenDayExpiry(fromDate = new Date()) {
  const expiry = new Date(fromDate);
  expiry.setDate(expiry.getDate() + 7);
  return expiry;
}

/**
 * Record an AuditLog entry for an already-completed or standalone UPDATE/DELETE/CREATE action.
 */
exports.recordAuditEntry = async ({
  modelName,
  entityId,
  actionType,
  oldData = null,
  newData = null,
  user,
  module,
  schoolId = null
}) => {
  const resolvedSchoolId =
    schoolId ??
    user?.schoolId ??
    oldData?.schoolId ??
    newData?.schoolId ??
    (String(modelName).toLowerCase() === "school" ? Number(entityId) : null);

  if (!resolvedSchoolId || !user?.id) return null;

  const revokeExpiry = getSevenDayExpiry();

  return prisma.auditLog.create({
    data: {
      schoolId: Number(resolvedSchoolId),
      module: module || "GENERAL",
      actionType,
      entityId: Number(entityId),
      entityType: modelName,
      oldData: oldData ? sanitizeForAudit(JSON.parse(JSON.stringify(oldData))) : null,
      newData: actionType === "DELETE" ? null : (newData ? sanitizeForAudit(JSON.parse(JSON.stringify(newData))) : null),
      changedBy: Number(user.id),
      changedByRole: user.role || "principal",
      revokeExpiry,
      ipAddress: user.ipAddress || "UNKNOWN",
      userAgent: user.userAgent || "UNKNOWN"
    }
  });
};

/**
 * Performs the database mutation AND records a 7-day reversible AuditLog entry.
 */
exports.captureAuditLog = async ({ modelName, entityId, actionType, oldData, newData, user, module }) => {
  const schoolId = user?.schoolId;

  let result;
  if (actionType === "DELETE") {
    result = await prisma[modelName].update({
      where: { id: entityId },
      data: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedBy: user.id
      }
    });
  } else if (actionType === "UPDATE") {
    result = await prisma[modelName].update({
      where: { id: entityId },
      data: newData
    });
  } else if (actionType === "CREATE") {
    result = await prisma[modelName].create({
      data: newData
    });
    entityId = result.id;
  }

  exports.recordAuditEntry({
    modelName,
    entityId,
    actionType,
    oldData,
    newData: result,
    user,
    module,
    schoolId: schoolId || result?.schoolId || oldData?.schoolId
  }).catch((err) => console.error("Non-blocking AuditLog Write Failed:", err));

  return result;
};

exports.sanitizeForAudit = sanitizeForAudit;
exports.getSevenDayExpiry = getSevenDayExpiry;
