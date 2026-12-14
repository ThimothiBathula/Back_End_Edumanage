const prisma = require("../../config/prisma");
const featureService = require("../feature/feature.service");
const { FEATURES } = require("../../constants/features");
const { assertMentorFeeAccess } = require("../fees/fee.service");
const sendSMS = require("../../utils/sendSMS");

const VALID_REASONS = [
  "ABSENCE",
  "FEE_REMINDER",
  "ATTENDANCE",
  "BEHAVIOUR",
  "ACADEMIC",
  "GENERAL",
  "CUSTOM"
];

const VALID_TYPES = ["IN_APP", "SMS", "EMAIL"];

function maskPhone(phone) {
  if (!phone) return null;
  const cleaned = String(phone).trim();
  if (cleaned.length <= 4) return "****";
  return `${cleaned.slice(0, 2)}${"*".repeat(Math.max(cleaned.length - 4, 3))}${cleaned.slice(-2)}`;
}

/**
 * Verify teacher is active ClassMentor for student's class (or principal).
 */
async function assertCommunicationAccess(user, classId) {
  if (user.role === "superadmin") {
    const err = new Error("Forbidden: SuperAdmin does not send class mentor parent messages directly.");
    err.status = 403;
    throw err;
  }
  return assertMentorFeeAccess(user, classId);
}

/**
 * Build verified parent message templates strictly from database records.
 */
exports.getVerifiedTemplates = async (user, studentId, reason = null) => {
  const schoolId = user.schoolId;
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    include: {
      user: { select: { name: true, userCode: true, email: true } },
      class: { select: { id: true, name: true } },
      school: { select: { name: true, smsEnabled: true } }
    }
  });
  if (!student) {
    const err = new Error("Student not found in your school");
    err.status = 404;
    throw err;
  }

  await assertCommunicationAccess(user, student.classId);

  const studentName = student.user?.name || "Student";
  const className = student.class?.name || "Class";
  const schoolName = student.school?.name || "School";

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const [todayAttendance, recentAttendance, pendingFee, latestBehaviour, latestMarks] = await Promise.all([
    prisma.attendance.findFirst({
      where: { schoolId, studentId: student.id, date: today, isDeleted: false },
      orderBy: { createdAt: "desc" }
    }),
    prisma.attendance.findMany({
      where: { schoolId, studentId: student.id, isDeleted: false },
      orderBy: { date: "desc" },
      take: 30
    }),
    prisma.fee.findFirst({
      where: { schoolId, studentId: student.id, isDeleted: false, pendingAmount: { gt: 0 } },
      orderBy: { dueDate: "asc" }
    }),
    prisma.studentBehaviour.findFirst({
      where: { schoolId, studentId: student.id, isDeleted: false },
      orderBy: { observationDate: "desc" }
    }),
    prisma.marks.findMany({
      where: { schoolId, studentId: student.id, isDeleted: false },
      include: { subject: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 5
    })
  ]);

  const totalAtt = recentAttendance.length;
  const presentAtt = recentAttendance.filter(a => a.status === "PRESENT").length;
  const attPct = totalAtt > 0 ? Math.round((presentAtt / totalAtt) * 100) : null;

  const templates = {
    ABSENCE: todayAttendance?.status === "ABSENT"
      ? `Dear Parent, your child ${studentName} (${className}) was marked absent on ${today.toLocaleDateString()}. Please contact the class mentor if you have any concerns.`
      : `Dear Parent, regarding ${studentName} (${className})'s attendance today (${today.toLocaleDateString()}), please contact the class mentor at ${schoolName} if you have any updates.`,

    FEE_REMINDER: pendingFee
      ? `Dear Parent, your child ${studentName} (${className}) has a pending ${pendingFee.feeType} fee balance of ₹${pendingFee.pendingAmount.toLocaleString()} (due on ${new Date(pendingFee.dueDate).toLocaleDateString()}). Please contact the class mentor for payment details.`
      : `Dear Parent, regarding school fee records for ${studentName} (${className}), please contact the class mentor for fee details.`,

    ATTENDANCE: attPct !== null
      ? `Dear Parent, ${studentName} (${className}) currently has ${attPct}% attendance (${presentAtt}/${totalAtt} recorded sessions) at ${schoolName}. Please reach out to the class mentor to discuss attendance consistency.`
      : `Dear Parent, please contact the class mentor regarding ${studentName} (${className})'s attendance record at ${schoolName}.`,

    BEHAVIOUR: latestBehaviour
      ? `Dear Parent, a ${latestBehaviour.category.toLowerCase()} behaviour observation (${latestBehaviour.severity} priority) was recorded for ${studentName} (${className}) on ${new Date(latestBehaviour.observationDate).toLocaleDateString()}. Please contact the class mentor to discuss.`
      : `Dear Parent, please contact the class mentor regarding ${studentName} (${className})'s classroom conduct and progress.`,

    ACADEMIC: latestMarks.length > 0
      ? `Dear Parent, recent academic assessment results for ${studentName} (${className}) are available (${latestMarks.map(m => `${m.subject?.name || "Subject"}: ${m.marks}/${m.maxMarks}`).join(", ")}). Please connect with the class mentor for academic review.`
      : `Dear Parent, please connect with the class mentor regarding ${studentName} (${className})'s academic progress.`,

    GENERAL: `Dear Parent, this is an announcement from the Class Mentor of ${className} at ${schoolName} regarding ${studentName}. Please check the school portal or reply to the mentor.`,

    CUSTOM: ""
  };

  if (reason && templates[reason] !== undefined) {
    return {
      studentId: student.id,
      studentName,
      className,
      smsEnabled: student.school?.smsEnabled || false,
      reason,
      template: templates[reason]
    };
  }

  return {
    studentId: student.id,
    studentName,
    className,
    smsEnabled: student.school?.smsEnabled || false,
    templates
  };
};

