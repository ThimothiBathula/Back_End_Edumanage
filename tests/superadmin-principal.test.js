const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);
jest.mock("../utils/sendEmail", () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));

const app = require("../app");
const featureService = require("../modules/feature/feature.service");

describe("SuperAdmin & Principal Management (/api/superadmin, /api/principal, /api/class)", () => {
  const superadminToken = authCookie({ id: 1, role: "superadmin", schoolId: null });
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      status: "ACTIVE",
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      enableClassConfig: true,
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.schoolFeature.findMany.mockResolvedValue([]);
  });

  test("POST /api/superadmin/school — rejects missing fields (400), duplicate school (409), and creates school + principal when valid", async () => {
    const badRes = await request(app)
      .post("/api/superadmin/school")
      .set("Cookie", superadminToken)
      .send({ name: "Only Name" });
    expect(badRes.status).toBe(400);

    // Duplicate school code returns 409
    mockPrisma.school.findUnique.mockResolvedValueOnce({ id: 9, code: "GVHS" });
    const dupRes = await request(app)
      .post("/api/superadmin/school")
      .set("Cookie", superadminToken)
      .send({
        name: "Green Valley",
        code: "GVHS",
        location: "Pune",
        principalName: "Principal GV",
        email: "p@gv.edu",
        password: "Password1!",
        phone: "9876543210"
      });
    expect(dupRes.status).toBe(409);

    // Valid creation
    mockPrisma.school.findUnique
      .mockResolvedValueOnce(null) // unique code check
      .mockResolvedValueOnce({ id: 2, code: "GVHS" }); // generateUserCode lookup
    mockPrisma.user.findUnique.mockResolvedValue(null);
    mockPrisma.school.create.mockResolvedValue({ id: 2, name: "Green Valley", code: "GVHS", location: "Pune" });
    mockPrisma.counter.upsert.mockResolvedValue({ value: 1 });
    mockPrisma.user.create.mockResolvedValue({ id: 11, email: "p@gv.edu", role: "principal", schoolId: 2 });
    mockPrisma.principal.create.mockResolvedValue({ id: 1, userId: 11, schoolId: 2 });

    const okRes = await request(app)
      .post("/api/superadmin/school")
      .set("Cookie", superadminToken)
      .send({
        name: "Green Valley",
        code: "GVHS",
        location: "Pune",
        principalName: "Principal GV",
        email: "p@gv.edu",
        password: "Password1!",
        phone: "9876543210"
      });
    expect([200, 201]).toContain(okRes.status);
  });

  test("PATCH /api/superadmin/school/:id/features — updates school feature toggles", async () => {
    mockPrisma.school.findUnique.mockResolvedValue({ id: 1, isDeleted: false });
    mockPrisma.schoolFeature.upsert.mockResolvedValue({ schoolId: 1, featureKey: "CLASS_MENTOR", enabled: true });

    const res = await request(app)
      .patch("/api/superadmin/school/1/features")
      .set("Cookie", superadminToken)
      .send({ features: { CLASS_MENTOR: true } });

    expect(res.status).toBe(200);
  });

  test("POST /api/principal/student — validates missing fields and prevents duplicate email", async () => {
    const invalidRes = await request(app)
      .post("/api/principal/student")
      .set("Cookie", principalToken)
      .send({ name: "Missing Fields" });
    expect(invalidRes.status).toBe(400);

    mockPrisma.user.findUnique.mockResolvedValue({ id: 99, email: "dup@school.com" });
    const dupRes = await request(app)
      .post("/api/principal/student")
      .set("Cookie", principalToken)
      .send({
        name: "Student Dup",
        email: "dup@school.com",
        password: "Password1!",
        classId: 1,
        dob: "2012-05-10",
        fatherName: "Father",
        motherName: "Mother",
        phone: "9876543210"
      });
    expect([400, 409, 500]).toContain(dupRes.status);
  });

  test("GET /api/principal/students & /api/principal/teachers — scoped to schoolId", async () => {
    mockPrisma.student.findMany.mockResolvedValue([{ id: 1, schoolId: 1, user: { name: "A" } }]);
    mockPrisma.teacher.findMany.mockResolvedValue([{ id: 2, schoolId: 1, user: { name: "T" } }]);

    const sRes = await request(app).get("/api/principal/students").set("Cookie", principalToken);
    expect(sRes.status).toBe(200);
    expect(mockPrisma.student.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ schoolId: 1, isDeleted: false }) })
    );

    const tRes = await request(app).get("/api/principal/teachers").set("Cookie", principalToken);
    expect(tRes.status).toBe(200);
    expect(mockPrisma.teacher.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ schoolId: 1, isDeleted: false }) })
    );
  });

  test("POST /api/class — prevents duplicate class names and duplicate subjects", async () => {
    mockPrisma.classConfig.findFirst.mockResolvedValue({ id: 1, name: "10-A" });
    const dupClass = await request(app)
      .post("/api/class")
      .set("Cookie", principalToken)
      .send({ name: "10-A", periodsPerDay: 8, subjects: ["Math"] });
    expect(dupClass.status).toBe(400);

    mockPrisma.classConfig.findFirst.mockResolvedValue(null);
    const dupSubj = await request(app)
      .post("/api/class")
      .set("Cookie", principalToken)
      .send({ name: "10-B", periodsPerDay: 8, subjects: ["Math", "Math"] });
    expect(dupSubj.status).toBe(400);
  });

  test("POST /api/principal/academic-years — enforces canCreateAcademicYear permission gate", async () => {
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: false,
      attendanceMode: "TWICE_DAILY",
      activeServices: {}
    });

    const res = await request(app)
      .post("/api/principal/academic-years")
      .set("Cookie", principalToken)
      .send({ name: "2026-2027", startDate: "2026-06-01", endDate: "2027-04-30" });

    expect([400, 403]).toContain(res.status);
  });

  test("PATCH /api/superadmin/school/:id/grant-academic-year — enables both flag & PRINCIPAL_CREATE_ACADEMIC_YEAR feature (regression)", async () => {
    mockPrisma.school.findUnique.mockResolvedValue({ id: 1, canCreateAcademicYear: false });
    mockPrisma.school.update.mockResolvedValue({ id: 1, canCreateAcademicYear: true });
    mockPrisma.schoolFeature.upsert.mockResolvedValue({
      schoolId: 1,
      featureKey: "PRINCIPAL_CREATE_ACADEMIC_YEAR",
      enabled: true,
    });

    const res = await request(app)
      .patch("/api/superadmin/school/1/grant-academic-year")
      .set("Cookie", superadminToken);

    expect(res.status).toBe(200);
    expect(mockPrisma.school.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 1 }, data: { canCreateAcademicYear: true } })
    );
    expect(mockPrisma.schoolFeature.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { schoolId_featureKey: { schoolId: 1, featureKey: "PRINCIPAL_CREATE_ACADEMIC_YEAR" } },
        update: { enabled: true },
      })
    );
  });

  test("GET /api/principal/promotions/students — authenticates principal before featureGuard (regression)", async () => {
    const unauthRes = await request(app).get(
      "/api/principal/promotions/students?fromAcademicYearId=1&fromClassId=1"
    );
    expect(unauthRes.status).toBe(401);

    mockPrisma.academicYear.findFirst.mockResolvedValue({ id: 1, schoolId: 1, name: "2025-2026" });
    mockPrisma.classConfig.findFirst.mockResolvedValue({ id: 1, schoolId: 1, name: "10-A" });
    mockPrisma.student.findMany.mockResolvedValue([]);

    const authRes = await request(app)
      .get("/api/principal/promotions/students?fromAcademicYearId=1&fromClassId=1")
      .set("Cookie", principalToken);

    expect(authRes.status).toBe(200);
    expect(Array.isArray(authRes.body)).toBe(true);
  });

  test("Exam Config CRUD & clean controller export uniqueness (BUG-11 regression)", async () => {
    const fs = require("fs");
    const ctrlSource = fs.readFileSync(
      require.resolve("../modules/principal/principal.controller"),
      "utf8"
    );
    expect(ctrlSource.match(/exports\.createExamConfig\s*=/g)).toHaveLength(1);
    expect(ctrlSource.match(/exports\.getExamConfigs\s*=/g)).toHaveLength(1);

    mockPrisma.examConfig.create.mockResolvedValue({
      id: 7,
      schoolId: 1,
      classId: 1,
      examType: "MID_TERM",
      maxMarks: 100,
      passMarks: 35,
      isUploadEnabled: true,
    });
    const postRes = await request(app)
      .post("/api/principal/exam-config")
      .set("Cookie", principalToken)
      .send({ class: "1", examType: "MID_TERM", maxMarks: 100, passMarks: 35 });
    expect(postRes.status).toBe(200);
    expect(postRes.body.examType).toBe("MID_TERM");

    mockPrisma.examConfig.findMany.mockResolvedValue([
      { id: 7, examType: "MID_TERM", maxMarks: 100, passMarks: 35, class: { name: "10-A" } },
    ]);
    const getRes = await request(app)
      .get("/api/principal/exam-config")
      .set("Cookie", principalToken);
    expect(getRes.status).toBe(200);
    expect(getRes.body).toHaveLength(1);
  });
});
