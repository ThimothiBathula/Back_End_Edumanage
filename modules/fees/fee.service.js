const prisma = require("../../config/prisma");
const { captureAuditLog } = require("../../utils/auditLogger");
const xlsx = require("xlsx");
const fs = require("fs");

// ─── BULK UPLOAD FEES ────────────────────────────────────────────────────────
exports.bulkUpload = async (file, user) => {

  const schoolId = user.schoolId;

  const workbook = file.buffer
    ? xlsx.read(file.buffer, { type: "buffer" })
    : xlsx.readFile(file.path);
  const sheetName = workbook.SheetNames[0];
  const sheetData = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName]);

  const results = {
    total: sheetData.length,
    success: 0,
    failed: 0,
    errors: []
  };

  // 🔥 OPTIMIZATION: Map students by userCode (O(1) lookup)
  const allStudents = await prisma.student.findMany({
    where: { schoolId, isDeleted: false },
    include: { user: true }
  });

  const studentMap = {};
  allStudents.forEach(s => {
    studentMap[String(s.user.userCode)] = s;
  });

  for (let i = 0; i < sheetData.length; i++) {

    const row = sheetData[i];
    const rowNum = i + 2;

    try {

      const { StudentCode, TotalFee, PaidAmount, DueDate } = row;

      // 🔹 Required validation
      if (!StudentCode || TotalFee === undefined || !DueDate) {
        throw new Error("Missing required fields");
      }

      const student = studentMap[String(StudentCode)];
      if (!student) {
        throw new Error(`Student ${StudentCode} not found`);
      }

      // 🔹 Numeric validation
      const total = Number(TotalFee);
      if (isNaN(total) || total <= 0) {
        throw new Error("Invalid TotalFee");
      }

      const paid = Number(PaidAmount) || 0;
      if (paid < 0) {
        throw new Error("Invalid PaidAmount");
      }

      if (paid > total) {
        throw new Error("PaidAmount cannot exceed TotalFee");
      }

      // 🔹 Date validation
      const due = new Date(DueDate);
      if (isNaN(due.getTime())) {
        throw new Error("Invalid DueDate");
      }

      // 🔹 Duplicate check
      const exists = await prisma.fee.findFirst({
        where: {
          studentId: student.id,
          schoolId,
          isDeleted: false
        }
      });

      if (exists) {
        throw new Error("Fee already exists");
      }

      const pending = total - paid;

      let status = "PENDING";
      if (pending <= 0) status = "PAID";
      else if (paid > 0) status = "PARTIAL";

      const feeData = {
        schoolId,
        studentId: student.id,
        studentName: student.user.name,

        // ✅ FIXED
        classId: student.classId,

        totalFee: total,
        paidAmount: paid,
        pendingAmount: pending,
        paymentStatus: status,
        dueDate: due
      };

      await captureAuditLog({
        modelName: "fee",
        entityId: 0,
        actionType: "CREATE",
        oldData: null,
        newData: feeData,
        user,
        module: "FEE_MODULE"
      });

      results.success++;

    } catch (err) {
      results.failed++;
      results.errors.push(`Row ${rowNum}: ${err.message}`);
    }
  }

  // 🔥 Safe cleanup
  try {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
  } catch (_) { }

  return results;
};

