/**
 * AI Call Request, Verification, 3-Attempt Retry & Locking Service
 *
 * Guarantees:
 * - Strictly 1..3 attempts per AICallRequest (DB unique constraint + atomic claim lock).
 * - Permanent lock (isLocked=true, status=MAX_ATTEMPTS_REACHED) on 3rd unsuccessful attempt.
 * - Multi-instance safe job claiming via processingToken + processingStartedAt.
 * - Verified database context ONLY (no invented attendance, fees, due dates, behaviour, or marks).
 * - Clear separation between connected calls (COMPLETED / CONNECTED) and unsuccessful attempts.
 */

const crypto = require("crypto");
const prisma = require("../../config/prisma");
const { isEnabled } = require("../feature/feature.service");
const { FEATURES } = require("../../constants/features");
const { assertMentorFeeAccess } = require("../fees/fee.service");
const { dispatchCall, buildVerifiedTaskPrompt, normalizeWebhookPayload } = require("./callingProvider");

const VALID_PURPOSES = [
  "ABSENCE_NOTIFICATION",
  "FEE_PAYMENT_REMINDER",
  "FEE_UPDATE_FOLLOWUP",
  "ATTENDANCE_CONCERN",
  "BEHAVIOUR_DISCUSSION",
  "ACADEMIC_PERFORMANCE",
  "GENERAL_PARENT_NOTIFICATION",
  "CUSTOM"
];

const RETRYABLE_FAILURE_STATUSES = [
  "NO_ANSWER",
  "BUSY",
  "FAILED",
  "REJECTED",
  "TIMEOUT",
  "PROVIDER_ERROR",
  "DROPPED"
];

function maskPhoneNumber(phone) {
  if (!phone || typeof phone !== "string") return "N/A";
  const cleaned = phone.trim();
  if (cleaned.length <= 4) return "****";
  return `${cleaned.slice(0, 2)}${"*".repeat(Math.max(cleaned.length - 4, 3))}${cleaned.slice(-2)}`;
}

function isWithinCallingWindow() {
  if (process.env.ENFORCE_CALLING_HOURS !== "true") return true;
  const hour = new Date().getHours();
  return hour >= 9 && hour < 18;
}

function computeNextRetryTime() {
  const delayMinutes = Math.max(1, Number(process.env.CALL_RETRY_DELAY_MINUTES) || 15);
  const next = new Date(Date.now() + delayMinutes * 60 * 1000);

  if (process.env.ENFORCE_CALLING_HOURS === "true") {
    const h = next.getHours();
    if (h >= 18) {
      next.setDate(next.getDate() + 1);
      next.setHours(9, 0, 0, 0);
    } else if (h < 9) {
      next.setHours(9, 0, 0, 0);
    }
  }
  return next;
}

/**
 * Resolve verified parent phone and build strict DB-backed call context.
 */