/**
 * Return verified parent contact choices for a student.
 */
exports.getVerifiedContacts = async (user, studentId) => {
  const schoolId = user.schoolId;
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    include: {
      user: { select: { name: true, email: true, userCode: true } },
      class: { select: { id: true, name: true } }
    }
  });
  if (!student) {
    const err = new Error("Student not found");
    err.status = 404;
    throw err;
  }

  await assertCommunicationAccess(user, student.classId);

  const canViewUnmasked =
    user.role === "principal" ||
    (await featureService.isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  const contacts = [];
  if (student.phone) {
    contacts.push({
      contactType: "PRIMARY",
      label: `Primary (${student.fatherName || student.motherName || "Parent"})`,
      phone: canViewUnmasked ? student.phone : maskPhone(student.phone),
      masked: !canViewUnmasked
    });
  }
  if (student.altPhone) {
    contacts.push({
      contactType: "ALTERNATE",
      label: `Alternate (${student.motherName || student.fatherName || "Guardian"})`,
      phone: canViewUnmasked ? student.altPhone : maskPhone(student.altPhone),
      masked: !canViewUnmasked
    });
  }

  return {
    studentId: student.id,
    studentName: student.user?.name,
    className: student.class?.name,
    fatherName: student.fatherName,
    motherName: student.motherName,
    email: student.user?.email || null,
    contacts
  };
};

/**
 * Send a custom or templated message to a verified parent contact.
 */
