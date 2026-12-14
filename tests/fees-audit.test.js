const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");
const featureService = require("../modules/feature/feature.service");

describe("Fees, Mentor Fee Management & Fee Audit (/api/fees, /api/fee-audit)", () => {
  const superadminToken = authCookie({ id: 1, role: "superadmin", schoolId: null });
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const mentorTeacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
  const auditorToken = authCookie({ id: 40, role: "fee_auditor", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.schoolFeature.findMany.mockResolvedValue([
      { schoolId: 1, featureKey: "CLASS_MENTOR", enabled: true, configuration: null },
      { schoolId: 1, featureKey: "MENTOR_FEE_VISIBILITY", enabled: true, configuration: null }
    ]);
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classConfig.findFirst.mockResolvedValue({ id: 1, schoolId: 1, name: "10-A" });
    mockPrisma.classMentor.findFirst.mockResolvedValue({ id: 1, schoolId: 1, classId: 1, teacherId: 5, isActive: true });
  });

  test("SuperAdmin is blocked from direct mentor/individual fee management", async () => {
    const res = await request(app)
      .post("/api/fees/mentor/payment")
      .set("Cookie", superadminToken)
      .send({ feeId: 1, amount: 1000, paymentMode: "OFFLINE" });
    expect(res.status).toBe(403);
  });

  test("POST /api/fees/mentor/assign — blocks mentor from assigning school-wide fees", async () => {
    const res = await request(app)
      .post("/api/fees/mentor/assign")
      .set("Cookie", mentorTeacherToken)
      .send({ targetType: "SCHOOL", totalFee: 5000, dueDate: "2026-12-31" });
    expect(res.status).toBe(403);
  });

  test("POST /api/fees/mentor/payment — records partial payment and rejects overpayment", async () => {
    mockPrisma.fee.findFirst.mockResolvedValue({
      id: 50,
      schoolId: 1,
      classId: 1,
      studentId: 100,
      totalFee: 10000,
      paidAmount: 2000,
      pendingAmount: 8000,
      paymentStatus: "PARTIAL",
      isDeleted: false
    });

    // Overpayment rejected
    const overRes = await request(app)
      .post("/api/fees/mentor/payment")
      .set("Cookie", mentorTeacherToken)
      .send({ feeId: 50, amount: 9000, paymentMode: "OFFLINE" });
    expect(overRes.status).toBe(400);
    expect(overRes.body.message).toMatch(/exceeds pending/i);

    // Valid partial payment
    mockPrisma.fee.update.mockResolvedValue({
      id: 50,
      paidAmount: 5000,
      pendingAmount: 5000,
      paymentStatus: "PARTIAL"
    });
    const okRes = await request(app)
      .post("/api/fees/mentor/payment")
      .set("Cookie", mentorTeacherToken)
      .send({ feeId: 50, amount: 3000, paymentMode: "OFFLINE", remarks: "Installment 2" });
    expect(okRes.status).toBe(200);
    expect(okRes.body.fee.paymentStatus).toBe("PARTIAL");
    expect(mockPrisma.paymentHistory.create).toHaveBeenCalled();
  });

  test("PATCH /api/fees/mentor/:feeId/due-date — updates due date for mentored class", async () => {
    mockPrisma.fee.findFirst.mockResolvedValue({
      id: 50,
      schoolId: 1,
      classId: 1,
      dueDate: new Date("2026-10-01")
    });
    mockPrisma.fee.update.mockResolvedValue({
      id: 50,
      dueDate: new Date("2026-12-25")
    });

    const res = await request(app)
      .patch("/api/fees/mentor/50/due-date")
      .set("Cookie", mentorTeacherToken)
      .send({ dueDate: "2026-12-25" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("GET /api/fees/principal/monitoring — returns school collection & mentor breakdown for Principal, blocks Teacher", async () => {
    const denyTeacher = await request(app)
      .get("/api/fees/principal/monitoring")
      .set("Cookie", mentorTeacherToken);
    expect(denyTeacher.status).toBe(403);

    mockPrisma.fee.findMany.mockResolvedValue([
      {
        id: 1,
        classId: 1,
        totalFee: 10000,
        paidAmount: 6000,
        pendingAmount: 4000,
        dueDate: new Date("2025-01-01"),
        class: { id: 1, name: "10-A" },
        payments: []
      }
    ]);
    mockPrisma.classMentor.findMany.mockResolvedValue([]);
    mockPrisma.parentCommunication.findMany.mockResolvedValue([]);
    mockPrisma.aICallRequest.findMany.mockResolvedValue([]);

    const okRes = await request(app)
      .get("/api/fees/principal/monitoring")
      .set("Cookie", principalToken);
    expect(okRes.status).toBe(200);
    expect(okRes.body.summary.collectionRate).toBe(60);
  });

  test("POST /api/fees/bulk-upload — rejects non-superadmin (403) and rejects non-Excel upload for superadmin (400)", async () => {
    const principalDeny = await request(app)
      .post("/api/fees/bulk-upload")
      .set("Cookie", principalToken)
      .attach("file", Buffer.from("sheet"), { filename: "fees.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    expect(principalDeny.status).toBe(403);

    const superadminToken = authCookie({ id: 1, role: "superadmin", schoolId: 1 });
    const res = await request(app)
      .post("/api/fees/bulk-upload")
      .set("Cookie", superadminToken)
      .attach("file", Buffer.from("malicious script"), { filename: "evil.exe", contentType: "application/x-msdownload" });

    expect(res.status).toBe(400);
  });

  test("GET /api/fees/mentor/class/:classId — blocks with 403 FEATURE_DISABLED when MENTOR_FEE_VISIBILITY is off", async () => {
    featureService.invalidateCache();
    mockPrisma.schoolFeature.findMany.mockResolvedValue([]); // defaultValue of MENTOR_FEE_VISIBILITY is false
    const res = await request(app)
      .get("/api/fees/mentor/class/1")
      .set("Cookie", mentorTeacherToken);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("FEATURE_DISABLED");
  });

  test("GET /api/fee-audit/stats — accessible by fee_auditor, returns dashboard stats", async () => {
    mockPrisma.feeUpdateRequest.count.mockResolvedValue(2);
    const res = await request(app)
      .get("/api/fee-audit/stats")
      .set("Cookie", auditorToken);
    expect(res.status).toBe(200);
  });
});
