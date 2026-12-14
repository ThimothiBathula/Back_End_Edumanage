const prisma = require("../../config/prisma");
const {
  formatIsoDate,
  formatInrCurrency,
  buildWorkbookBuffer,
  sanitizeExcelRow
} = require("../../utils/excelHelper");

const STUDENT_COLUMNS = [
  "Admission Code",
  "Student Name",
  "Class",
  "Academic Year",
  "Father Name",
  "Mother Name",
  "Parent Phone",
  "Email",
  "Date of Birth",
  "Gender",
  "Status"
];

const TEACHER_COLUMNS = [
  "Teacher Code",
  "Name",
  "Subjects",
  "Qualification",
  "Experience (Yrs)",
  "Phone",
  "Email",
  "Status"
];

const FEE_COLUMNS = [
  "Admission Code",
  "Student Name",
  "Class",
  "Academic Year",
  "Fee Type",
  "Total Fee (INR)",
  "Paid Amount (INR)",
  "Pending Amount (INR)",
  "Payment Status",
  "Due Date"
];

const MARKS_COLUMNS = [
  "Admission Code",
  "Student Name",
  "Class",
  "Academic Year",
  "Subject",
  "Exam Type",
  "Marks Obtained",
  "Max Marks",
  "Pass Marks",
  "Percentage",
  "Result",
  "Recorded Date"
];

function createHttpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function parseOptionalPositiveInt(val, fieldName) {
  if (val === undefined || val === null || val === "" || val === "All" || val === "ALL") {
    return null;
  }
  const num = Number(val);
  if (!Number.isInteger(num) || num <= 0) {
    throw createHttpError(`Invalid ${fieldName} filter value`, 400);
  }
  return num;
}

async function resolveExportScope(schoolId, query = {}, options = {}) {
  const classId = parseOptionalPositiveInt(query.classId, "classId");
  const subjectId = parseOptionalPositiveInt(query.subjectId, "subjectId");
  const academicYearId = parseOptionalPositiveInt(query.academicYearId, "academicYearId");

  const validStatuses = options.validStatuses || null;
  const rawStatus = query.status && query.status !== "All" && query.status !== "ALL"
    ? String(query.status).trim().toUpperCase()
    : null;

  if (validStatuses && rawStatus && !validStatuses.includes(rawStatus)) {
    throw createHttpError(`Invalid status filter '${query.status}'. Allowed: ${validStatuses.join(", ")}`, 400);
  }

  let section = null;
  if (query.section !== undefined && query.section !== null && String(query.section).trim() !== "") {
    section = String(query.section).trim();
    if (section.length > 30) {
      throw createHttpError("Invalid section filter length", 400);
    }
  }

  let targetYear = null;
  if (academicYearId) {
    targetYear = await prisma.academicYear.findFirst({
      where: { id: academicYearId, schoolId },
      select: { id: true, name: true, status: true }
    });
    if (!targetYear) {
      throw createHttpError("Invalid academicYearId: academic year not found in this school", 400);
    }
  } else {
    targetYear = await prisma.academicYear.findFirst({
      where: { schoolId, status: "ACTIVE" },
      select: { id: true, name: true, status: true }
    });
  }

  const classNameFilter = query.className || query.class || null;

  return {
    classId,
    subjectId,
    academicYearId: targetYear?.id || academicYearId || null,
    academicYearName: targetYear?.name || "Current",
    status: rawStatus,
    section,
    classNameFilter: classNameFilter && classNameFilter !== "All" ? String(classNameFilter).trim() : null,
    examType: query.examType ? String(query.examType).trim() : null,
    feeType: query.feeType && query.feeType !== "All" ? String(query.feeType).trim() : null
  };
}

function matchesSectionOrClassName(clsName, section, classNameFilter) {
  const name = String(clsName || "");
  if (classNameFilter && name.toLowerCase() !== classNameFilter.toLowerCase()) {
    return false;
  }
  if (section) {
    const secLower = section.toLowerCase();
    const nameLower = name.toLowerCase();
    if (
      !nameLower.endsWith(`-${secLower}`) &&
      !nameLower.endsWith(` ${secLower}`) &&
      !nameLower.endsWith(secLower)
    ) {
      return false;
    }
  }
  return true;
}

async function getMentorAssignedClassIds(user, academicYearId = null) {
  const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
  if (!teacher || teacher.schoolId !== user.schoolId) {
    throw createHttpError("Unauthorized faculty profile", 403);
  }

  let targetYearId = academicYearId;
  if (!targetYearId) {
    const activeYear = await prisma.academicYear.findFirst({
      where: { schoolId: user.schoolId, status: "ACTIVE" },
      select: { id: true }
    });
    targetYearId = activeYear?.id || null;
  }

  const assignments = await prisma.classMentor.findMany({
    where: {
      schoolId: user.schoolId,
      teacherId: teacher.id,
      isActive: true,
      ...(targetYearId && { academicYearId: targetYearId })
    },
    select: { classId: true }
  });

  return assignments.map((a) => a.classId);
}

