const prisma = require("../../config/prisma");

function resolveSchoolId(user, querySchoolId) {
  if (user.role === "superadmin") {
    const sid = Number(querySchoolId);
    if (!Number.isInteger(sid) || sid <= 0) {
      const err = new Error("schoolId query parameter is required for superadmin");
      err.status = 400;
      throw err;
    }
    return sid;
  }
  return user.schoolId;
}

async function assertReportStudentAccess(studentId, user, schoolId) {
  const student = await prisma.student.findFirst({
    where: { id: studentId, schoolId, isDeleted: false },
    select: { id: true, classId: true, schoolId: true }
  });
  if (!student) {
    const err = new Error("Student not found");
    err.status = 404;
    throw err;
  }

  if (user.role === "teacher") {
    const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
    if (!teacher || teacher.schoolId !== schoolId) {
      const err = new Error("Forbidden");
      err.status = 403;
      throw err;
    }
    const isMentor = await prisma.classMentor.findFirst({
      where: { schoolId, classId: student.classId, teacherId: teacher.id, isActive: true }
    });
    if (!isMentor) {
      const err = new Error("Forbidden: You can only view reports for students in your mentored class");
      err.status = 403;
      throw err;
    }
  }

  return student;
}

// 🎯 Attendance %
exports.getAttendanceReport = async (studentId, user, querySchoolId = null) => {
  const schoolId = resolveSchoolId(user, querySchoolId);
  await assertReportStudentAccess(studentId, user, schoolId);

  const total = await prisma.attendance.count({
    where: {
      studentId,
      schoolId,
      isDeleted: false
    }
  });

  const present = await prisma.attendance.count({
    where: {
      studentId,
      schoolId,
      isDeleted: false,
      status: "PRESENT"
    }
  });

  return {
    studentId,
    totalDays: total,
    presentDays: present,
    percentage: total ? ((present / total) * 100).toFixed(2) : 0
  };
};

// 🎯 Top Students (strictly scoped by schoolId + isDeleted: false)
exports.getTopStudents = async (user, querySchoolId = null) => {
  const schoolId = resolveSchoolId(user, querySchoolId);

  return prisma.marks.groupBy({
    by: ["studentId"],
    where: {
      schoolId,
      isDeleted: false
    },
    _avg: { marks: true },
    orderBy: {
      _avg: { marks: "desc" }
    },
    take: 5
  });
};

// 🎯 Student Report (Marks Summary)
exports.getStudentMarksReport = async (studentId, user, querySchoolId = null) => {
  const schoolId = resolveSchoolId(user, querySchoolId);
  await assertReportStudentAccess(studentId, user, schoolId);

  return prisma.marks.findMany({
    where: {
      studentId,
      schoolId,
      isDeleted: false
    },
    select: {
      subject: true,
      examType: true,
      marks: true
    }
  });
};