// ─── UPDATE PAYMENT MANUALLY ────────────────────────────────────────
exports.updatePayment = async (feeId, data, user) => {

  const schoolId = user.schoolId;

  return prisma.$transaction(async (tx) => {

    const fee = await tx.fee.findFirst({
      where: {
        id: Number(feeId),
        schoolId,
        isDeleted: false
      }
    });

    if (!fee) throw new Error("Fee record not found");

    const amount = Number(data.amount);

    if (isNaN(amount) || amount <= 0) {
      throw new Error("Invalid payment amount");
    }

    if (amount > fee.pendingAmount) {
      throw new Error("Amount exceeds pending");
    }

    // 🔹 Validate online / offline
    if (!["ONLINE", "OFFLINE"].includes(data.paymentMode)) {
      throw new Error("Invalid payment mode");
    }

    let utrNumber = null;
    let transactionId = null;

    if (data.paymentMode === "ONLINE") {
      if (!data.utrNumber) throw new Error("UTR Number is required for online payments");
      
      const utrExists = await tx.paymentHistory.findUnique({
        where: { utrNumber: data.utrNumber }
      });
      if (utrExists) throw new Error("UTR Number already used");
      
      utrNumber = data.utrNumber;
    } else {
      transactionId = "TXN" + Date.now() + Math.floor(Math.random() * 1000);
    }

    const newPaid = fee.paidAmount + amount;
    const newPending = fee.pendingAmount - amount;

    const newStatus =
      newPending <= 0 ? "PAID" :
        newPaid > 0 ? "PARTIAL" : "PENDING";

    const updatedFee = await tx.fee.update({
      where: { id: fee.id },
      data: {
        paidAmount: newPaid,
        pendingAmount: newPending,
        paymentStatus: newStatus
      }
    });

    await tx.paymentHistory.create({
      data: {
        feeId: fee.id,
        schoolId,
        amount,
        updatedBy: user.id,
        paymentMode: data.paymentMode,
        utrNumber,
        transactionId,
        remarks: data.remarks || "Fee payment"
      }
    });

    return updatedFee;
  });
};

// ─── GET ALL FEES (ANALYTICS & LIST) ────────────────────────────────────────
exports.getAllFees = async (schoolId, filters = {}) => {

  const where = {
    schoolId,
    isDeleted: false
  };

  if (filters.classId && filters.classId !== "All") {
    where.classId = Number(filters.classId);
  }

  if (filters.status && filters.status !== "All") {
    where.paymentStatus = filters.status;
  }

  if (filters.feeType && filters.feeType !== "All") {
    where.feeType = filters.feeType;
  }

  if (filters.minAmount !== undefined && filters.minAmount !== "") {
    where.totalFee = { ...where.totalFee, gte: Number(filters.minAmount) };
  }

  if (filters.maxAmount !== undefined && filters.maxAmount !== "") {
    where.totalFee = { ...where.totalFee, lte: Number(filters.maxAmount) };
  }

  const page = Math.max(1, parseInt(filters.page) || 1);
  const limit = Math.max(1, parseInt(filters.limit) || 50);
  const skip = (page - 1) * limit;

  const [fees, totalCount, aggregations, overdueCount, statusGroups] =
    await Promise.all([

      prisma.fee.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,

        include: {
          // 🔥 ADD CLASS RELATION
          class: { select: { name: true } },

          payments: {
            where: { isDeleted: false },
            orderBy: { paymentDate: "desc" },
            take: 5,
            include: {
              user: { select: { name: true, role: true } }
            }
          }
        }
      }),

      prisma.fee.count({ where }),

      prisma.fee.aggregate({
        where,
        _sum: {
          paidAmount: true,
          pendingAmount: true
        }
      }),

      prisma.fee.count({
        where: {
          ...where,
          dueDate: { lt: new Date() },
          pendingAmount: { gt: 0 }
        }
      }),

      prisma.fee.groupBy({
        by: ["paymentStatus"],
        where,
        _count: { id: true }
      })
    ]);

  const statusMap = { PAID: 0, PARTIAL: 0, PENDING: 0 };

  statusGroups.forEach(g => {
    statusMap[g.paymentStatus] = g._count.id;
  });

  return {
    fees,
    analytics: {
      totalCollected: aggregations._sum.paidAmount || 0,
      totalPending: aggregations._sum.pendingAmount || 0,
      fullyPaid: statusMap.PAID,
      partiallyPaid: statusMap.PARTIAL,
      pending: statusMap.PENDING,
      overdue: overdueCount
    },
    pagination: {
      total: totalCount,
      page,
      limit,
      totalPages: Math.ceil(totalCount / limit)
    }
  };
};