async function exportStudentsWorkbook({ schoolId, allowedClassIds = null, query = {} }) {
  const scope = await resolveExportScope(schoolId, query, {
    validStatuses: ["ACTIVE", "INACTIVE", "GRADUATED", "TRANSFERRED"]
  });

  if (allowedClassIds !== null && scope.classId && !allowedClassIds.includes(scope.classId)) {
    throw createHttpError("Forbidden: You can only export students for your assigned classes", 403);
  }

  let classIdsFilter = allowedClassIds;
  if (scope.classId) {
    classIdsFilter = [scope.classId];
  } else if (Array.isArray(classIdsFilter) && classIdsFilter.length === 0) {
    return {
      buffer: buildWorkbookBuffer("Students Report", [], STUDENT_COLUMNS),
      rows: [],
      columns: STUDENT_COLUMNS
    };
  }

  const students = await prisma.student.findMany({
    where: {
      schoolId,
      isDeleted: false,
      ...(scope.status ? { status: scope.status } : {}),
      ...(classIdsFilter ? { classId: { in: classIdsFilter } } : {}),
      ...(scope.academicYearId ? { class: { academicYearId: scope.academicYearId } } : {})
    },
    include: {
      user: { select: { name: true, email: true, userCode: true } },
      class: { select: { name: true, academicYear: { select: { name: true } } } }
    },
    orderBy: { id: "asc" }
  });

  const filtered = (students || []).filter((s) =>
    matchesSectionOrClassName(s.class?.name, scope.section, scope.classNameFilter)
  );

  const rows = filtered.map((s) =>
    sanitizeExcelRow({
      "Admission Code": s.user?.userCode || s.userCode || "",
      "Student Name": s.user?.name || s.name || "",
      "Class": s.class?.name || "N/A",
      "Academic Year": s.class?.academicYear?.name || scope.academicYearName,
      "Father Name": s.fatherName || "",
      "Mother Name": s.motherName || "",
      "Parent Phone": s.phone || "",
      "Email": s.user?.email || "",
      "Date of Birth": formatIsoDate(s.dob),
      "Gender": s.gender || "",
      "Status": s.status || "ACTIVE"
    })
  );

  return {
    buffer: buildWorkbookBuffer("Students Report", rows, STUDENT_COLUMNS),
    rows,
    columns: STUDENT_COLUMNS
  };
}

async function exportTeachersWorkbook({ schoolId, query = {} }) {
  const scope = await resolveExportScope(schoolId, query);
  const teacherId = parseOptionalPositiveInt(query.teacherId, "teacherId");

  const teachers = await prisma.teacher.findMany({
    where: {
      schoolId,
      isDeleted: false,
      ...(teacherId ? { id: teacherId } : {})
    },
    include: {
      user: { select: { name: true, email: true, userCode: true } }
    },
    orderBy: { id: "asc" }
  });

  const rows = (teachers || []).map((t) =>
    sanitizeExcelRow({
      "Teacher Code": t.user?.userCode || t.userId || "",
      "Name": t.user?.name || "",
      "Subjects": t.subjects || "",
      "Qualification": t.qualification || "",
      "Experience (Yrs)": t.experience || 0,
      "Phone": t.phone || "",
      "Email": t.user?.email || "",
      "Status": t.status || "ACTIVE"
    })
  );

  return {
    buffer: buildWorkbookBuffer("Teachers Report", rows, TEACHER_COLUMNS),
    rows,
    columns: TEACHER_COLUMNS
  };
}

