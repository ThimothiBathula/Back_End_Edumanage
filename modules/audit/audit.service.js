const prisma = require("../../config/prisma");

// ─── Existing: AuditLog queries (UNCHANGED) ───────────────────────────────────

// Whitelist of recoverable entities -> Prisma delegate name & allowed revert scalar fields
const RESTORE_MODEL_CONFIG = {
  school: {
    delegate: "school",
    restoreDeleteData: (oldData) => ({
      deletedAt: null,
      status: oldData?.status && oldData.status !== "DELETED" ? oldData.status : "ACTIVE"
    }),
    updateFields: ["name", "location", "status", "attendanceMode"]
  },
  student: {
    delegate: "student",
    restoreDeleteWithUser: true,
    updateFields: ["classId", "phone", "altPhone", "fatherName", "motherName", "gender", "address", "status"]
  },
  teacher: {
    delegate: "teacher",
    restoreDeleteWithUser: true,
    updateFields: ["qualification", "subjects", "phone", "gender", "experience", "status"]
  },
  fee: {
    delegate: "fee",
    updateFields: ["totalFee", "paidAmount", "pendingAmount", "paymentStatus", "feeType", "dueDate"],
    dateFields: ["dueDate"]
  },
  attendance: {
    delegate: "attendance",
    updateFields: ["status", "period", "date"],
    dateFields: ["date"]
  },
  marks: {
    delegate: "marks",
    updateFields: ["marks", "maxMarks", "passMarks", "examType"]
  },
  schedule: {
    delegate: "schedule",
    updateFields: ["day", "period", "startTime", "endTime", "classId", "subjectId", "teacherId"]
  },
  studentbehaviour: {
    delegate: "studentBehaviour",
    updateFields: ["category", "severity", "description", "actionTaken", "observationDate"],
    dateFields: ["observationDate"]
  },
  holiday: {
    delegate: "holiday",
    restoreDeleteData: () => ({}),
    updateFields: ["title", "description", "date"],
    dateFields: ["date"]
  },
  examconfig: {
    delegate: "examConfig",
    updateFields: ["examType", "maxMarks", "passMarks", "isUploadEnabled"]
  },
  academicyear: {
    delegate: "academicYear",
    restoreDeleteData: (oldData) => ({ status: oldData?.status || "DRAFT" }),
    updateFields: ["name", "status", "startDate", "endDate"],
    dateFields: ["startDate", "endDate"]
  },
  accountantassignment: {
    delegate: "accountantAssignment",
    restoreDeleteData: () => ({ isActive: true, endDate: null }),
    updateFields: ["isActive", "notes"]
  }
};

function buildSafeUpdateRevertData(oldData, config) {
  const revertData = {};
  const allowed = config.updateFields || [];
  const dateFields = new Set(config.dateFields || []);

  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(oldData, key) && oldData[key] !== undefined) {
      if (dateFields.has(key) && oldData[key]) {
        const dt = new Date(oldData[key]);
        if (!Number.isNaN(dt.getTime())) revertData[key] = dt;
      } else {
        revertData[key] = oldData[key];
      }
    }
  }
  return revertData;
}

exports.getAuditLogs = async (schoolId, filters = {}) => {
  const where = {};

  if (schoolId) where.schoolId = Number(schoolId);
  if (filters.module && filters.module !== "ALL") where.module = filters.module;
  if (filters.actionType && filters.actionType !== "ALL") where.actionType = filters.actionType;

  const now = new Date();
  if (filters.status === "REVOKED") {
    where.revoked = true;
  } else if (filters.status === "EXPIRED") {
    where.revoked = false;
    where.revokeExpiry = { lt: now };
  } else if (filters.status === "RECOVERABLE") {
    where.revoked = false;
    where.revokeExpiry = { gte: now };
    where.actionType = { in: ["UPDATE", "DELETE"] };
  }

  const logs = await prisma.auditLog.findMany({
    where,
    orderBy: { timestamp: "desc" },
    take: 100,
    include: {
      user: { select: { name: true, role: true } },
      school: { select: { id: true, name: true, code: true } }
    }
  });

  return logs;
};