// ─── GET STUDENT FEES (STUDENT DASHBOARD) ──────────────────────────────────
exports.getMyFees = async (user) => {

  const student = await prisma.student.findFirst({
    where: {
      userId: user.id,
      isDeleted: false
    }
  });

  if (!student) throw new Error("Student profile not found");

  return prisma.fee.findMany({
    where: {
      studentId: student.id,
      schoolId: user.schoolId,   // 🔥 SECURITY FIX
      isDeleted: false
    },

    include: {
      // 🔥 ADD CLASS
      class: { select: { name: true } },

      payments: {
        where: { isDeleted: false },
        orderBy: { paymentDate: "desc" },
        include: {
          user: { select: { name: true } }
        }
      }
    },

    orderBy: { createdAt: "desc" }
  });
};
// ─── ASSIGN FEE (CLASS or STUDENT) ──────────────────────────────────────────
exports.assignFee = async (data, user) => {

  const { type, target, totalFee, feeType, dueDate } = data;

  const amount = Number(totalFee);
  if (isNaN(amount) || amount <= 0) {
    throw new Error("Invalid total fee");
  }

  const due = new Date(dueDate);
  if (isNaN(due.getTime())) {
    throw new Error("Invalid due date");
  }

  return prisma.$transaction(async (tx) => {
    let students = [];

    if (type === "CLASS") {
      const classId = Number(target);
      const classData = await tx.classConfig.findFirst({
        where: { id: classId, schoolId: user.schoolId, status: "ACTIVE" }
      });
      if (!classData) throw new Error("Invalid class");

      students = await tx.student.findMany({
        where: { schoolId: user.schoolId, classId, isDeleted: false },
        include: { user: true }
      });
      if (students.length === 0) throw new Error("No students found in this class");

    } else if (type === "SCHOOL") {
      students = await tx.student.findMany({
        where: { schoolId: user.schoolId, isDeleted: false },
        include: { user: true }
      });
      if (students.length === 0) throw new Error("No students found in this school");

    } else if (type === "STUDENT") {
      const student = await tx.student.findFirst({
        where: { id: Number(target), schoolId: user.schoolId, isDeleted: false },
        include: { user: true }
      });
      if (!student) throw new Error("Student not found");
      students = [student];
    } else {
      throw new Error("Invalid assignment type");
    }

    // 2. Fetch existing fees for these students
    const existingFees = await tx.fee.findMany({
      where: {
        schoolId: user.schoolId,
        studentId: { in: students.map(s => s.id) },
        feeType: feeType || "Tuition",
        isDeleted: false
      }
    });

    const existingMap = new Map(existingFees.map(f => [f.studentId, f]));
    const newFeeRecords = [];

    // 3. Process each student
    for (const s of students) {
      const existing = existingMap.get(s.id);

      if (existing) {
        // INCREASE the existing fee instead of throwing duplicate error
        const newTotal = existing.totalFee + amount;
        const newPending = existing.pendingAmount + amount;
        const newStatus = existing.paidAmount >= newTotal ? "PAID" : existing.paidAmount > 0 ? "PARTIAL" : "PENDING";
        
        await tx.fee.update({
          where: { id: existing.id },
          data: {
            totalFee: newTotal,
            pendingAmount: newPending,
            paymentStatus: newStatus,
            dueDate: due // Extend due date
          }
        });
      } else {
        // CREATE new fee
        newFeeRecords.push({
          schoolId: user.schoolId,
          studentId: s.id,
          studentName: s.user.name,
          classId: s.classId,
          totalFee: amount,
          pendingAmount: amount,
          feeType: feeType || "Tuition",
          dueDate: due,
          paymentStatus: "PENDING"
        });
      }
    }

    // 4. Insert new records in bulk
    if (newFeeRecords.length > 0) {
      await tx.fee.createMany({
        data: newFeeRecords
      });
    }

    return true;
  });
};