async function exportFeesWorkbook({ schoolId, allowedClassIds = null, query = {} }) {
  const scope = await resolveExportScope(schoolId, query, {
    validStatuses: ["PENDING", "PARTIAL", "PAID"]
  });

  if (allowedClassIds !== null && scope.classId && !allowedClassIds.includes(scope.classId)) {
    throw createHttpError("Forbidden: You can only export fee records for your assigned classes", 403);
  }

  let classIdsFilter = allowedClassIds;
  if (scope.classId) {
    classIdsFilter = [scope.classId];
  } else if (Array.isArray(classIdsFilter) && classIdsFilter.length === 0) {
    return {
      buffer: buildWorkbookBuffer("Fees Report", [], FEE_COLUMNS),
      rows: [],
      columns: FEE_COLUMNS
    };
  }

  const where = {
    schoolId,
    isDeleted: false,
    ...(classIdsFilter ? { classId: { in: classIdsFilter } } : {}),
    ...(scope.status ? { paymentStatus: scope.status } : {}),
    ...(scope.feeType ? { feeType: scope.feeType } : {}),
    ...(scope.academicYearId ? { class: { academicYearId: scope.academicYearId } } : {})
  };

  if (query.minAmount !== undefined && query.minAmount !== "") {
    const min = Number(query.minAmount);
    if (Number.isNaN(min) || min < 0) throw createHttpError("Invalid minAmount filter", 400);
    where.totalFee = { ...where.totalFee, gte: min };
  }
  if (query.maxAmount !== undefined && query.maxAmount !== "") {
    const max = Number(query.maxAmount);
    if (Number.isNaN(max) || max < 0) throw createHttpError("Invalid maxAmount filter", 400);
    where.totalFee = { ...where.totalFee, lte: max };
  }

  const fees = await prisma.fee.findMany({
    where,
    include: {
      class: { select: { name: true, academicYear: { select: { name: true } } } },
      student: { select: { user: { select: { userCode: true, name: true } } } }
    },
    orderBy: { createdAt: "desc" }
  });

  const filtered = (fees || []).filter((f) =>
    matchesSectionOrClassName(f.class?.name, scope.section, scope.classNameFilter)
  );

  const rows = filtered.map((f) =>
    sanitizeExcelRow({
      "Admission Code": f.student?.user?.userCode || "",
      "Student Name": f.student?.user?.name || f.studentName || "",
      "Class": f.class?.name || "N/A",
      "Academic Year": f.class?.academicYear?.name || scope.academicYearName,
      "Fee Type": f.feeType || "Tuition",
      "Total Fee (INR)": formatInrCurrency(f.totalFee),
      "Paid Amount (INR)": formatInrCurrency(f.paidAmount),
      "Pending Amount (INR)": formatInrCurrency(f.pendingAmount),
      "Payment Status": f.paymentStatus || "PENDING",
      "Due Date": formatIsoDate(f.dueDate)
    })
  );

  return {
    buffer: buildWorkbookBuffer("Fees Report", rows, FEE_COLUMNS),
    rows,
    columns: FEE_COLUMNS
  };
}

async function exportMarksWorkbook({ schoolId, allowedClassIds = null, query = {} }) {
  const scope = await resolveExportScope(schoolId, query);

  if (allowedClassIds !== null && scope.classId && !allowedClassIds.includes(scope.classId)) {
    throw createHttpError("Forbidden: You can only export marks for your assigned classes", 403);
  }

  let classIdsFilter = allowedClassIds;
  if (scope.classId) {
    classIdsFilter = [scope.classId];
  } else if (Array.isArray(classIdsFilter) && classIdsFilter.length === 0) {
    return {
      buffer: buildWorkbookBuffer("Marks Report", [], MARKS_COLUMNS),
      rows: [],
      columns: MARKS_COLUMNS
    };
  }

  const marks = await prisma.marks.findMany({
    where: {
      schoolId,
      isDeleted: false,
      ...(scope.academicYearId ? { academicYearId: scope.academicYearId } : {}),
      ...(scope.examType ? { examType: scope.examType } : {}),
      ...(scope.subjectId ? { subjectId: scope.subjectId } : {}),
      ...(classIdsFilter ? { student: { classId: { in: classIdsFilter } } } : {})
    },
    include: {
      subject: { select: { name: true } },
      academicYear: { select: { name: true } },
      student: {
        select: {
          classId: true,
          user: { select: { name: true, userCode: true } },
          class: { select: { name: true } }
        }
      }
    },
    orderBy: [{ examType: "asc" }, { id: "asc" }]
  });

  const filtered = (marks || []).filter((m) =>
    matchesSectionOrClassName(m.student?.class?.name, scope.section, scope.classNameFilter)
  );

  const rows = filtered.map((m) => {
    const pct = m.maxMarks > 0 ? `${((m.marks / m.maxMarks) * 100).toFixed(1)}%` : "N/A";
    const result = m.marks >= (m.passMarks ?? 40) ? "PASS" : "FAIL";
    return sanitizeExcelRow({
      "Admission Code": m.student?.user?.userCode || "",
      "Student Name": m.student?.user?.name || "",
      "Class": m.student?.class?.name || "N/A",
      "Academic Year": m.academicYear?.name || scope.academicYearName,
      "Subject": m.subject?.name || "Subject",
      "Exam Type": m.examType || "",
      "Marks Obtained": m.marks,
      "Max Marks": m.maxMarks,
      "Pass Marks": m.passMarks ?? 40,
      "Percentage": pct,
      "Result": result,
      "Recorded Date": formatIsoDate(m.date || m.createdAt)
    });
  });

  return {
    buffer: buildWorkbookBuffer("Marks Report", rows, MARKS_COLUMNS),
    rows,
    columns: MARKS_COLUMNS
  };
}

module.exports = {
  STUDENT_COLUMNS,
  TEACHER_COLUMNS,
  FEE_COLUMNS,
  MARKS_COLUMNS,
  resolveExportScope,
  getMentorAssignedClassIds,
  exportStudentsWorkbook,
  exportTeachersWorkbook,
  exportFeesWorkbook,
  exportMarksWorkbook
};