exports.sendParentMessage = async (user, payload) => {
  const schoolId = user.schoolId;
  const {
    studentId,
    contactType = "PRIMARY",
    communicationType = "IN_APP",
    communicationReason = "CUSTOM",
    messageContent
  } = payload;

  if (!studentId) throw new Error("studentId is required");
  if (!VALID_REASONS.includes(communicationReason)) {
    throw new Error(`Invalid communicationReason. Must be one of: ${VALID_REASONS.join(", ")}`);
  }
  if (!VALID_TYPES.includes(communicationType)) {
    throw new Error(`Invalid communicationType. Must be one of: ${VALID_TYPES.join(", ")}`);
  }
  if (!messageContent || !messageContent.trim() || messageContent.trim().length < 5) {
    throw new Error("Message content must be at least 5 characters");
  }

  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    include: {
      user: { select: { id: true, name: true, email: true, userCode: true } },
      class: { select: { id: true, name: true } },
      school: { select: { id: true, name: true, smsEnabled: true, smsLimit: true, smsUsed: true } }
    }
  });
  if (!student) {
    const err = new Error("Student not found in your school");
    err.status = 404;
    throw err;
  }

  const access = await assertCommunicationAccess(user, student.classId);

  // Resolve verified phone from student record
  const verifiedPhone =
    contactType === "ALTERNATE" && student.altPhone
      ? student.altPhone
      : student.phone;

  if (!verifiedPhone && communicationType === "SMS") {
    throw new Error("No verified parent phone number found for this student");
  }

  const parentName =
    contactType === "ALTERNATE"
      ? (student.motherName || student.fatherName || "Parent")
      : (student.fatherName || student.motherName || "Parent");

  let mentorId = access.teacher?.id || null;
  if (!mentorId) {
    const cm = await prisma.classMentor.findFirst({
      where: { schoolId, classId: student.classId, isActive: true },
      select: { teacherId: true }
    });
    mentorId = cm?.teacherId || null;
  }

  // Enforce school communication workflow & authorization before sending
  if (communicationType === "SMS") {
    if (!student.school?.smsEnabled) {
      const err = new Error("SMS communication workflow is disabled for this school. Enable SMS settings or use In-App notification.");
      err.status = 403;
      throw err;
    }
    if (student.school.smsLimit && student.school.smsUsed >= student.school.smsLimit) {
      const err = new Error("School SMS limit reached. Please contact SuperAdmin.");
      err.status = 403;
      throw err;
    }
  }

  // Create initial PENDING record
  const commRecord = await prisma.parentCommunication.create({
    data: {
      schoolId,
      studentId: student.id,
      parentName,
      parentPhone: verifiedPhone || "IN_APP",
      mentorId,
      sentByUserId: user.id,
      communicationType,
      communicationReason,
      messageContent: messageContent.trim(),
      status: "PENDING"
    }
  });

  const now = new Date();
  let finalStatus = "SENT";
  let providerMessageId = null;
  let failureReason = null;
  let deliveredAt = null;

  try {
    if (communicationType === "IN_APP") {
      // Deliver directly into school notification inbox for student/parent portal
      const notif = await prisma.notification.create({
        data: {
          schoolId,
          userId: student.userId,
          role: "STUDENT",
          title: `Mentor Message: ${communicationReason.replace(/_/g, " ")}`,
          message: messageContent.trim(),
          type: `PARENT_COMM_${communicationReason}`
        }
      });
      providerMessageId = `notif_${notif.id}`;
      finalStatus = "DELIVERED";
      deliveredAt = now;
    } else if (communicationType === "SMS") {
      if (process.env.MSG91_API_KEY && process.env.MSG91_FLOW_ID) {
        const smsRes = await sendSMS(verifiedPhone, {
          name: student.user?.name || "Student",
          message: messageContent.trim()
        });
        if (smsRes?.success) {
          finalStatus = "SENT";
          providerMessageId = smsRes.data?.request_id || `msg91_${commRecord.id}`;
          await prisma.school.update({
            where: { id: schoolId },
            data: { smsUsed: { increment: 1 } }
          });
        } else {
          finalStatus = "FAILED";
          failureReason = "SMS provider rejected or failed to deliver";
        }
      } else if ((process.env.SMS_PROVIDER || "").toLowerCase() === "mock") {
        // Explicit mock mode configured via env
        finalStatus = "SENT";
        providerMessageId = `mock_sms_${commRecord.id}_${Date.now()}`;
        await prisma.school.update({
          where: { id: schoolId },
          data: { smsUsed: { increment: 1 } }
        });
      } else {
        finalStatus = "FAILED";
        failureReason = "SMS provider credentials (MSG91_API_KEY / MSG91_FLOW_ID) are not configured";
      }
    } else if (communicationType === "EMAIL") {
      if (!student.user?.email) {
        finalStatus = "FAILED";
        failureReason = "No student/parent email address on record";
      } else {
        const sendEmail = require("../../utils/sendEmail");
        await sendEmail({
          to: student.user.email,
          subject: `${student.school?.name || "EduManage Pro"} — ${communicationReason.replace(/_/g, " ")}`,
          text: messageContent.trim()
        });
        finalStatus = "SENT";
        providerMessageId = `email_${commRecord.id}_${Date.now()}`;
      }
    }
  } catch (dispatchErr) {
    finalStatus = "FAILED";
    failureReason = dispatchErr.message || "Delivery failed";
  }

  const updated = await prisma.parentCommunication.update({
    where: { id: commRecord.id },
    data: {
      status: finalStatus,
      providerMessageId,
      failureReason,
      sentAt: finalStatus === "FAILED" ? null : now,
      deliveredAt
    },
    include: {
      student: { include: { user: { select: { name: true, userCode: true } }, class: { select: { name: true } } } },
      sender: { select: { name: true, role: true } }
    }
  });

  const canViewUnmasked =
    user.role === "principal" ||
    (await featureService.isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return {
    ...updated,
    parentPhone: canViewUnmasked ? updated.parentPhone : maskPhone(updated.parentPhone)
  };
};