// ─── GET RECEIPT ────────────────────────────────────────────────────────────
exports.getReceipt = async (paymentId, user) => {
  const payment = await prisma.paymentHistory.findFirst({
    where: {
      id: Number(paymentId),
      schoolId: user.schoolId,
      isDeleted: false
    },
    include: {
      fee: {
        include: {
          class: { select: { name: true } },
          student: { select: { userId: true } }
        }
      },
      school: { select: { name: true } }
    }
  });

  if (!payment) throw new Error("Payment record not found");

  if (user.role === "student" && payment.fee.student?.userId !== user.id) {
    const err = new Error("Forbidden: You can only view your own fee receipts");
    err.status = 403;
    throw err;
  }

  if (user.role === "teacher") {
    await assertMentorFeeAccess(user, payment.fee.classId);
  }

  return {
    studentName: payment.fee.studentName,
    className: payment.fee.class.name,
    feeType: payment.fee.feeType,
    totalFee: payment.fee.totalFee,
    paidAmount: payment.amount,
    paymentMode: payment.paymentMode,
    utrNumber: payment.utrNumber,
    transactionId: payment.transactionId,
    paymentDate: payment.paymentDate,
    schoolName: payment.school.name
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// MENTOR FEE MANAGEMENT & PRINCIPAL MONITORING
// ─────────────────────────────────────────────────────────────────────────────

async function assertMentorFeeAccess(user, classId) {
  const schoolId = user.schoolId;
  if (!schoolId) {
    const err = new Error("Unauthorized: School context required");
    err.status = 401;
    throw err;
  }

  // SuperAdmin must not directly manage individual student fee records unless explicitly authorized
  if (user.role === "superadmin") {
    const err = new Error("Forbidden: SuperAdmin cannot directly manage individual student fee records.");
    err.status = 403;
    throw err;
  }

  const classConfig = await prisma.classConfig.findFirst({
    where: { id: Number(classId), schoolId }
  });
  if (!classConfig) {
    const err = new Error("Class not found in this school");
    err.status = 404;
    throw err;
  }

  if (user.role === "principal" || user.role === "accountant") {
    return { classConfig, teacher: null };
  }

  if (user.role === "teacher") {
    const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
    if (!teacher || teacher.schoolId !== schoolId) {
      const err = new Error("Teacher profile not found");
      err.status = 403;
      throw err;
    }

    const activeYear = await prisma.academicYear.findFirst({
      where: { schoolId, status: "ACTIVE" },
      select: { id: true }
    });

    const assignment = await prisma.classMentor.findFirst({
      where: {
        schoolId,
        classId: Number(classId),
        teacherId: teacher.id,
        isActive: true,
        ...(activeYear && { academicYearId: activeYear.id })
      }
    });

    if (!assignment) {
      const err = new Error("Forbidden: You are not the assigned Class Mentor for this class.");
      err.status = 403;
      throw err;
    }

    return { classConfig, teacher, assignment };
  }

  const err = new Error("Forbidden");
  err.status = 403;
  throw err;
}

exports.assertMentorFeeAccess = assertMentorFeeAccess;

/**
 * Mentor/Principal: Detailed class fee ledger including payment history & student coverage.
 */
exports.getMentorClassFees = async (classId, user) => {
  await assertMentorFeeAccess(user, classId);
  const schoolId = user.schoolId;
  const targetClassId = Number(classId);

  const [students, fees, feeMessages, feeCallRequests] = await Promise.all([
    prisma.student.findMany({
      where: { schoolId, classId: targetClassId, isDeleted: false, status: "ACTIVE" },
      include: {
        user: { select: { id: true, name: true, userCode: true } }
      },
      orderBy: { user: { name: "asc" } }
    }),
    prisma.fee.findMany({
      where: { schoolId, classId: targetClassId, isDeleted: false },
      include: {
        student: {
          include: {
            user: { select: { id: true, name: true, userCode: true } }
          }
        },
        payments: {
          where: { isDeleted: false },
          orderBy: { paymentDate: "desc" },
          include: {
            user: { select: { id: true, name: true, role: true } }
          }
        }
      },
      orderBy: [{ dueDate: "asc" }, { studentName: "asc" }]
    }),
    prisma.parentCommunication.findMany({
      where: {
        schoolId,
        communicationReason: "FEE_REMINDER",
        student: { classId: targetClassId }
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, studentId: true, status: true, createdAt: true }
    }),
    prisma.aICallRequest.findMany({
      where: {
        schoolId,
        callReason: { in: ["FEE_PAYMENT_REMINDER", "FEE_UPDATE_FOLLOWUP"] },
        student: { classId: targetClassId }
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, studentId: true, requestStatus: true, attemptCount: true, isLocked: true, createdAt: true }
    })
  ]);

  const now = new Date();
  let totalFeeSum = 0;
  let totalPaidSum = 0;
  let totalPendingSum = 0;
  let overdueCount = 0;
  let paidCount = 0;
  let partialCount = 0;
  let pendingCount = 0;

  const studentIdsWithFees = new Set();

  const records = fees.map(f => {
    studentIdsWithFees.add(f.studentId);
    totalFeeSum += f.totalFee;
    totalPaidSum += f.paidAmount;
    totalPendingSum += f.pendingAmount;

    const isOverdue = new Date(f.dueDate) < now && f.pendingAmount > 0;
    if (isOverdue) overdueCount++;
    if (f.paymentStatus === "PAID") paidCount++;
    else if (f.paymentStatus === "PARTIAL") partialCount++;
    else pendingCount++;

    const msgCount = feeMessages.filter(m => m.studentId === f.studentId).length;
    const lastMsg = feeMessages.find(m => m.studentId === f.studentId) || null;
    const callCount = feeCallRequests.filter(c => c.studentId === f.studentId).length;
    const lastCall = feeCallRequests.find(c => c.studentId === f.studentId) || null;

    return {
      feeId: f.id,
      studentId: f.studentId,
      userCode: f.student?.user?.userCode || "N/A",
      studentName: f.studentName || f.student?.user?.name || "Unknown",
      parentName: f.student?.fatherName || f.student?.motherName || "Parent",
      parentPhone: f.student?.phone || null,
      totalFee: f.totalFee,
      paidAmount: f.paidAmount,
      pendingAmount: f.pendingAmount,
      paymentStatus: isOverdue ? "OVERDUE" : f.paymentStatus,
      rawPaymentStatus: f.paymentStatus,
      isOverdue,
      feeType: f.feeType,
      dueDate: f.dueDate,
      payments: f.payments,
      communicationStats: {
        messageCount: msgCount,
        lastMessageAt: lastMsg?.createdAt || null,
        callCount,
        lastCallStatus: lastCall?.requestStatus || null,
        lastCallAt: lastCall?.createdAt || null
      }
    };
  });

  const studentsWithoutFees = students
    .filter(s => !studentIdsWithFees.has(s.id))
    .map(s => ({
      studentId: s.id,
      name: s.user?.name || "Unknown",
      userCode: s.user?.userCode || "N/A",
      parentName: s.fatherName || s.motherName || "Parent"
    }));

  return {
    summary: {
      totalFeeSum,
      totalPaidSum,
      totalPendingSum,
      overdueCount,
      paidCount,
      partialCount,
      pendingCount,
      totalRecords: records.length,
      studentCount: students.length
    },
    fees: records,
    students: students.map(s => ({
      studentId: s.id,
      name: s.user?.name || "Unknown",
      userCode: s.user?.userCode || "N/A",
      parentName: s.fatherName || s.motherName || "Parent",
      phone: s.phone
    })),
    studentsWithoutFees
  };
};

/**
 * Mentor/Principal: Full fee & fee-communication history for a single student.
 */
exports.getMentorStudentFeeDetail = async (studentId, user) => {
  const schoolId = user.schoolId;
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false },
    include: {
      user: { select: { id: true, name: true, userCode: true } },
      class: { select: { id: true, name: true } }
    }
  });
  if (!student) {
    const err = new Error("Student not found in your school");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, student.classId);

  const [fees, feeMessages, feeCallRequests, legacyFeeCalls] = await Promise.all([
    prisma.fee.findMany({
      where: { schoolId, studentId: student.id, isDeleted: false },
      include: {
        payments: {
          where: { isDeleted: false },
          orderBy: { paymentDate: "desc" },
          include: { user: { select: { id: true, name: true, role: true } } }
        }
      },
      orderBy: { createdAt: "desc" }
    }),
    prisma.parentCommunication.findMany({
      where: { schoolId, studentId: student.id, communicationReason: "FEE_REMINDER" },
      include: { sender: { select: { name: true, role: true } } },
      orderBy: { createdAt: "desc" }
    }),
    prisma.aICallRequest.findMany({
      where: {
        schoolId,
        studentId: student.id,
        callReason: { in: ["FEE_PAYMENT_REMINDER", "FEE_UPDATE_FOLLOWUP"] }
      },
      include: {
        attempts: { orderBy: { attemptNumber: "asc" } }
      },
      orderBy: { createdAt: "desc" }
    }),
    prisma.callRecord.findMany({
      where: {
        schoolId,
        studentId: student.id,
        callPurpose: { in: ["FEE_PAYMENT_REMINDER", "FEE_UPDATE_FOLLOWUP"] }
      },
      orderBy: { createdAt: "desc" },
      take: 20
    })
  ]);

  const now = new Date();
  return {
    student: {
      id: student.id,
      name: student.user?.name,
      userCode: student.user?.userCode,
      className: student.class?.name,
      fatherName: student.fatherName,
      motherName: student.motherName,
      phone: student.phone
    },
    fees: fees.map(f => ({
      ...f,
      isOverdue: new Date(f.dueDate) < now && f.pendingAmount > 0
    })),
    communicationHistory: {
      messages: feeMessages,
      aiCallRequests: feeCallRequests,
      legacyCalls: legacyFeeCalls
    }
  };
};

