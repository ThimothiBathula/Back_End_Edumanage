const jwt = require("jsonwebtoken");

const MODEL_NAMES = [
  "school",
  "user",
  "student",
  "teacher",
  "principal",
  "attendanceSession",
  "attendance",
  "marks",
  "schedule",
  "scheduleBreak",
  "syllabusPlan",
  "syllabusWeek",
  "syllabusTopic",
  "teacherSyllabusUpdate",
  "syllabusRemark",
  "notification",
  "classConfig",
  "subject",
  "teacherSubject",
  "teacherFeedback",
  "feedbackCampaign",
  "correctionRequest",
  "counter",
  "holiday",
  "otp",
  "examConfig",
  "auditLog",
  "fee",
  "paymentHistory",
  "academicYear",
  "dailyAbsenteeCallQueue",
  "feeCorrectionRequest",
  "studentPromotion",
  "classMentor",
  "schoolFeature",
  "callRecord",
  "feeUpdateRequest",
  "accountantAssignment",
  "studentBehaviour",
  "staffFeedback",
  "mentorStudentFeedback",
  "parentCommunication",
  "aICallRequest",
  "aICallAttempt"
];

function createModelMock() {
  return {
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 1, createdAt: new Date(), updatedAt: new Date(), ...data })),
    createMany: jest.fn().mockImplementation(({ data }) => Promise.resolve({ count: Array.isArray(data) ? data.length : 0 })),
    update: jest.fn().mockImplementation(({ where, data }) => Promise.resolve({ id: where?.id || 1, ...data })),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    upsert: jest.fn().mockImplementation(({ create, update }) => Promise.resolve({ id: 1, ...create, ...update })),
    delete: jest.fn().mockImplementation(({ where }) => Promise.resolve({ id: where?.id || 1 })),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    count: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue({ _sum: {}, _avg: {}, _count: 0 }),
    groupBy: jest.fn().mockResolvedValue([])
  };
}

function createPrismaMock() {
  const mock = {};
  for (const name of MODEL_NAMES) {
    mock[name] = createModelMock();
  }
  mock.$transaction = jest.fn(async (arg) => {
    if (typeof arg === "function") {
      return arg(mock);
    }
    if (Array.isArray(arg)) {
      return Promise.all(arg);
    }
    return [];
  });
  mock.$queryRaw = jest.fn().mockResolvedValue([]);
  return mock;
}

function resetPrismaMock(mock) {
  for (const name of MODEL_NAMES) {
    const fresh = createModelMock();
    Object.keys(fresh).forEach((method) => {
      mock[name][method].mockReset();
      // Restore sensible defaults
      if (method === "findMany" || method === "groupBy") mock[name][method].mockResolvedValue([]);
      else if (method === "count") mock[name][method].mockResolvedValue(0);
      else if (method === "aggregate") mock[name][method].mockResolvedValue({ _sum: {}, _avg: {}, _count: 0 });
      else if (method === "updateMany") mock[name][method].mockResolvedValue({ count: 1 });
      else if (method === "deleteMany") mock[name][method].mockResolvedValue({ count: 0 });
      else if (method === "create") mock[name][method].mockImplementation(({ data }) => Promise.resolve({ id: 1, createdAt: new Date(), updatedAt: new Date(), ...data }));
      else if (method === "createMany") mock[name][method].mockImplementation(({ data }) => Promise.resolve({ count: Array.isArray(data) ? data.length : 0 }));
      else if (method === "update") mock[name][method].mockImplementation(({ where, data }) => Promise.resolve({ id: where?.id || 1, ...data }));
      else if (method === "upsert") mock[name][method].mockImplementation(({ create, update }) => Promise.resolve({ id: 1, ...create, ...update }));
      else if (method === "delete") mock[name][method].mockImplementation(({ where }) => Promise.resolve({ id: where?.id || 1 }));
      else mock[name][method].mockResolvedValue(null);
    });
  }
  mock.$transaction.mockReset();
  mock.$transaction.mockImplementation(async (arg) => {
    if (typeof arg === "function") return arg(mock);
    if (Array.isArray(arg)) return Promise.all(arg);
    return [];
  });
}

function signTestJwt(payload, options = {}) {
  return jwt.sign(
    {
      id: 1,
      role: "principal",
      schoolId: 1,
      ...payload
    },
    process.env.JWT_SECRET,
    {
      expiresIn: options.expiresIn || "1h",
      issuer: "school-management-system",
      ...options
    }
  );
}

function authCookie(payload, options) {
  return `accessToken=${signTestJwt(payload, options)}`;
}

module.exports = {
  createPrismaMock,
  resetPrismaMock,
  signTestJwt,
  authCookie
};