async function buildVerifiedCallContext(
  schoolId,
  studentId,
  callReason,
  customReason = "",
  contactType = "PRIMARY",
  options = {}
) {
  const { date, period, academicYearId, feeId } = options || {};

  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    include: {
      user: { select: { name: true, userCode: true } },
      class: { select: { id: true, name: true } },
      school: { select: { id: true, name: true, attendanceMode: true } }
    }
  });

  if (!student) {
    const err = new Error("Student not found in your school");
    err.status = 404;
    throw err;
  }

  const verifiedPhone =
    contactType === "ALTERNATE" && student.altPhone
      ? student.altPhone
      : student.phone;

  const cleanedPhone = String(verifiedPhone || "").replace(/\D/g, "");
  if (!verifiedPhone || cleanedPhone.length < 7) {
    const err = new Error("No valid verified parent phone number found for this student.");
    err.status = 400;
    throw err;
  }

  const activeYear = await prisma.academicYear.findFirst({
    where: { schoolId, status: "ACTIVE" },
    select: { id: true, name: true }
  });

  if (academicYearId !== undefined && academicYearId !== null && academicYearId !== "") {
    const requestedYear = await prisma.academicYear.findFirst({
      where: { id: Number(academicYearId), schoolId },
      select: { id: true, status: true, name: true }
    });
    if (!requestedYear || (activeYear && requestedYear.id !== activeYear.id) || (!activeYear && requestedYear.status !== "ACTIVE")) {
      const err = new Error("Requested academic year does not match the school's active academic year.");
      err.status = 400;
      throw err;
    }
  }

  const activeMentor = await prisma.classMentor.findFirst({
    where: {
      schoolId,
      classId: student.classId,
      isActive: true,
      ...(activeYear && { academicYearId: activeYear.id })
    },
    include: {
      teacher: { include: { user: { select: { name: true } } } }
    }
  });

  const mentorId = activeMentor?.teacherId || null;
  const mentorName = activeMentor?.teacher?.user?.name || "Class Mentor";
  const parentName =
    contactType === "ALTERNATE"
      ? (student.motherName || student.fatherName || "Parent")
      : (student.fatherName || student.motherName || "Parent");

  const attendanceMode = student.school?.attendanceMode || "ONCE_DAILY";

  let targetDate;
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
    const [y, m, d] = date.trim().split("-").map(Number);
    targetDate = new Date(y, m - 1, d, 0, 0, 0, 0);
  } else {
    targetDate = date ? new Date(date) : new Date();
    if (!Number.isNaN(targetDate.getTime())) {
      targetDate.setHours(0, 0, 0, 0);
    }
  }
  if (Number.isNaN(targetDate.getTime())) {
    const err = new Error("Invalid attendance date format.");
    err.status = 400;
    throw err;
  }
  const dateEnd = new Date(targetDate);
  dateEnd.setHours(23, 59, 59, 999);
  const targetDateIso = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}-${String(targetDate.getDate()).padStart(2, "0")}`;

  let normalizedPeriod = period !== undefined && period !== null && String(period).trim() !== ""
    ? String(period).trim()
    : null;

  if (normalizedPeriod !== null) {
    if (attendanceMode === "TWICE_DAILY" && !["AM", "PM"].includes(normalizedPeriod)) {
      const err = new Error("For TWICE_DAILY attendance mode, session/period must be 'AM' or 'PM'.");
      err.status = 400;
      throw err;
    }
    if (attendanceMode === "PERIOD_WISE" && !/^\d+$/.test(normalizedPeriod)) {
      const err = new Error("For PERIOD_WISE attendance mode, period must be a valid period number.");
      err.status = 400;
      throw err;
    }
  }

  let verifiedFacts = {};

  if (callReason === "ABSENCE_NOTIFICATION") {
    const attWhere = {
      schoolId,
      studentId: student.id,
      date: { gte: targetDate, lte: dateEnd },
      isDeleted: false,
      ...(normalizedPeriod ? { period: normalizedPeriod } : {})
    };

    const [matchingAtt, recentAtt] = await Promise.all([
      prisma.attendance.findFirst({
        where: attWhere,
        orderBy: { createdAt: "desc" }
      }),
      prisma.attendance.findMany({
        where: { schoolId, studentId: student.id, isDeleted: false },
        orderBy: { date: "desc" },
        take: 30
      })
    ]);

    if (!matchingAtt) {
      const err = new Error(
        `Cannot place absence call: attendance is not marked for ${student.user?.name || "this student"} on ${targetDateIso}${normalizedPeriod ? ` (session ${normalizedPeriod})` : ""}.`
      );
      err.status = 400;
      throw err;
    }

    const actualStatus = String(matchingAtt.status || "").toUpperCase();
    if (actualStatus !== "ABSENT") {
      const err = new Error(
        `Cannot place absence call: attendance status on ${targetDateIso}${matchingAtt.period ? ` (${matchingAtt.period})` : ""} is ${actualStatus}, not ABSENT.`
      );
      err.status = 400;
      throw err;
    }

    const totalSessions = recentAtt.length;
    const presentCount = recentAtt.filter(a => a.status === "PRESENT").length;
    const absentCount = recentAtt.filter(a => a.status === "ABSENT").length;
    const attendanceRate = totalSessions > 0 ? Math.round((presentCount / totalSessions) * 100) : null;

    verifiedFacts = {
      date: targetDateIso,
      period: matchingAtt.period || normalizedPeriod || null,
      attendanceMode,
      todayStatus: actualStatus,
      totalSessions,
      presentCount,
      absentCount,
      attendanceRate
    };
  } else if (callReason === "ATTENDANCE_CONCERN") {
    const [todayAtt, recentAtt] = await Promise.all([
      prisma.attendance.findFirst({
        where: { schoolId, studentId: student.id, date: { gte: targetDate, lte: dateEnd }, isDeleted: false },
        orderBy: { createdAt: "desc" }
      }),
      prisma.attendance.findMany({
        where: { schoolId, studentId: student.id, isDeleted: false },
        orderBy: { date: "desc" },
        take: 30
      })
    ]);
    const totalSessions = recentAtt.length;
    const presentCount = recentAtt.filter(a => a.status === "PRESENT").length;
    const absentCount = recentAtt.filter(a => a.status === "ABSENT").length;
    const attendanceRate = totalSessions > 0 ? Math.round((presentCount / totalSessions) * 100) : null;

    verifiedFacts = {
      date: targetDateIso,
      period: todayAtt?.period || normalizedPeriod || null,
      todayStatus: todayAtt?.status || "NOT_MARKED",
      totalSessions,
      presentCount,
      absentCount,
      attendanceRate
    };
  } else if (callReason === "FEE_PAYMENT_REMINDER" || callReason === "FEE_UPDATE_FOLLOWUP") {
    const feeWhere = {
      schoolId,
      studentId: student.id,
      isDeleted: false,
      ...(feeId ? { id: Number(feeId) } : {})
    };

    const feeRecordsRaw = typeof prisma.fee.findMany === "function"
      ? await prisma.fee.findMany({
          where: feeWhere,
          include: {
            payments: true,
            feeUpdateRequests: true,
            corrections: true
          },
          orderBy: { dueDate: "asc" }
        })
      : [];

    let feeList = Array.isArray(feeRecordsRaw) && feeRecordsRaw.length > 0 ? feeRecordsRaw : [];
    if (feeList.length === 0 && typeof prisma.fee.findFirst === "function") {
      const singleFee = await prisma.fee.findFirst({
        where: { ...feeWhere, pendingAmount: { gt: 0 } },
        include: { payments: true, feeUpdateRequests: true, corrections: true },
        orderBy: { dueDate: "asc" }
      }) || await prisma.fee.findFirst({
        where: feeWhere,
        include: { payments: true, feeUpdateRequests: true, corrections: true },
        orderBy: { createdAt: "desc" }
      });
      if (singleFee) feeList = [singleFee];
    }

    if (feeList.length === 0) {
      const err = new Error("No applicable fee record found for this student.");
      err.status = 404;
      throw err;
    }

    let applicableTotalFee = 0;
    let confirmedPaid = 0;
    let approvedWaivers = 0;
    let earliestDueDate = null;
    let primaryFee = feeList[0];

    for (const f of feeList) {
      const approvedWaiversList = Array.isArray(f.feeUpdateRequests)
        ? f.feeUpdateRequests.filter(
            (r) =>
              r.status === "APPROVED" &&
              ["WAIVER", "DISCOUNT"].includes(r.requestType) &&
              (!activeYear || !r.academicYearId || r.academicYearId === activeYear.id)
          )
        : [];

      let recordWaiver = 0;
      let recordOriginalTotal = Number(f.totalFee || 0);

      for (const w of approvedWaiversList) {
        const wAmt = w.amount != null ? Number(w.amount) : 0;
        const oldTotal = w.oldValue?.totalFee != null ? Number(w.oldValue.totalFee) : null;
        if (oldTotal !== null && oldTotal > recordOriginalTotal) {
          // FeeUpdateRequest already decremented f.totalFee in ledger: surface original total + waiver without double-subtracting
          recordOriginalTotal = Math.max(recordOriginalTotal, oldTotal);
          recordWaiver += Math.max(0, oldTotal - Number(f.totalFee || 0));
        } else if (wAmt > 0) {
          recordWaiver += wAmt;
        }
      }

      let recordConfirmedPaid = 0;
      if (Array.isArray(f.payments) && f.payments.length > 0) {
        recordConfirmedPaid = Math.max(
          0,
          f.payments
            .filter((p) => {
              if (p.isDeleted) return false;
              const pStatus = p.status ? String(p.status).toUpperCase() : "CONFIRMED";
              return !["PENDING", "FAILED", "REVERSED", "CANCELLED"].includes(pStatus);
            })
            .reduce((sum, p) => sum + Number(p.amount || 0), 0)
        );
      } else {
        recordConfirmedPaid = Math.max(0, Number(f.paidAmount || 0));
      }

      // Apply approved negative FeeCorrectionRequest entries only if not already represented in payments
      if (Array.isArray(f.corrections) && f.corrections.length > 0 && (!f.payments || f.payments.length === 0)) {
        const netCorr = f.corrections
          .filter((c) => ["APPROVED", "APPLIED"].includes(c.status))
          .reduce((sum, c) => sum + Number(c.amount || 0), 0);
        recordConfirmedPaid = Math.max(0, recordConfirmedPaid + netCorr);
      }

      applicableTotalFee += recordOriginalTotal;
      confirmedPaid += recordConfirmedPaid;
      approvedWaivers += recordWaiver;

      if (f.dueDate && (!earliestDueDate || new Date(f.dueDate) < new Date(earliestDueDate))) {
        earliestDueDate = f.dueDate;
      }
      if (Math.max(0, recordOriginalTotal - recordConfirmedPaid - recordWaiver) > 0) {
        primaryFee = f;
      }
    }

    const outstandingBalance = Math.max(0, applicableTotalFee - confirmedPaid - approvedWaivers);
    const isOverdue = Boolean(earliestDueDate && new Date(earliestDueDate) < new Date() && outstandingBalance > 0);

    if (callReason === "FEE_PAYMENT_REMINDER" && outstandingBalance <= 0) {
      const err = new Error("Cannot place fee reminder call: student fees are already fully paid (outstanding balance is ₹0).");
      err.status = 400;
      throw err;
    }

    verifiedFacts = {
      feeId: primaryFee.id,
      feeType: primaryFee.feeType || "Tuition",
      academicYearId: activeYear?.id || null,
      applicableTotalFee,
      confirmedPaid,
      approvedWaivers,
      outstandingBalance,
      totalFee: applicableTotalFee,
      paidAmount: confirmedPaid,
      pendingAmount: outstandingBalance,
      dueDate: earliestDueDate || primaryFee.dueDate,
      paymentStatus: outstandingBalance === 0 ? "PAID" : (confirmedPaid > 0 ? "PARTIAL" : "PENDING"),
      isOverdue
    };
  } else if (callReason === "BEHAVIOUR_DISCUSSION") {
    const latestObservation = await prisma.studentBehaviour.findFirst({
      where: { schoolId, studentId: student.id, isDeleted: false },
      orderBy: { observationDate: "desc" }
    });
    verifiedFacts = {
      latestObservation: latestObservation
        ? {
            id: latestObservation.id,
            observationDate: latestObservation.observationDate,
            category: latestObservation.category,
            severity: latestObservation.severity,
            description: latestObservation.description,
            actionTaken: latestObservation.actionTaken
          }
        : null
    };
  } else if (callReason === "ACADEMIC_PERFORMANCE") {
    const marks = await prisma.marks.findMany({
      where: { schoolId, studentId: student.id, isDeleted: false },
      include: { subject: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 8
    });
    verifiedFacts = {
      recentMarks: marks.map(m => ({
        subjectName: m.subject?.name || "Subject",
        examType: m.examType,
        marks: m.marks,
        maxMarks: m.maxMarks,
        percentage: m.maxMarks > 0 ? Math.round((m.marks / m.maxMarks) * 100) : 0
      }))
    };
  } else if (callReason === "CUSTOM") {
    verifiedFacts = {
      customReason: customReason?.trim() || ""
    };
  }

  const verifiedContext = {
    studentName: student.user?.name || "Student",
    admissionNo: student.user?.userCode || "N/A",
    className: student.class?.name || "Class",
    schoolName: student.school?.name || "School",
    mentorName,
    parentName,
    verifiedFacts
  };

  const scriptPreview = buildVerifiedTaskPrompt(callReason, verifiedContext, customReason);

  return {
    student,
    activeYearId: activeYear?.id || null,
    mentorId,
    parentName,
    verifiedPhone,
    verifiedContext,
    scriptPreview
  };
}

/**
 * Preview verified call details before mentor initiates an AI call.
 */
async function previewCallDetails(user, payload = {}) {
  const { studentId, callReason, customReason = "", contactType = "PRIMARY", date, period, academicYearId, feeId } = payload;
  if (!studentId || !callReason) throw new Error("studentId and callReason are required");
  if (!VALID_PURPOSES.includes(callReason)) {
    throw new Error(`Invalid callReason. Allowed: ${VALID_PURPOSES.join(", ")}`);
  }

  const schoolId = user.schoolId;
  const studentScope = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    select: { id: true, classId: true, schoolId: true }
  });
  if (!studentScope) {
    const err = new Error("Student not found in your school");
    err.status = 404;
    throw err;
  }
  await assertMentorFeeAccess(user, studentScope.classId);

  const ctx = await buildVerifiedCallContext(schoolId, studentId, callReason, customReason, contactType, {
    date,
    period,
    academicYearId,
    feeId
  });

  const canViewUnmasked =
    user.role === "principal" ||
    (await isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return {
    studentId: ctx.student.id,
    studentName: ctx.verifiedContext.studentName,
    admissionNo: ctx.verifiedContext.admissionNo,
    className: ctx.verifiedContext.className,
    parentName: ctx.parentName,
    parentPhone: canViewUnmasked ? ctx.verifiedPhone : maskPhoneNumber(ctx.verifiedPhone),
    callReason,
    customReason: customReason || null,
    verifiedFacts: ctx.verifiedContext.verifiedFacts,
    scriptPreview: ctx.scriptPreview
  };
}

/**
 * Execute a single dial attempt on an unlocked AICallRequest (< 3 attempts).
 * Atomic DB claiming guarantees at most one instance processes an attempt.
 */
async function executeCallAttempt(callRequestId) {
  const id = Number(callRequestId);
  const claimToken = crypto.randomBytes(12).toString("hex");
  const now = new Date();
  const staleThreshold = new Date(now.getTime() - 5 * 60 * 1000);

  // 1. Atomic claim lock (multi-instance safe)
  const claimed = await prisma.aICallRequest.updateMany({
    where: {
      id,
      isLocked: false,
      attemptCount: { lt: 3 },
      requestStatus: {
        in: ["PENDING", "SCHEDULED", "NO_ANSWER", "BUSY", "FAILED", "PROVIDER_ERROR", "TIMEOUT", "DROPPED"]
      },
      OR: [
        { processingToken: null },
        { processingStartedAt: { lt: staleThreshold } }
      ]
    },
    data: {
      processingToken: claimToken,
      processingStartedAt: now,
      requestStatus: "IN_PROGRESS"
    }
  });

  if (claimed.count === 0) {
    return { skipped: true, reason: "Call request is locked, maxed out, completed, or claimed by another worker." };
  }

  try {
    const reqRow = await prisma.aICallRequest.findUnique({
      where: { id },
      include: {
        student: { select: { id: true, isDeleted: true } }
      }
    });

    if (!reqRow || reqRow.isLocked || reqRow.student?.isDeleted) {
      await prisma.aICallRequest.update({
        where: { id },
        data: { processingToken: null, processingStartedAt: null, requestStatus: reqRow?.isLocked ? "MAX_ATTEMPTS_REACHED" : "CANCELLED" }
      });
      return { skipped: true, reason: "Request invalid or locked." };
    }

    const effectiveMax = Math.min(reqRow.maxAttempts || 3, 3);
    if (reqRow.attemptCount >= effectiveMax) {
      await prisma.aICallRequest.update({
        where: { id },
        data: {
          requestStatus: "MAX_ATTEMPTS_REACHED",
          isLocked: true,
          lockedAt: new Date(),
          nextRetryAt: null,
          processingToken: null,
          processingStartedAt: null
        }
      });
      return { skipped: true, reason: "Maximum 3 attempts already reached; request locked." };
    }

    const attemptNumber = reqRow.attemptCount + 1;

    // 2. Dispatch via provider
    const dispatchResult = await dispatchCall({
      schoolId: reqRow.schoolId,
      studentId: reqRow.studentId,
      parentPhone: reqRow.parentPhone,
      callPurpose: reqRow.callReason,
      verifiedContext: reqRow.verifiedContext || {},
      customReason: reqRow.customReason || "",
      metadata: {
        callRequestId: reqRow.id,
        attemptNumber
      }
    });

    const rawStatus = dispatchResult.status || "FAILED";
    const wasConnected = Boolean(dispatchResult.wasConnected || ["COMPLETED", "CONNECTED"].includes(rawStatus));

    let nextRequestStatus;
    let shouldLock = false;
    let lockedAt = null;
    let nextRetryAt = null;

    if (rawStatus === "COMPLETED") {
      nextRequestStatus = "COMPLETED";
    } else if (rawStatus === "CONNECTED") {
      // Connected to parent, even if ended early — distinguish from failed connection
      nextRequestStatus = "CONNECTED";
    } else if (rawStatus === "IN_PROGRESS" || rawStatus === "QUEUED") {
      nextRequestStatus = "IN_PROGRESS";
    } else {
      // Unsuccessful attempt (NO_ANSWER / BUSY / FAILED / PROVIDER_ERROR / TIMEOUT / DROPPED)
      if (attemptNumber >= effectiveMax) {
        nextRequestStatus = "MAX_ATTEMPTS_REACHED";
        shouldLock = true;
        lockedAt = new Date();
        nextRetryAt = null;
      } else {
        nextRequestStatus = "SCHEDULED";
        nextRetryAt = computeNextRetryTime();
      }
    }

    // 3. Persist AICallAttempt + update AICallRequest atomically
    const result = await prisma.$transaction(async (tx) => {
      const attempt = await tx.aICallAttempt.create({
        data: {
          callRequestId: reqRow.id,
          attemptNumber,
          provider: dispatchResult.provider || "AI_VOICE_AGENT",
          providerCallId: dispatchResult.providerCallId || null,
          callStatus: rawStatus,
          outcome: dispatchResult.outcome || null,
          wasConnected,
          failureReason: dispatchResult.failureReason || null,
          recordingUrl: dispatchResult.recordingUrl || null,
          transcript: dispatchResult.transcript || null,
          callSummary: dispatchResult.summary || null,
          duration: dispatchResult.duration || 0,
          cost: dispatchResult.cost ? parseFloat(dispatchResult.cost) : 0,
          startedAt: dispatchResult.startedAt || new Date(),
          answeredAt: dispatchResult.answeredAt || null,
          endedAt: dispatchResult.endedAt || null
        }
      });

      const updatedRequest = await tx.aICallRequest.update({
        where: { id: reqRow.id },
        data: {
          attemptCount: attemptNumber,
          requestStatus: nextRequestStatus,
          isLocked: shouldLock,
          lockedAt,
          nextRetryAt,
          processingToken: null,
          processingStartedAt: null
        },
        include: {
          attempts: { orderBy: { attemptNumber: "asc" } },
          student: {
            include: {
              user: { select: { name: true, userCode: true } },
              class: { select: { id: true, name: true } }
            }
          }
        }
      });

      return { attempt, callRequest: updatedRequest };
    });

    return { skipped: false, ...result };
  } catch (err) {
    // Always release processing claim lock on unexpected failure
    await prisma.aICallRequest.updateMany({
      where: { id, processingToken: claimToken },
      data: {
        processingToken: null,
        processingStartedAt: null,
        requestStatus: "SCHEDULED",
        nextRetryAt: computeNextRetryTime()
      }
    }).catch(() => {});
    throw err;
  }
}

/**
 * Create a new AICallRequest and immediately execute Attempt 1 (if within window).
 */
async function createAICallRequest(user, payload) {
  const schoolId = user.schoolId;
  const { studentId, callReason, customReason = "", contactType = "PRIMARY", date, period, academicYearId, feeId } = payload;

  if (!studentId || !callReason) {
    throw new Error("studentId and callReason are required.");
  }
  if (!VALID_PURPOSES.includes(callReason)) {
    throw new Error(`Invalid callReason. Allowed: ${VALID_PURPOSES.join(", ")}`);
  }
  if (callReason === "CUSTOM" && (!customReason || customReason.trim().length < 5)) {
    throw new Error("Please provide a clear reason (at least 5 characters) for custom AI calls.");
  }

  // Feature Toggle verification
  const aiCallingEnabled = await isEnabled(schoolId, FEATURES.AI_PARENT_CALLING);
  if (!aiCallingEnabled) {
    const err = new Error("AI Parent Calling is disabled for this school.");
    err.status = 403;
    throw err;
  }
  if (callReason === "ABSENCE_NOTIFICATION") {
    const absEnabled = await isEnabled(schoolId, FEATURES.AI_ABSENCE_CALLING);
    if (!absEnabled) {
      const err = new Error("AI Absence Calling is disabled for this school.");
      err.status = 403;
      throw err;
    }
  } else if (callReason === "FEE_PAYMENT_REMINDER") {
    const feeEnabled = await isEnabled(schoolId, FEATURES.AI_FEE_REMINDER_CALLING);
    if (!feeEnabled) {
      const err = new Error("AI Fee Reminder Calling is disabled for this school.");
      err.status = 403;
      throw err;
    }
  }

  const studentScope = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    select: { id: true, classId: true, schoolId: true }
  });
  if (!studentScope) {
    const err = new Error("Student not found in your school");
    err.status = 404;
    throw err;
  }
  await assertMentorFeeAccess(user, studentScope.classId);

  // Build verified DB context and enforce ClassMentor access (never trusts frontend preview fields)
  const ctx = await buildVerifiedCallContext(schoolId, studentId, callReason, customReason, contactType, {
    date,
    period,
    academicYearId,
    feeId
  });

  // Prevent accidental duplicate request for same student + reason (+ date/period for absence) today.
  // Locked (MAX_ATTEMPTS_REACHED) requests NEVER block an explicit new call request!
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  if (callReason === "ABSENCE_NOTIFICATION" && typeof prisma.aICallRequest.findMany === "function") {
    const existingAbsenceReqs = await prisma.aICallRequest.findMany({
      where: {
        schoolId,
        studentId: ctx.student.id,
        callReason: "ABSENCE_NOTIFICATION",
        isLocked: false,
        requestStatus: { notIn: ["CANCELLED"] }
      },
      include: { attempts: { orderBy: { attemptNumber: "asc" } } }
    });
    const matchedSessionDup = (existingAbsenceReqs || []).find((r) => {
      const f = r.verifiedContext?.verifiedFacts || {};
      return (
        f.date === ctx.verifiedContext?.verifiedFacts?.date &&
        (f.period || null) === (ctx.verifiedContext?.verifiedFacts?.period || null)
      );
    });
    if (matchedSessionDup) {
      return {
        isDuplicate: true,
        message: `An absence call request (#${matchedSessionDup.id}) already exists (${matchedSessionDup.requestStatus}) for this date and session.`,
        callRequest: matchedSessionDup
      };
    }
  }

  const activeExisting = await prisma.aICallRequest.findFirst({
    where: {
      schoolId,
      studentId: ctx.student.id,
      callReason,
      isLocked: false,
      requestStatus: { in: ["PENDING", "SCHEDULED", "IN_PROGRESS"] },
      createdAt: { gte: todayStart }
    },
    include: { attempts: { orderBy: { attemptNumber: "asc" } } }
  });

  if (activeExisting) {
    return {
      isDuplicate: true,
      message: `An active call request (#${activeExisting.id}) is already ${activeExisting.requestStatus} for this reason today.`,
      callRequest: activeExisting
    };
  }

  const withinWindow = isWithinCallingWindow();

  const newRequest = await prisma.aICallRequest.create({
    data: {
      schoolId,
      studentId: ctx.student.id,
      parentName: ctx.parentName,
      parentPhone: ctx.verifiedPhone,
      mentorId: ctx.mentorId,
      initiatedBy: user.id,
      academicYearId: ctx.activeYearId,
      callReason,
      customReason: customReason ? customReason.trim() : null,
      verifiedContext: ctx.verifiedContext,
      requestStatus: withinWindow ? "PENDING" : "SCHEDULED",
      attemptCount: 0,
      maxAttempts: 3,
      isLocked: false,
      nextRetryAt: withinWindow ? null : computeNextRetryTime()
    }
  });

  if (!withinWindow) {
    return {
      isQueued: true,
      message: "Call request created and scheduled for the next allowed school calling window.",
      callRequest: { ...newRequest, attempts: [] }
    };
  }

  // Execute Attempt 1 immediately
  const execRes = await executeCallAttempt(newRequest.id);
  return {
    isDuplicate: false,
    attempt: execRes.attempt,
    callRequest: execRes.callRequest
  };
}