/**
 * Mentor/Principal: Assign or create fee for a student or entire assigned class.
 */
exports.assignMentorFee = async (data, user) => {
  const { targetType = "STUDENT", studentId, classId, totalFee, feeType, dueDate } = data;
  const schoolId = user.schoolId;

  if (user.role === "teacher" && targetType === "SCHOOL") {
    const err = new Error("Forbidden: Class Mentors cannot assign school-wide fees.");
    err.status = 403;
    throw err;
  }

  let resolvedTarget;
  if (targetType === "STUDENT") {
    if (!studentId) throw new Error("studentId is required");
    const student = await prisma.student.findFirst({
      where: { id: Number(studentId), schoolId, isDeleted: false }
    });
    if (!student) {
      const err = new Error("Student not found in your school");
      err.status = 404;
      throw err;
    }
    await assertMentorFeeAccess(user, student.classId);
    resolvedTarget = student.id;
  } else if (targetType === "CLASS") {
    if (!classId) throw new Error("classId is required");
    await assertMentorFeeAccess(user, Number(classId));
    resolvedTarget = Number(classId);
  } else if (targetType === "SCHOOL") {
    if (!["principal", "accountant"].includes(user.role)) {
      const err = new Error("Forbidden");
      err.status = 403;
      throw err;
    }
    resolvedTarget = schoolId;
  } else {
    throw new Error("Invalid targetType (must be STUDENT or CLASS)");
  }

  return exports.assignFee({ type: targetType, target: resolvedTarget, totalFee, feeType, dueDate }, user);
};