exports.restoreLog = async (logId, user) => {
  const parsedId = Number(logId);
  if (!Number.isInteger(parsedId) || parsedId <= 0) {
    const err = new Error("Invalid audit log id");
    err.status = 400;
    throw err;
  }

  let log;
  if (user.role === "superadmin") {
    log = await prisma.auditLog.findFirst({ where: { id: parsedId } });
  } else {
    if (!user.schoolId) {
      const err = new Error("Unauthorized: School context required");
      err.status = 401;
      throw err;
    }
    log = await prisma.auditLog.findFirst({
      where: { id: parsedId, schoolId: user.schoolId }
    });
  }

  if (!log) {
    const err = new Error("Log not found");
    err.status = 404;
    throw err;
  }
  if (log.revoked) {
    const err = new Error("This action has already been revoked");
    err.status = 400;
    throw err;
  }
  if (new Date() > new Date(log.revokeExpiry)) {
    const err = new Error("Cannot revoke action: 7-day period has expired");
    err.status = 410;
    throw err;
  }

  if (!["DELETE", "UPDATE"].includes(log.actionType)) {
    const err = new Error("Only UPDATE or DELETE actions can be reverted through the Recovery Center");
    err.status = 400;
    throw err;
  }

  const normalizedType = String(log.entityType || "").toLowerCase();
  const modelConfig = RESTORE_MODEL_CONFIG[normalizedType];
  if (!modelConfig || !prisma[modelConfig.delegate]) {
    const err = new Error("Restore not supported for this entity type");
    err.status = 400;
    throw err;
  }

  const delegate = modelConfig.delegate;

  const restoredEntity = await prisma.$transaction(async (tx) => {
    let entity;

    if (log.actionType === "DELETE") {
      if (modelConfig.restoreDeleteWithUser) {
        const record = await tx[delegate].findFirst({
          where: { id: log.entityId, schoolId: log.schoolId }
        });
        if (!record) throw new Error("Target record no longer exists");

        entity = await tx[delegate].update({
          where: { id: record.id },
          data: {
            isDeleted: false,
            deletedAt: null,
            deletedBy: null,
            status: log.oldData?.status && log.oldData.status !== "DELETED" ? log.oldData.status : "ACTIVE"
          }
        });

        if (record.userId) {
          await tx.user.update({
            where: { id: record.userId },
            data: {
              isDeleted: false,
              deletedAt: null,
              deletedBy: null,
              status: "ACTIVE"
            }
          });
        }
      } else {
        const restoreData = modelConfig.restoreDeleteData
          ? modelConfig.restoreDeleteData(log.oldData)
          : { isDeleted: false, deletedAt: null, deletedBy: null };
        entity = await tx[delegate].update({
          where: { id: log.entityId },
          data: restoreData
        });
      }
    } else if (log.actionType === "UPDATE") {
      if (!log.oldData || typeof log.oldData !== "object") {
        throw new Error("No previous state to revert to");
      }
      const revertData = buildSafeUpdateRevertData(log.oldData, modelConfig);
      if (Object.keys(revertData).length === 0) {
        throw new Error("No reversible fields found in historical snapshot");
      }
      entity = await tx[delegate].update({
        where: { id: log.entityId },
        data: revertData
      });
    }

    await tx.auditLog.update({
      where: { id: log.id },
      data: { revoked: true, revokedAt: new Date() }
    });

    return entity;
  });

  return restoredEntity;
};

// ─── NEW: Fee Correction Request (Auditor ↔ Principal workflow) ───────────────

/**
 * Auditor raises a fee correction request.
 * Scoped strictly to the auditor's schoolId.
 */
exports.raiseFeeCorrection = async (data, user) => {
  const { studentId, feeId, paymentHistoryId, amount, reason, originalValue, requestedValue } = data;
  const schoolId = user.schoolId;

  if (!studentId || !amount || !reason) {
    throw new Error("studentId, amount, and reason are required");
  }

  if (isNaN(Number(amount))) {
    throw new Error("amount must be a valid number");
  }

  // 🔒 BOLA: ensure student belongs to user's school
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false }
  });
  if (!student) throw new Error("Student not found in your school");

  // 🔒 If feeId provided, verify it belongs to same school
  if (feeId) {
    const fee = await prisma.fee.findFirst({
      where: { id: Number(feeId), schoolId, isDeleted: false }
    });
    if (!fee) throw new Error("Fee record not found in your school");
  }

  // 🔒 If paymentHistoryId provided, verify it belongs to same school
  if (paymentHistoryId) {
    const payment = await prisma.paymentHistory.findFirst({
      where: { id: Number(paymentHistoryId), schoolId, isDeleted: false }
    });
    if (!payment) throw new Error("Payment record not found in your school");
  }

  const requesterRole = user.isAccountant ? "ACCOUNTANT" : (user.role || "STAFF").toUpperCase();

  return prisma.feeCorrectionRequest.create({
    data: {
      schoolId,
      auditorId: user.id, // For backward compatibility
      requestedById: user.id,
      requestedByRole: requesterRole,
      studentId: Number(studentId),
      feeId: feeId ? Number(feeId) : null,
      paymentHistoryId: paymentHistoryId ? Number(paymentHistoryId) : null,
      amount: Number(amount),
      originalValue: originalValue || null,
      requestedValue: requestedValue || null,
      reason,
      status: "PENDING"
    },
    include: {
      student: { include: { user: { select: { name: true } } } }
    }
  });
};