/**
 * Explicitly retry a non-locked call request (never exceeds 3 attempts, never unlocks maxed requests).
 */
async function manualRetryCallRequest(callRequestId, user) {
  const reqRow = await prisma.aICallRequest.findFirst({
    where: { id: Number(callRequestId), schoolId: user.schoolId },
    include: { student: { select: { classId: true } } }
  });

  if (!reqRow) {
    const err = new Error("Call request not found");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, reqRow.student.classId);

  if (reqRow.isLocked || reqRow.requestStatus === "MAX_ATTEMPTS_REACHED" || reqRow.attemptCount >= Math.min(reqRow.maxAttempts, 3)) {
    const err = new Error("This call request has reached the maximum of 3 attempts and is permanently locked. Create a new call request to contact the parent again.");
    err.status = 400;
    throw err;
  }

  if (["COMPLETED", "CONNECTED", "CANCELLED"].includes(reqRow.requestStatus)) {
    const err = new Error(`Cannot retry a call request with status ${reqRow.requestStatus}.`);
    err.status = 400;
    throw err;
  }

  return executeCallAttempt(reqRow.id);
}

/**
 * Cancel a pending/scheduled call request.
 */
async function cancelCallRequest(callRequestId, user) {
  const reqRow = await prisma.aICallRequest.findFirst({
    where: { id: Number(callRequestId), schoolId: user.schoolId },
    include: { student: { select: { classId: true } } }
  });

  if (!reqRow) {
    const err = new Error("Call request not found");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, reqRow.student.classId);

  if (reqRow.isLocked || ["COMPLETED", "CONNECTED", "MAX_ATTEMPTS_REACHED"].includes(reqRow.requestStatus)) {
    const err = new Error(`Cannot cancel a call request that is already ${reqRow.requestStatus}.`);
    err.status = 400;
    throw err;
  }

  return prisma.aICallRequest.update({
    where: { id: reqRow.id },
    data: {
      requestStatus: "CANCELLED",
      nextRetryAt: null,
      processingToken: null,
      processingStartedAt: null
    }
  });
}

