const prisma = require("../../config/prisma");

// ─── Helper: Resolve teacher from user ──────────────────────────────────────
async function resolveTeacher(user) {
  if (user.role !== "teacher") return null;
  const teacher = await prisma.teacher.findUnique({ where: { userId: user.id } });
  if (!teacher || teacher.schoolId !== user.schoolId) {
    const err = new Error("Unauthorized faculty profile");
    err.status = 403;
    throw err;
  }
  return teacher;
}

// ─── Helper: Assert mentor or admin access for a class ───────────────────────
async function assertClassAccess(user, classId) {
  const schoolId = user.schoolId;

  // Principal and SuperAdmin have full school-level access
  if (user.role === "principal" || user.role === "superadmin") {
    const classData = await prisma.classConfig.findFirst({
      where: { id: Number(classId), schoolId, status: "ACTIVE" }
    });
    if (!classData) {
      const err = new Error("Class not found in this school");
      err.status = 404;
      throw err;
    }
    return { classData, teacher: null };
  }

  // Teacher must be active mentor for the class
  const teacher = await resolveTeacher(user);
  const activeMentor = await prisma.classMentor.findFirst({
    where: { schoolId, classId: Number(classId), teacherId: teacher.id, isActive: true }
  });
  if (!activeMentor) {
    const err = new Error("Forbidden: You are not the assigned mentor for this class");
    err.status = 403;
    throw err;
  }

  const classData = await prisma.classConfig.findFirst({
    where: { id: Number(classId), schoolId, status: "ACTIVE" }
  });
  return { classData, teacher };
}

// ─── Helper: Assert mentor access for a specific student ────────────────────
async function assertStudentAccess(user, studentId) {
  const schoolId = user.schoolId;

  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), schoolId, isDeleted: false }
  });
  if (!student) {
    const err = new Error("Student not found in this school");
    err.status = 404;
    throw err;
  }

  if (user.role === "principal" || user.role === "superadmin") {
    return { student };
  }

  // Teacher must be mentor of student's class
  const teacher = await resolveTeacher(user);
  const activeMentor = await prisma.classMentor.findFirst({
    where: { schoolId, classId: student.classId, teacherId: teacher.id, isActive: true }
  });
  if (!activeMentor) {
    const err = new Error("Forbidden: This student is not in your mentored class");
    err.status = 403;
    throw err;
  }

  return { student, teacher };
}

// ─────────────────────────────────────────────────────────────────────────────
// SERVICE FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a behaviour observation.
 * Only the assigned Class Mentor (or Principal) can create observations.
 */
exports.createBehaviour = async (user, data) => {
  const schoolId = user.schoolId;
  const { studentId, classId, observationDate, category, description, severity, actionTaken, followUpRequired, parentNotified } = data;

  // Authorize and validate class access
  const { teacher } = await assertClassAccess(user, classId);

  // Verify student belongs to that class
  const student = await prisma.student.findFirst({
    where: { id: Number(studentId), classId: Number(classId), schoolId, isDeleted: false }
  });
  if (!student) {
    const err = new Error("Student not found in this class");
    err.status = 404;
    throw err;
  }

  // Resolve mentor ID
  let mentorId;
  if (teacher) {
    mentorId = teacher.id;
  } else {
    // For Principal creating on behalf: resolve first active mentor of class
    const cm = await prisma.classMentor.findFirst({
      where: { schoolId, classId: Number(classId), isActive: true },
      orderBy: { createdAt: "desc" }
    });
    // If no mentor assigned, use a placeholder teacher from school or throw
    if (!cm) {
      // Allow principal to still create with mentorId derived from their own teacher profile if they have one
      const principalTeacher = await prisma.teacher.findFirst({ where: { schoolId, isDeleted: false } });
      if (!principalTeacher) {
        const err = new Error("No teacher profile found in school to associate with observation");
        err.status = 400;
        throw err;
      }
      mentorId = principalTeacher.id;
    } else {
      mentorId = cm.teacherId;
    }
  }

  const behaviour = await prisma.studentBehaviour.create({
    data: {
      schoolId,
      studentId: Number(studentId),
      classId: Number(classId),
      mentorId,
      observationDate: observationDate ? new Date(observationDate) : new Date(),
      category,
      description,
      severity: severity || "LOW",
      actionTaken: actionTaken || null,
      followUpRequired: followUpRequired || false,
      parentNotified: parentNotified || false,
    },
    include: {
      student: { include: { user: { select: { name: true, userCode: true } } } },
      mentor:  { include: { user: { select: { name: true } } } },
      class:   { select: { id: true, name: true } },
    }
  });

  return behaviour;
};

/**
 * Get behaviour records for a class.
 */
