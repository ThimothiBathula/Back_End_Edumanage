const prisma = require("../../config/prisma");

const MENTOR_CATEGORIES = [
  "CLASSROOM_MANAGEMENT", "STUDENT_ATTENDANCE_MANAGEMENT", "PARENT_COMMUNICATION",
  "STUDENT_DISCIPLINE", "ACADEMIC_COORDINATION", "CLASS_ADMINISTRATION", "OVERALL_PERFORMANCE"
];

const TEACHER_CATEGORIES = [
  "SUBJECT_TEACHING_QUALITY", "STUDENT_ENGAGEMENT", "CURRICULUM_COMPLETION",
  "ACADEMIC_RESULTS", "CLASSROOM_MANAGEMENT", "STUDENT_IMPROVEMENT", "PROFESSIONAL_CONDUCT"
];

/**
 * Create staff feedback (Principal → Mentor or Subject Teacher).
 */
exports.createStaffFeedback = async (user, data) => {
  const schoolId = user.schoolId;
  const { toTeacherId, feedbackType, category, description, rating, classId, subjectId, academicYearId } = data;

  // Verify teacher belongs to this school
  const teacher = await prisma.teacher.findFirst({
    where: { id: Number(toTeacherId), schoolId, isDeleted: false },
    include: { user: { select: { name: true, email: true } } }
  });
  if (!teacher) {
    const err = new Error("Teacher not found in this school");
    err.status = 404;
    throw err;
  }

  // For PRINCIPAL_TO_MENTOR: verify teacher is actually a mentor
  if (feedbackType === "PRINCIPAL_TO_MENTOR" && classId) {
    const mentorAssignment = await prisma.classMentor.findFirst({
      where: { schoolId, teacherId: teacher.id, classId: Number(classId), isActive: true }
    });
    if (!mentorAssignment) {
      const err = new Error("Teacher is not an active class mentor for this class");
      err.status = 400;
      throw err;
    }
  }

  // For PRINCIPAL_TO_SUBJECT_TEACHER: verify teacher teaches this subject
  if (feedbackType === "PRINCIPAL_TO_SUBJECT_TEACHER" && subjectId) {
    const subjectAssignment = await prisma.teacherSubject.findFirst({
      where: { teacherId: teacher.id, subjectId: Number(subjectId) }
    });
    if (!subjectAssignment) {
      const err = new Error("Teacher is not assigned to this subject");
      err.status = 400;
      throw err;
    }
  }

  // Resolve active academic year if not provided
  let resolvedAcademicYearId = academicYearId ? Number(academicYearId) : null;
  if (!resolvedAcademicYearId) {
    const activeYear = await prisma.academicYear.findFirst({
      where: { schoolId, status: "ACTIVE" },
      select: { id: true }
    });
    resolvedAcademicYearId = activeYear?.id || null;
  }

  const feedback = await prisma.staffFeedback.create({
    data: {
      schoolId,
      fromUserId: user.id,
      toTeacherId: teacher.id,
      feedbackType,
      category,
      description,
      rating: rating ? Number(rating) : null,
      classId: classId ? Number(classId) : null,
      subjectId: subjectId ? Number(subjectId) : null,
      academicYearId: resolvedAcademicYearId,
      status: "SUBMITTED",
    },
    include: {
      teacher: { include: { user: { select: { name: true } } } },
      class:   { select: { id: true, name: true } },
      subject: { select: { id: true, name: true } },
    }
  });

  return feedback;
};

/**
 * Get all staff feedback given by this principal.
 */
exports.getPrincipalFeedback = async (user, filters = {}) => {
  const schoolId = user.schoolId;
  const { feedbackType, toTeacherId, academicYearId } = filters;

  const feedbacks = await prisma.staffFeedback.findMany({
    where: {
      schoolId,
      fromUserId: user.id,
      isDeleted: false,
      ...(feedbackType   && { feedbackType }),
      ...(toTeacherId    && { toTeacherId: Number(toTeacherId) }),
      ...(academicYearId && { academicYearId: Number(academicYearId) }),
    },
    orderBy: { createdAt: "desc" },
    include: {
      teacher: { include: { user: { select: { name: true, userCode: true } } } },
      class:   { select: { id: true, name: true } },
      subject: { select: { id: true, name: true } },
    }
  });

  return feedbacks;
};