/**
 * Handle async webhook callbacks for AICallAttempt (if external telephony provider notifies asynchronously).
 */
async function handleCallRequestAttemptWebhook(payload) {
  const normalized = normalizeWebhookPayload(payload);
  const providerCallId = normalized.providerCallId;
  if (!providerCallId) return null;

  const attempt = await prisma.aICallAttempt.findUnique({
    where: { providerCallId },
    include: { callRequest: true }
  });
  if (!attempt || !attempt.callRequest) return null;

  const reqRow = attempt.callRequest;

  // Reject cross-school or wrong-student callback spoofing when metadata/variables include tenant IDs
  const meta = normalized.metadata || {};
  const metaSchoolId = meta.schoolId ?? meta.school_id;
  const metaStudentId = meta.studentId ?? meta.student_id;
  if (
    (metaSchoolId !== undefined && Number(metaSchoolId) !== reqRow.schoolId) ||
    (metaStudentId !== undefined && Number(metaStudentId) !== reqRow.studentId)
  ) {
    const err = new Error("Webhook metadata does not match target call request.");
    err.status = 403;
    throw err;
  }

  // Idempotency: prevent duplicate callbacks from mutating locked or finalized calls/attempts
  const TERMINAL_ATTEMPT_STATUSES = [
    "COMPLETED", "CONNECTED", "NO_ANSWER", "BUSY",
    "DROPPED", "TIMEOUT", "FAILED", "PROVIDER_ERROR", "CANCELLED"
  ];
  const TERMINAL_REQUEST_STATUSES = ["COMPLETED", "CONNECTED", "CANCELLED", "MAX_ATTEMPTS_REACHED"];
  if (
    reqRow.isLocked ||
    TERMINAL_REQUEST_STATUSES.includes(reqRow.requestStatus) ||
    TERMINAL_ATTEMPT_STATUSES.includes(attempt.callStatus)
  ) {
    return {
      updated: false,
      ignored: true,
      duplicate: true,
      requestId: reqRow.id,
      status: reqRow.requestStatus
    };
  }

  const rawStatus = normalized.rawStatus;
  let mappedStatus = attempt.callStatus;
  if (["COMPLETED", "ENDED", "SUCCESS"].includes(rawStatus)) mappedStatus = "COMPLETED";
  else if (["CONNECTED", "ANSWERED"].includes(rawStatus)) mappedStatus = "CONNECTED";
  else if (["NO_ANSWER", "UNANSWERED"].includes(rawStatus)) mappedStatus = "NO_ANSWER";
  else if (["BUSY"].includes(rawStatus)) mappedStatus = "BUSY";
  else if (["DROPPED"].includes(rawStatus)) mappedStatus = "DROPPED";
  else if (["TIMEOUT"].includes(rawStatus)) mappedStatus = "TIMEOUT";
  else if (["PROVIDER_ERROR"].includes(rawStatus)) mappedStatus = "PROVIDER_ERROR";
  else if (["FAILED", "ERROR"].includes(rawStatus)) mappedStatus = "FAILED";

  const wasConnected = ["COMPLETED", "CONNECTED"].includes(mappedStatus) || Boolean(normalized.answeredBy);
  const effectiveMax = Math.min(reqRow.maxAttempts || 3, 3);

  let nextRequestStatus = reqRow.requestStatus;
  let shouldLock = reqRow.isLocked;
  let lockedAt = reqRow.lockedAt;
  let nextRetryAt = null;

  if (mappedStatus === "COMPLETED") {
    nextRequestStatus = "COMPLETED";
  } else if (mappedStatus === "CONNECTED") {
    nextRequestStatus = "CONNECTED";
  } else if (RETRYABLE_FAILURE_STATUSES.includes(mappedStatus)) {
    if (reqRow.attemptCount >= effectiveMax) {
      nextRequestStatus = "MAX_ATTEMPTS_REACHED";
      shouldLock = true;
      lockedAt = new Date();
    } else {
      nextRequestStatus = "SCHEDULED";
      nextRetryAt = computeNextRetryTime();
    }
  }

  await prisma.$transaction([
    prisma.aICallAttempt.update({
      where: { id: attempt.id },
      data: {
        callStatus: mappedStatus,
        wasConnected,
        outcome: normalized.outcome || attempt.outcome,
        failureReason: normalized.failureReason || attempt.failureReason,
        recordingUrl: normalized.recordingUrl || attempt.recordingUrl,
        transcript: normalized.transcript || attempt.transcript,
        callSummary: normalized.summary || attempt.callSummary,
        duration: normalized.duration !== undefined ? normalized.duration : attempt.duration,
        endedAt: new Date()
      }
    }),
    prisma.aICallRequest.update({
      where: { id: reqRow.id },
      data: {
        requestStatus: nextRequestStatus,
        isLocked: shouldLock,
        lockedAt,
        nextRetryAt,
        processingToken: null,
        processingStartedAt: null
      }
    })
  ]);

  return { updated: true, requestId: reqRow.id, status: nextRequestStatus };
}