/**
 * Mentor/Principal: Record full or partial fee payment for a student in their assigned class.
 */
exports.recordMentorPayment = async (feeId, data, user) => {
  if (user.role === "superadmin") {
    const err = new Error("Forbidden: SuperAdmin cannot directly manage individual student fee records.");
    err.status = 403;
    throw err;
  }
  const schoolId = user.schoolId;
  const fee = await prisma.fee.findFirst({
    where: { id: Number(feeId), schoolId, isDeleted: false }
  });
  if (!fee) {
    const err = new Error("Fee record not found");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, fee.classId);
  const updatedFee = await exports.updatePayment(fee.id, data, user);

  await captureAuditLog({
    modelName: "fee",
    entityId: fee.id,
    actionType: "UPDATE",
    oldData: { paidAmount: fee.paidAmount, pendingAmount: fee.pendingAmount, paymentStatus: fee.paymentStatus },
    newData: { paidAmount: updatedFee.paidAmount, pendingAmount: updatedFee.pendingAmount, paymentStatus: updatedFee.paymentStatus },
    user,
    module: "MENTOR_FEE_PAYMENT"
  }).catch(() => {});

  return updatedFee;
};

/**
 * Mentor/Principal: Update due date for a fee record in assigned class.
 */
exports.updateFeeDueDate = async (feeId, dueDateStr, user) => {
  if (user.role === "superadmin") {
    const err = new Error("Forbidden: SuperAdmin cannot directly manage individual student fee records.");
    err.status = 403;
    throw err;
  }
  const schoolId = user.schoolId;
  const due = new Date(dueDateStr);
  if (isNaN(due.getTime())) {
    throw new Error("Invalid dueDate");
  }

  const fee = await prisma.fee.findFirst({
    where: { id: Number(feeId), schoolId, isDeleted: false }
  });
  if (!fee) {
    const err = new Error("Fee record not found");
    err.status = 404;
    throw err;
  }

  await assertMentorFeeAccess(user, fee.classId);

  return captureAuditLog({
    modelName: "fee",
    entityId: fee.id,
    actionType: "UPDATE",
    oldData: { dueDate: fee.dueDate },
    newData: { dueDate: due },
    user,
    module: "MENTOR_FEE_DUE_DATE"
  });
};

