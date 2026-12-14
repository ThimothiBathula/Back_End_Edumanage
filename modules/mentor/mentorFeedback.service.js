const prisma = require("../../config/prisma");

async function assertMentorClassAccess(user, classId, studentId = null) {
  const schoolId = user.schoolId;
  
  if (user.role === "principal" || user.role === "superadmin") {
    const classData = await prisma.classConfig.findFirst({ where: { id: Number(classId), schoolId } });
    if (!classData) { const e = new Error("Class not found"); e.status = 404; throw e; }
    return { classData, teacher: null };
  }

  const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
  if (!teacher || teacher.schoolId !== schoolId) { const e = new Error("Unauthorized"); e.status = 403; throw e; }

  const activeMentor = await prisma.classMentor.findFirst({
    where: { schoolId, classId: Number(classId), teacherId: teacher.id, isActive: true }
  });
  if (!activeMentor) { const e = new Error("Not the assigned mentor for this class"); e.status = 403; throw e; }

  if (studentId) {
    const student = await prisma.student.findFirst({ where: { id: Number(studentId), classId: Number(classId), schoolId, isDeleted: false } });
    if (!student) { const e = new Error("Student not found in this class"); e.status = 404; throw e; }
  }

  return { teacher, activeMentor };
}

exports.createStudentFeedback = async (user, data) => {
  const schoolId = user.schoolId;
  const { studentId, classId, feedbackType, description, strengths, improvements, academicYearId } = data;

  const { teacher } = await assertMentorClassAccess(user, classId, studentId);

  const student = await prisma.student.findFirst({ where: { id: Number(studentId), schoolId, isDeleted: false } });

  let mentorId = teacher?.id;
  if (!mentorId) {
    const cm = await prisma.classMentor.findFirst({ where: { schoolId, classId: Number(classId), isActive: true } });
    mentorId = cm?.teacherId;
    if (!mentorId) { const e = new Error("No mentor assigned to this class"); e.status = 400; throw e; }
  }

  let resolvedYearId = academicYearId ? Number(academicYearId) : null;
  if (!resolvedYearId) {
    const y = await prisma.academicYear.findFirst({ where: { schoolId, status: "ACTIVE" }, select: { id: true } });
    resolvedYearId = y?.id || null;
  }

  return prisma.mentorStudentFeedback.create({
    data: {
      schoolId,
      mentorId,
      studentId: Number(studentId),
      classId: Number(classId),
      feedbackType: feedbackType || "GENERAL",
      description,
      strengths: strengths || null,
      improvements: improvements || null,
      academicYearId: resolvedYearId,
    },
    include: {
      student: { include: { user: { select: { name: true, userCode: true } } } },
      mentor:  { include: { user: { select: { name: true } } } },
    }
  });
};

exports.getStudentFeedback = async (user, studentId) => {
  const schoolId = user.schoolId;
  const student = await prisma.student.findFirst({ where: { id: Number(studentId), schoolId, isDeleted: false } });
  if (!student) { const e = new Error("Student not found"); e.status = 404; throw e; }

  if (user.role === "teacher") {
    const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
    const cm = await prisma.classMentor.findFirst({ where: { schoolId, classId: student.classId, teacherId: teacher.id, isActive: true } });
    if (!cm) { const e = new Error("Forbidden: Not your mentored class"); e.status = 403; throw e; }
  }

  return prisma.mentorStudentFeedback.findMany({
    where: { studentId: Number(studentId), schoolId, isDeleted: false },
    orderBy: { createdAt: "desc" },
    include: { mentor: { include: { user: { select: { name: true } } } } }
  });
};

exports.getClassStudentFeedback = async (user, classId) => {
  const schoolId = user.schoolId;
  await assertMentorClassAccess(user, classId);

  return prisma.mentorStudentFeedback.findMany({
    where: { classId: Number(classId), schoolId, isDeleted: false },
    orderBy: { createdAt: "desc" },
    include: {
      student: { include: { user: { select: { name: true, userCode: true } } } },
      mentor:  { include: { user: { select: { name: true } } } },
    }
  });
};