/**
 * Format request for frontend with permission-aware phone masking & recording guard.
 */
function formatCallRequest(reqRow, canViewUnmasked) {
  return {
    id: reqRow.id,
    schoolId: reqRow.schoolId,
    studentId: reqRow.studentId,
    studentName: reqRow.student?.user?.name || "Student",
    admissionNo: reqRow.student?.user?.userCode || "N/A",
    className: reqRow.student?.class?.name || "Class",
    parentName: reqRow.parentName || reqRow.student?.fatherName || "Parent",
    parentPhone: canViewUnmasked ? reqRow.parentPhone : maskPhoneNumber(reqRow.parentPhone),
    callReason: reqRow.callReason,
    customReason: reqRow.customReason,
    verifiedContext: reqRow.verifiedContext,
    requestStatus: reqRow.requestStatus,
    attemptCount: reqRow.attemptCount,
    maxAttempts: Math.min(reqRow.maxAttempts || 3, 3),
    isLocked: reqRow.isLocked,
    lockedAt: reqRow.lockedAt,
    nextRetryAt: reqRow.nextRetryAt,
    canManualRetry:
      !reqRow.isLocked &&
      reqRow.requestStatus !== "MAX_ATTEMPTS_REACHED" &&
      reqRow.attemptCount < Math.min(reqRow.maxAttempts || 3, 3) &&
      !["COMPLETED", "CONNECTED", "CANCELLED", "IN_PROGRESS"].includes(reqRow.requestStatus),
    createdAt: reqRow.createdAt,
    updatedAt: reqRow.updatedAt,
    attempts: (reqRow.attempts || []).map(a => ({
      id: a.id,
      attemptNumber: a.attemptNumber,
      provider: a.provider,
      callStatus: a.callStatus,
      outcome: a.outcome,
      wasConnected: a.wasConnected,
      failureReason: a.failureReason,
      recordingUrl: a.recordingUrl,
      transcript: a.transcript,
      callSummary: a.callSummary,
      duration: a.duration,
      startedAt: a.startedAt,
      answeredAt: a.answeredAt,
      endedAt: a.endedAt,
      createdAt: a.createdAt
    }))
  };
}