/**
 * Mentor/Principal: Identify overdue fee records in assigned class(es) or whole school.
 */
exports.getMentorOverdueFees = async (classId, user) => {
  const schoolId = user.schoolId;
  let allowedClassIds = null;

  if (user.role === "superadmin") {
    const err = new Error("Forbidden: SuperAdmin cannot directly manage individual student fee records.");
    err.status = 403;
    throw err;
  }

  if (classId) {
    await assertMentorFeeAccess(user, Number(classId));
    allowedClassIds = [Number(classId)];
  } else if (user.role === "teacher") {
    const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
    if (!teacher) {
      const err = new Error("Teacher profile not found");
      err.status = 403;
      throw err;
    }
    const activeYear = await prisma.academicYear.findFirst({
      where: { schoolId, status: "ACTIVE" },
      select: { id: true }
    });
    const assignments = await prisma.classMentor.findMany({
      where: {
        schoolId,
        teacherId: teacher.id,
        isActive: true,
        ...(activeYear && { academicYearId: activeYear.id })
      },
      select: { classId: true }
    });
    allowedClassIds = assignments.map(a => a.classId);
    if (allowedClassIds.length === 0) return [];
  }

  const now = new Date();
  const overdueFees = await prisma.fee.findMany({
    where: {
      schoolId,
      isDeleted: false,
      pendingAmount: { gt: 0 },
      dueDate: { lt: now },
      ...(allowedClassIds && { classId: { in: allowedClassIds } })
    },
    include: {
      class: { select: { id: true, name: true } },
      student: {
        include: {
          user: { select: { id: true, name: true, userCode: true } }
        }
      }
    },
    orderBy: { dueDate: "asc" }
  });

  return overdueFees.map(f => ({
    feeId: f.id,
    studentId: f.studentId,
    studentName: f.studentName || f.student?.user?.name,
    userCode: f.student?.user?.userCode,
    classId: f.classId,
    className: f.class?.name,
    feeType: f.feeType,
    totalFee: f.totalFee,
    paidAmount: f.paidAmount,
    pendingAmount: f.pendingAmount,
    dueDate: f.dueDate,
    daysOverdue: Math.max(1, Math.floor((now - new Date(f.dueDate)) / (1000 * 60 * 60 * 24))),
    parentPhone: f.student?.phone || null
  }));
};