/**
 * Auditor / Accountant views their own correction requests.
 */
exports.getMyFeeCorrections = async (user) => {
  return prisma.feeCorrectionRequest.findMany({
    where: {
      schoolId: user.schoolId,
      OR: [
        { auditorId: user.id },
        { requestedById: user.id }
      ]
    },
    orderBy: { createdAt: "desc" },
    include: {
      student: { include: { user: { select: { name: true } } } },
      reviewer: { select: { name: true } },
      fee: { select: { totalFee: true, paidAmount: true, pendingAmount: true, paymentStatus: true } },
      paymentHistory: true
    }
  });
};

/**
 * Principal views all PENDING / OPEN correction requests for their school.
 */
exports.getPendingFeeCorrections = async (schoolId, statusFilter) => {
  const where = { schoolId };
  if (statusFilter) where.status = statusFilter;

  return prisma.feeCorrectionRequest.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      student: { include: { user: { select: { name: true } } } },
      auditor: { select: { name: true, role: true } },
      requestedBy: { select: { name: true, role: true } },
      reviewer: { select: { name: true } },
      fee: true,
      paymentHistory: true
    }
  });
};

/**
 * Principal resolves a correction request (APPROVED or REJECTED).
 *
 * Enforces:
 * - Requester cannot approve their own correction (self-approval forbidden).
 * - Multi-tenant isolation.
 * - Atomically updates Fee ledger, PaymentHistory, and logs AuditLog within a $transaction.
 */
exports.resolveFeeCorrection = async (id, resolution, user) => {
  const { status, notes } = resolution;
  const schoolId = user.schoolId;

  if (!["APPROVED", "REJECTED"].includes(status)) {
    throw new Error("status must be APPROVED or REJECTED");
  }

  // 🔒 BOLA: verify request belongs to principal's school
  const request = await prisma.feeCorrectionRequest.findFirst({
    where: { id: Number(id), schoolId }
  });
  if (!request) throw new Error("Fee correction request not found");
  if (request.status !== "PENDING" && request.status !== "OPEN") {
    throw new Error("This request has already been resolved");
  }

  // 🔒 PREVENT SELF-APPROVAL: Requester cannot approve their own correction request
  if (request.auditorId === user.id || request.requestedById === user.id) {
    const err = new Error("Self-approval is forbidden: Requester cannot approve their own correction request");
    err.status = 403;
    throw err;
  }

  return prisma.$transaction(async (tx) => {
    // 1. Update the correction request record
    const updated = await tx.feeCorrectionRequest.update({
      where: { id: Number(id) },
      data: {
        status,
        notes: notes || null,
        reviewedById: user.id,
        reviewedAt: new Date()
      }
    });

    // 2. If APPROVED and a fee record exists, adjust the ledger
    if (status === "APPROVED" && request.feeId) {
      const fee = await tx.fee.findUnique({ where: { id: request.feeId } });
      if (!fee) throw new Error("Linked fee record not found");

      const correctionAmount = Number(request.amount);
      const newPaidAmount = Math.max(0, fee.paidAmount + correctionAmount);
      const newPendingAmount = Math.max(0, fee.totalFee - newPaidAmount);
      const newStatus =
        newPendingAmount === 0 ? "PAID" :
        newPaidAmount > 0 ? "PARTIAL" : "PENDING";

      await tx.fee.update({
        where: { id: request.feeId },
        data: {
          paidAmount: newPaidAmount,
          pendingAmount: newPendingAmount,
          paymentStatus: newStatus,
          updatedAt: new Date()
        }
      });

      // Create a PaymentHistory record as a ledger entry
      await tx.paymentHistory.create({
        data: {
          feeId: request.feeId,
          schoolId,
          amount: correctionAmount,
          updatedBy: user.id,
          remarks: `Fee Correction approved by principal — Reason: ${request.reason}`
        }
      });

      // 3. Create AuditLog entry
      try {
        await tx.auditLog.create({
          data: {
            schoolId,
            module: "FEE",
            actionType: "UPDATE",
            entityId: fee.id,
            entityType: "Fee",
            oldData: { paidAmount: fee.paidAmount, pendingAmount: fee.pendingAmount, status: fee.paymentStatus },
            newData: { paidAmount: newPaidAmount, pendingAmount: newPendingAmount, status: newStatus },
            changedBy: user.id,
            changedByRole: user.role || "principal",
            revokeExpiry: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
          }
        });
      } catch (_) {}
    }

    return updated;
  });
};