async function getClassCallRequests(user, classId, filters = {}) {
  const schoolId = user.schoolId;
  await assertMentorFeeAccess(user, classId);

  const where = {
    schoolId,
    student: { classId: Number(classId) }
  };
  if (filters.status) where.requestStatus = filters.status;
  if (filters.reason) where.callReason = filters.reason;

  const rows = await prisma.aICallRequest.findMany({
    where,
    include: {
      attempts: { orderBy: { attemptNumber: "asc" } },
      student: {
        include: {
          user: { select: { name: true, userCode: true } },
          class: { select: { id: true, name: true } }
        }
      }
    },
    orderBy: { createdAt: "desc" },
    take: 100
  });

  const canViewUnmasked =
    user.role === "principal" ||
    (await isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return rows.map(r => formatCallRequest(r, canViewUnmasked));
}

async function getStudentCallRequests(user, studentId) {
  const schoolId = user.schoolId;
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false }
  });
  if (!student) {
    const err = new Error("Student not found");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, student.classId);

  const rows = await prisma.aICallRequest.findMany({
    where: { schoolId, studentId: student.id },
    include: {
      attempts: { orderBy: { attemptNumber: "asc" } },
      student: {
        include: {
          user: { select: { name: true, userCode: true } },
          class: { select: { id: true, name: true } }
        }
      }
    },
    orderBy: { createdAt: "desc" }
  });

  const canViewUnmasked =
    user.role === "principal" ||
    (await isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return rows.map(r => formatCallRequest(r, canViewUnmasked));
}