/**
 * Principal: School-wide fee monitoring, mentor class breakdown, reminder history & AI call report.
 */
exports.getPrincipalFeeMonitoringReport = async (user, { classId } = {}) => {
  const schoolId = user.schoolId;
  if (!["principal", "accountant"].includes(user.role)) {
    const err = new Error("Forbidden: Only Principal or Accountant can access school-wide fee monitoring reports.");
    err.status = 403;
    throw err;
  }

  const feeWhere = {
    schoolId,
    isDeleted: false,
    ...(classId && { classId: Number(classId) })
  };

  const [fees, mentors, reminderMessages, feeCallRequests] = await Promise.all([
    prisma.fee.findMany({
      where: feeWhere,
      include: {
        class: { select: { id: true, name: true } },
        payments: {
          where: { isDeleted: false },
          orderBy: { paymentDate: "desc" },
          take: 3,
          include: { user: { select: { name: true, role: true } } }
        }
      }
    }),
    prisma.classMentor.findMany({
      where: { schoolId, isActive: true },
      include: {
        teacher: { include: { user: { select: { name: true } } } },
        class: { select: { id: true, name: true } }
      }
    }),
    prisma.parentCommunication.findMany({
      where: { schoolId, communicationReason: "FEE_REMINDER" },
      include: {
        student: { include: { user: { select: { name: true, userCode: true } }, class: { select: { name: true } } } },
        sender: { select: { name: true, role: true } }
      },
      orderBy: { createdAt: "desc" },
      take: 50
    }),
    prisma.aICallRequest.findMany({
      where: { schoolId, callReason: { in: ["FEE_PAYMENT_REMINDER", "FEE_UPDATE_FOLLOWUP"] } },
      include: {
        student: { include: { user: { select: { name: true, userCode: true } }, class: { select: { name: true } } } },
        attempts: { orderBy: { attemptNumber: "asc" } }
      },
      orderBy: { createdAt: "desc" },
      take: 50
    })
  ]);

  const mentorByClass = new Map(mentors.map(m => [m.classId, m.teacher?.user?.name || "Assigned"]));
  const now = new Date();
  const classMap = {};

  let totalFee = 0, totalPaid = 0, totalPending = 0, overdueCount = 0;

  for (const f of fees) {
    totalFee += f.totalFee;
    totalPaid += f.paidAmount;
    totalPending += f.pendingAmount;
    const isOverdue = new Date(f.dueDate) < now && f.pendingAmount > 0;
    if (isOverdue) overdueCount++;

    const cid = f.classId;
    if (!classMap[cid]) {
      classMap[cid] = {
        classId: cid,
        className: f.class?.name || `Class ${cid}`,
        mentorName: mentorByClass.get(cid) || "Unassigned",
        totalFee: 0,
        totalPaid: 0,
        totalPending: 0,
        overdueCount: 0,
        studentCount: 0
      };
    }
    classMap[cid].totalFee += f.totalFee;
    classMap[cid].totalPaid += f.paidAmount;
    classMap[cid].totalPending += f.pendingAmount;
    if (isOverdue) classMap[cid].overdueCount++;
    classMap[cid].studentCount++;
  }

  return {
    summary: {
      totalFee,
      totalPaid,
      totalPending,
      overdueCount,
      totalRecords: fees.length,
      collectionRate: totalFee > 0 ? Math.round((totalPaid / totalFee) * 100) : 0
    },
    classBreakdown: Object.values(classMap),
    feeReminderHistory: reminderMessages,
    feeCallReports: feeCallRequests
  };
};
