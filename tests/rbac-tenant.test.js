const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");
const featureService = require("../modules/feature/feature.service");

describe("RBAC & Multi-Tenant Isolation / BOLA Security", () => {
  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.schoolFeature.findMany.mockResolvedValue([]);
  });

  test("Role Guards — denies unauthenticated and unauthorized role access across portals", async () => {
    // Student cannot hit Principal or SuperAdmin endpoints
    const studentToken = authCookie({ id: 20, role: "student", schoolId: 1 });
    expect((await request(app).get("/api/principal/students").set("Cookie", studentToken)).status).toBe(403);
    expect((await request(app).get("/api/superadmin/schools").set("Cookie", studentToken)).status).toBe(403);
    expect((await request(app).post("/api/fees/assign").set("Cookie", studentToken).send({})).status).toBe(403);

    // Teacher (non-mentor, non-accountant) cannot hit SuperAdmin/Principal/Auditor routes
    const teacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
    expect((await request(app).get("/api/superadmin/schools").set("Cookie", teacherToken)).status).toBe(403);
    expect((await request(app).post("/api/principal/student").set("Cookie", teacherToken).send({})).status).toBe(403);
    expect((await request(app).patch("/api/fee-audit/request/1/resolve").set("Cookie", teacherToken).send({})).status).toBe(403);

    // Principal cannot hit SuperAdmin endpoints
    const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
    expect((await request(app).get("/api/superadmin/schools").set("Cookie", principalToken)).status).toBe(403);
  });

  test("Capability RBAC — teacher with active AccountantAssignment can access accountant fee routes", async () => {
    mockPrisma.accountantAssignment.findFirst.mockResolvedValue({ id: 55 });
    mockPrisma.fee.findMany.mockResolvedValue([]);
    mockPrisma.fee.count.mockResolvedValue(0);
    mockPrisma.fee.aggregate.mockResolvedValue({ _sum: { paidAmount: 0, pendingAmount: 0 } });
    mockPrisma.fee.groupBy.mockResolvedValue([]);

    const teacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
    const res = await request(app).get("/api/fees").set("Cookie", teacherToken);
    expect(res.status).toBe(200);
  });

  test("Multi-Tenant Isolation — Principal from School 1 cannot update or delete Student in School 2 (BOLA)", async () => {
    // Student belongs to schoolId: 2, findFirst scoped by schoolId: 1 returns null
    mockPrisma.student.findFirst.mockResolvedValue(null);

    const principalSchool1 = authCookie({ id: 10, role: "principal", schoolId: 1 });
    const updateRes = await request(app)
      .put("/api/principal/student/999")
      .set("Cookie", principalSchool1)
      .send({ name: "Tampered" });
    expect(updateRes.status).toBe(404);
    expect(mockPrisma.student.update).not.toHaveBeenCalled();

    const deleteRes = await request(app)
      .delete("/api/principal/student/999")
      .set("Cookie", principalSchool1);
    expect(deleteRes.status).toBe(404);
  });

  test("Multi-Tenant Isolation — Principal from School 1 cannot approve/reject CorrectionRequest from School 2", async () => {
    // Correction request exists ONLY in schoolId: 2
    mockPrisma.correctionRequest.findFirst.mockResolvedValue(null);
    mockPrisma.correctionRequest.findUnique.mockResolvedValue({
      id: 777,
      schoolId: 2,
      type: "ATTENDANCE",
      status: "PENDING",
      studentId: 888,
      referenceId: 500,
      correctedValue: "PRESENT"
    });

    const principalSchool1 = authCookie({ id: 10, role: "principal", schoolId: 1 });
    const res = await request(app)
      .patch("/api/correction/request/777")
      .set("Cookie", principalSchool1)
      .send({ status: "APPROVED" });

    expect([403, 404]).toContain(res.status);
    expect(mockPrisma.attendance.update).not.toHaveBeenCalled();
  });

  test("Multi-Tenant Isolation — Teacher in School 1 cannot view Class Behaviour or Fees for unmentored class / School 2", async () => {
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classConfig.findFirst.mockResolvedValue({ id: 20, schoolId: 1 });
    mockPrisma.classMentor.findFirst.mockResolvedValue(null);

    const teacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });

    const behRes = await request(app).get("/api/behaviour/class/20").set("Cookie", teacherToken);
    expect(behRes.status).toBe(403);

    const feeRes = await request(app).get("/api/fees/mentor/class/20").set("Cookie", teacherToken);
    expect(feeRes.status).toBe(403);
  });

  test("Feature Guard — disabled CLASS_MENTOR feature rejects mentor endpoints with 403 FEATURE_DISABLED", async () => {
    mockPrisma.schoolFeature.findMany.mockResolvedValue([
      { schoolId: 1, featureKey: "CLASS_MENTOR", enabled: false, configuration: null }
    ]);

    const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
    const res = await request(app).get("/api/mentor/assignments").set("Cookie", principalToken);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("FEATURE_DISABLED");
  });

  test("Legacy feature middleware (BUG-06b) — safely returns 401/403 when req.user or schoolId is missing without TypeError", async () => {
    const legacyFeature = require("../middlewares/feature");
    const mw = legacyFeature("enableClassConfig");
    const mockRes = () => {
      const r = { statusCode: 200, body: null };
      r.status = jest.fn((c) => { r.statusCode = c; return r; });
      r.json = jest.fn((b) => { r.body = b; return r; });
      return r;
    };

    const nextUnauth = jest.fn();
    const resUnauth = mockRes();
    await mw({ }, resUnauth, nextUnauth);
    expect(resUnauth.statusCode).toBe(401);
    expect(nextUnauth).not.toHaveBeenCalled();

    const nextNoSchool = jest.fn();
    const resNoSchool = mockRes();
    await mw({ user: { id: 1, role: "superadmin", schoolId: null } }, resNoSchool, nextNoSchool);
    expect(resNoSchool.statusCode).toBe(403);
    expect(nextNoSchool).not.toHaveBeenCalled();

    mockPrisma.school.findUnique.mockResolvedValueOnce({ id: 1, enableClassConfig: true });
    const nextOk = jest.fn();
    const resOk = mockRes();
    await mw({ user: { id: 10, role: "principal", schoolId: 1 } }, resOk, nextOk);
    expect(nextOk).toHaveBeenCalled();

    mockPrisma.school.findUnique.mockResolvedValueOnce({ id: 1, enableClassConfig: false });
    const nextDisabled = jest.fn();
    const resDisabled = mockRes();
    await mw({ user: { id: 10, role: "principal", schoolId: 1 } }, resDisabled, nextDisabled);
    expect(resDisabled.statusCode).toBe(403);
    expect(nextDisabled).not.toHaveBeenCalled();
  });
});