/**
 * Get feedback for a specific mentor (Principal view).
 */
exports.getMentorFeedback = async (user, mentorId, filters = {}) => {
  const schoolId = user.schoolId;
  const { academicYearId } = filters;

  const teacher = await prisma.teacher.findFirst({
    where: { id: Number(mentorId), schoolId, isDeleted: false }
  });
  if (!teacher) {
    const err = new Error("Teacher not found in this school");
    err.status = 404;
    throw err;
  }

  return prisma.staffFeedback.findMany({
    where: {
      schoolId,
      toTeacherId: teacher.id,
      feedbackType: "PRINCIPAL_TO_MENTOR",
      isDeleted: false,
      ...(academicYearId && { academicYearId: Number(academicYearId) }),
    },
    orderBy: { createdAt: "desc" },
    include: {
      class:   { select: { id: true, name: true } },
    }
  });
};

/**
 * Get feedback for a specific subject teacher (Principal view).
 */
exports.getTeacherFeedback = async (user, teacherId, filters = {}) => {
  const schoolId = user.schoolId;
  const { academicYearId } = filters;

  const teacher = await prisma.teacher.findFirst({
    where: { id: Number(teacherId), schoolId, isDeleted: false }
  });
  if (!teacher) {
    const err = new Error("Teacher not found in this school");
    err.status = 404;
    throw err;
  }

  return prisma.staffFeedback.findMany({
    where: {
      schoolId,
      toTeacherId: teacher.id,
      feedbackType: "PRINCIPAL_TO_SUBJECT_TEACHER",
      isDeleted: false,
      ...(academicYearId && { academicYearId: Number(academicYearId) }),
    },
    orderBy: { createdAt: "desc" },
    include: {
      class:   { select: { id: true, name: true } },
      subject: { select: { id: true, name: true } },
    }
  });
};

/**
 * Get feedback received by a teacher (self-view).
 */
exports.getMyReceivedFeedback = async (user) => {
  const teacher = await prisma.teacher.findUnique({
    where: { userId: user.id }
  });
  if (!teacher) {
    const err = new Error("Teacher profile not found");
    err.status = 404;
    throw err;
  }

  return prisma.staffFeedback.findMany({
    where: {
      toTeacherId: teacher.id,
      schoolId: user.schoolId,
      isDeleted: false,
    },
    orderBy: { createdAt: "desc" },
    include: {
      class:   { select: { id: true, name: true } },
      subject: { select: { id: true, name: true } },
    }
  });
};

/**
 * Update a staff feedback entry.
 */
exports.updateStaffFeedback = async (user, id, data) => {
  const schoolId = user.schoolId;
  const existing = await prisma.staffFeedback.findFirst({
    where: { id: Number(id), schoolId, fromUserId: user.id, isDeleted: false }
  });
  if (!existing) {
    const err = new Error("Feedback not found or not authorized");
    err.status = 404;
    throw err;
  }

  return prisma.staffFeedback.update({
    where: { id: Number(id) },
    data: {
      ...(data.category    !== undefined && { category: data.category }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.rating      !== undefined && { rating: data.rating ? Number(data.rating) : null }),
      ...(data.status      !== undefined && { status: data.status }),
    },
    include: {
      teacher: { include: { user: { select: { name: true } } } },
    }
  });
};

/**
 * Get metadata: available categories by feedback type.
 */
exports.getCategories = () => ({
  PRINCIPAL_TO_MENTOR: MENTOR_CATEGORIES,
  PRINCIPAL_TO_SUBJECT_TEACHER: TEACHER_CATEGORIES,
});