exports.getClassBehaviour = async (user, classId, filters = {}) => {
  const schoolId = user.schoolId;
  await assertClassAccess(user, classId);

  const { category, severity, studentId, from, to } = filters;

  const where = {
    schoolId,
    classId: Number(classId),
    isDeleted: false,
    ...(category   && { category }),
    ...(severity   && { severity }),
    ...(studentId  && { studentId: Number(studentId) }),
    ...(from || to ? {
      observationDate: {
        ...(from && { gte: new Date(from) }),
        ...(to   && { lte: new Date(to) }),
      }
    } : {}),
  };

  const records = await prisma.studentBehaviour.findMany({
    where,
    orderBy: { observationDate: "desc" },
    include: {
      student: { include: { user: { select: { name: true, userCode: true } } } },
      mentor:  { include: { user: { select: { name: true } } } },
    }
  });

  return records;
};

/**
 * Get behaviour history for a specific student.
 */
exports.getStudentBehaviour = async (user, studentId, filters = {}) => {
  const schoolId = user.schoolId;
  const { student } = await assertStudentAccess(user, studentId);

  const { category, severity, from, to } = filters;

  const where = {
    schoolId,
    studentId: student.id,
    isDeleted: false,
    ...(category && { category }),
    ...(severity && { severity }),
    ...(from || to ? {
      observationDate: {
        ...(from && { gte: new Date(from) }),
        ...(to   && { lte: new Date(to) }),
      }
    } : {}),
  };

  const records = await prisma.studentBehaviour.findMany({
    where,
    orderBy: { observationDate: "desc" },
    include: {
      mentor: { include: { user: { select: { name: true } } } },
      class:  { select: { id: true, name: true } },
    }
  });

  // Behaviour summary counts
  const summary = {
    total: records.length,
    positive: records.filter(r => r.category === "POSITIVE").length,
    discipline: records.filter(r => r.category === "DISCIPLINE").length,
    followUpRequired: records.filter(r => r.followUpRequired).length,
    highSeverity: records.filter(r => r.severity === "HIGH").length,
  };

  return { student: { id: student.id, name: student.user?.name, userCode: student.user?.userCode }, summary, records };
};

/**
 * Update a behaviour observation.
 */
exports.updateBehaviour = async (user, id, data) => {
  const schoolId = user.schoolId;

  const existing = await prisma.studentBehaviour.findFirst({
    where: { id: Number(id), schoolId, isDeleted: false }
  });
  if (!existing) {
    const err = new Error("Behaviour record not found");
    err.status = 404;
    throw err;
  }

  // Only the creating mentor or principal can update
  if (user.role === "teacher") {
    const teacher = await resolveTeacher(user);
    if (existing.mentorId !== teacher.id) {
      const err = new Error("Forbidden: You can only update your own observations");
      err.status = 403;
      throw err;
    }
  }

  const updated = await prisma.studentBehaviour.update({
    where: { id: Number(id) },
    data: {
      ...(data.category        !== undefined && { category: data.category }),
      ...(data.description     !== undefined && { description: data.description }),
      ...(data.severity        !== undefined && { severity: data.severity }),
      ...(data.actionTaken     !== undefined && { actionTaken: data.actionTaken }),
      ...(data.followUpRequired !== undefined && { followUpRequired: data.followUpRequired }),
      ...(data.parentNotified  !== undefined && { parentNotified: data.parentNotified }),
      ...(data.observationDate !== undefined && { observationDate: new Date(data.observationDate) }),
    },
    include: {
      student: { include: { user: { select: { name: true, userCode: true } } } },
      mentor:  { include: { user: { select: { name: true } } } },
      class:   { select: { id: true, name: true } },
    }
  });

  return updated;
};

/**
 * Soft-delete a behaviour observation.
 */
exports.deleteBehaviour = async (user, id) => {
  const schoolId = user.schoolId;

  const existing = await prisma.studentBehaviour.findFirst({
    where: { id: Number(id), schoolId, isDeleted: false }
  });
  if (!existing) {
    const err = new Error("Behaviour record not found");
    err.status = 404;
    throw err;
  }

  // Only the creating mentor or principal can delete
  if (user.role === "teacher") {
    const teacher = await resolveTeacher(user);
    if (existing.mentorId !== teacher.id) {
      const err = new Error("Forbidden: You can only delete your own observations");
      err.status = 403;
      throw err;
    }
  }

const { recordAuditEntry } = require("../../utils/auditLogger");

  await prisma.studentBehaviour.update({
    where: { id: Number(id) },
    data: { isDeleted: true, deletedAt: new Date(), deletedBy: user.id }
  });

  await recordAuditEntry({
    modelName: "studentBehaviour",
    entityId: existing.id,
    actionType: "DELETE",
    oldData: existing,
    user,
    module: "BEHAVIOUR_MODULE",
    schoolId
  }).catch(() => {});

  return { message: "Behaviour record deleted" };
};