/**
 * Get message history for a specific student.
 */
exports.getStudentMessages = async (user, studentId, filters = {}) => {
  const schoolId = user.schoolId;
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false }
  });
  if (!student) {
    const err = new Error("Student not found");
    err.status = 404;
    throw err;
  }

  await assertCommunicationAccess(user, student.classId);

  const where = { schoolId, studentId: student.id };
  if (filters.reason) where.communicationReason = filters.reason;

  const rows = await prisma.parentCommunication.findMany({
    where,
    include: {
      sender: { select: { id: true, name: true, role: true } },
      mentor: { include: { user: { select: { name: true } } } }
    },
    orderBy: { createdAt: "desc" }
  });

  const canViewUnmasked =
    user.role === "principal" ||
    (await featureService.isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return rows.map(r => ({
    ...r,
    parentPhone: canViewUnmasked ? r.parentPhone : maskPhone(r.parentPhone)
  }));
};

/**
 * Get message history for an entire mentored class.
 */
exports.getClassMessages = async (user, classId, filters = {}) => {
  const schoolId = user.schoolId;
  await assertCommunicationAccess(user, classId);

  const where = {
    schoolId,
    student: { classId: Number(classId) }
  };
  if (filters.reason) where.communicationReason = filters.reason;
  if (filters.status) where.status = filters.status;

  const rows = await prisma.parentCommunication.findMany({
    where,
    include: {
      student: { include: { user: { select: { name: true, userCode: true } }, class: { select: { name: true } } } },
      sender: { select: { id: true, name: true, role: true } }
    },
    orderBy: { createdAt: "desc" },
    take: 100
  });

  const canViewUnmasked =
    user.role === "principal" ||
    (await featureService.isEnabled(schoolId, FEATURES.MENTOR_PARENT_CONTACT));

  return rows.map(r => ({
    ...r,
    parentPhone: canViewUnmasked ? r.parentPhone : maskPhone(r.parentPhone)
  }));
};

/**
 * Principal: School-wide message history.
 */
exports.getSchoolMessages = async (user, filters = {}) => {
  if (user.role !== "principal") {
    const err = new Error("Forbidden: Principal access required");
    err.status = 403;
    throw err;
  }
  const schoolId = user.schoolId;
  const where = { schoolId };
  if (filters.reason) where.communicationReason = filters.reason;
  if (filters.status) where.status = filters.status;
  if (filters.classId) where.student = { classId: Number(filters.classId) };

  return prisma.parentCommunication.findMany({
    where,
    include: {
      student: { include: { user: { select: { name: true, userCode: true } }, class: { select: { id: true, name: true } } } },
      sender: { select: { id: true, name: true, role: true } }
    },
    orderBy: { createdAt: "desc" },
    take: 150
  });
};