async function getCallRequestById(user, callRequestId) {
  const schoolId = user.schoolId;
  const row = await prisma.aICallRequest.findFirst({
    where: { id: Number(callRequestId), schoolId },
    include: {
      attempts: { orderBy: { attemptNumber: "asc" } },
      student: {
        include: {
          user: { select: { name: true, userCode: true } },
          class: { select: { id: true, name: true } }
        }
      }
    }
  });
  if (!row) {
    const err = new Error("Call request not found");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, row.student.classId);

  const canViewUnmasked =
    user.role === "principal" ||
    (await isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return formatCallRequest(row, canViewUnmasked);
}

/**
 * Scheduler tick: pick up eligible scheduled retries and execute them safely.
 */
async function processDueCallRetries() {
  const now = new Date();
  const staleThreshold = new Date(now.getTime() - 5 * 60 * 1000);

  if (!isWithinCallingWindow()) {
    return { processed: 0, skippedReason: "Outside configured calling window" };
  }

  const dueRequests = await prisma.aICallRequest.findMany({
    where: {
      isLocked: false,
      attemptCount: { lt: 3 },
      requestStatus: { in: ["PENDING", "SCHEDULED"] },
      nextRetryAt: { lte: now },
      student: { isDeleted: false },
      OR: [
        { processingToken: null },
        { processingStartedAt: { lt: staleThreshold } }
      ]
    },
    orderBy: { nextRetryAt: "asc" },
    take: 20,
    select: { id: true }
  });

  let processed = 0;
  for (const item of dueRequests) {
    try {
      const res = await executeCallAttempt(item.id);
      if (!res.skipped) processed++;
    } catch (err) {
      console.error(`[CallRetryScheduler] Failed processing request #${item.id}:`, err.message);
    }
  }

  return { processed, found: dueRequests.length };
}

module.exports = {
  buildVerifiedCallContext,
  previewCallDetails,
  createAICallRequest,
  executeCallAttempt,
  manualRetryCallRequest,
  cancelCallRequest,
  handleCallRequestAttemptWebhook,
  getClassCallRequests,
  getStudentCallRequests,
  getCallRequestById,
  processDueCallRetries
};
