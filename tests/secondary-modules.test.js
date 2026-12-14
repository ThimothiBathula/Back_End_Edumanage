const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");

describe("Phase 8: Secondary Modules API Contract & RBAC Coverage", () => {
  const superAdminToken = authCookie({ id: 1, role: "superadmin", schoolId: 1 });
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const teacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
  const studentToken = authCookie({ id: 20, role: "student", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      name: "Sunrise Academy",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.student.findUnique.mockResolvedValue({ id: 100, userId: 20, schoolId: 1, classId: 1 });
    mockPrisma.student.findFirst.mockResolvedValue({ id: 100, userId: 20, schoolId: 1, classId: 1 });
  });

  test("Holidays (/api/holidays): Principal creates/updates, all roles read, Student denied mutation (403)", async () => {
    mockPrisma.holiday.findFirst.mockResolvedValueOnce(null);
    mockPrisma.holiday.create.mockResolvedValueOnce({ id: 1, title: "Science Fair", date: new Date("2026-12-22"), schoolId: 1 });

    const createRes = await request(app)
      .post("/api/holidays")
      .set("Cookie", principalToken)
      .send({ title: "Science Fair", date: "2026-12-22", description: "Annual exhibition" });
    expect([200, 201]).toContain(createRes.status);

    const denyRes = await request(app)
      .post("/api/holidays")
      .set("Cookie", studentToken)
      .send({ title: "Fake Holiday", date: "2026-12-23" });
    expect(denyRes.status).toBe(403);

    mockPrisma.holiday.findMany.mockResolvedValueOnce([{ id: 1, title: "Science Fair", date: new Date("2026-12-22") }]);
    const listRes = await request(app).get("/api/holidays").set("Cookie", studentToken);
    expect(listRes.status).toBe(200);
  });

  test("Notifications (/api/notifications): Principal broadcasts, Student reads & marks read, Teacher denied broadcast (403)", async () => {
    const denyRes = await request(app)
      .post("/api/notifications/broadcast")
      .set("Cookie", teacherToken)
      .send({ title: "Test", message: "Unauthorized" });
    expect(denyRes.status).toBe(403);

    mockPrisma.notification.create.mockResolvedValueOnce({ id: 7, title: "Exam Alert", message: "Starts Monday", schoolId: 1 });
    const postRes = await request(app)
      .post("/api/notifications/broadcast")
      .set("Cookie", principalToken)
      .send({ title: "Exam Alert", message: "Starts Monday", targetRole: "ALL" });
    expect([200, 201]).toContain(postRes.status);

    mockPrisma.notification.findMany.mockResolvedValueOnce([{ id: 7, title: "Exam Alert", isRead: false }]);
    const getRes = await request(app).get("/api/notifications").set("Cookie", studentToken);
    expect(getRes.status).toBe(200);

    mockPrisma.notification.findFirst.mockResolvedValueOnce({ id: 7, userId: 20, schoolId: 1, isRead: false });
    mockPrisma.notification.update.mockResolvedValueOnce({ id: 7, isRead: true });
    const readRes = await request(app).patch("/api/notifications/7/read").set("Cookie", studentToken);
    expect(readRes.status).toBe(200);
  });

  test("Schedule & Syllabus (/api/schedule, /api/syllabus): Role views & Principal/Teacher guards enforced", async () => {
    mockPrisma.schedule.findMany.mockResolvedValueOnce([{ id: 1, day: "Monday", period: 1 }]);
    expect((await request(app).get("/api/schedule/teacher").set("Cookie", teacherToken)).status).toBe(200);
    expect((await request(app).get("/api/schedule/teacher").set("Cookie", studentToken)).status).toBe(403);

    mockPrisma.scheduleBreak.findMany.mockResolvedValueOnce([]);
    expect((await request(app).get("/api/schedule/breaks/1").set("Cookie", studentToken)).status).toBe(200);

    mockPrisma.syllabusPlan.findMany.mockResolvedValueOnce([]);
    expect((await request(app).get("/api/syllabus/teacher").set("Cookie", teacherToken)).status).toBe(200);
    expect((await request(app).post("/api/syllabus/plan").set("Cookie", teacherToken).send({})).status).toBe(403);
  });

  test("Correction Requests & Reports (/api/correction, /api/reports): RBAC & query handling", async () => {
    mockPrisma.correctionRequest.findMany.mockResolvedValueOnce([]);
    expect((await request(app).get("/api/correction/my-requests").set("Cookie", teacherToken)).status).toBe(200);
    expect((await request(app).get("/api/correction/requests").set("Cookie", teacherToken)).status).toBe(403);
    expect((await request(app).get("/api/correction/requests").set("Cookie", principalToken)).status).toBe(200);

    mockPrisma.marks.groupBy.mockResolvedValueOnce([]);
    expect((await request(app).get("/api/reports/top-students").set("Cookie", principalToken)).status).toBe(200);
    expect((await request(app).get("/api/reports/top-students").set("Cookie", studentToken)).status).toBe(403);
  });

  test("Audit Recovery Center (/api/audit): SuperAdmin & Principal restore UPDATE/DELETE within 7d, enforce 410 expiry & BOLA", async () => {
    mockPrisma.auditLog.findMany.mockResolvedValueOnce([]);
    expect((await request(app).get("/api/audit").set("Cookie", superAdminToken)).status).toBe(200);
    expect((await request(app).get("/api/audit").set("Cookie", studentToken)).status).toBe(403);
    expect((await request(app).post("/api/audit/restore/1").set("Cookie", teacherToken)).status).toBe(403);

    // 1. Principal restores soft-deleted student (+ linked User restored atomically)
    const futureExpiry = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    mockPrisma.auditLog.findFirst.mockResolvedValueOnce({
      id: 10,
      schoolId: 1,
      actionType: "DELETE",
      entityType: "student",
      entityId: 100,
      oldData: { status: "ACTIVE" },
      revoked: false,
      revokeExpiry: futureExpiry
    });
    mockPrisma.student.findFirst.mockResolvedValueOnce({ id: 100, schoolId: 1, userId: 20 });
    mockPrisma.student.update.mockResolvedValueOnce({ id: 100, isDeleted: false, status: "ACTIVE" });
    mockPrisma.user.update.mockResolvedValueOnce({ id: 20, isDeleted: false, status: "ACTIVE" });
    mockPrisma.auditLog.update.mockResolvedValueOnce({ id: 10, revoked: true });

    const stuRestoreRes = await request(app).post("/api/audit/restore/10").set("Cookie", principalToken);
    expect(stuRestoreRes.status).toBe(200);
    expect(mockPrisma.student.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 100 }, data: expect.objectContaining({ isDeleted: false, status: "ACTIVE" }) })
    );
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 20 }, data: expect.objectContaining({ isDeleted: false, status: "ACTIVE" }) })
    );

    // 2. SuperAdmin restores UPDATE on School (with schoolId: null in SuperAdmin JWT)
    mockPrisma.auditLog.findFirst.mockResolvedValueOnce({
      id: 11,
      schoolId: 2,
      actionType: "UPDATE",
      entityType: "school",
      entityId: 2,
      oldData: { name: "Original School", location: "Hyderabad", status: "ACTIVE", password: "should_be_stripped" },
      revoked: false,
      revokeExpiry: futureExpiry
    });
    mockPrisma.school.update.mockResolvedValueOnce({ id: 2, name: "Original School" });
    mockPrisma.auditLog.update.mockResolvedValueOnce({ id: 11, revoked: true });

    const saRestoreToken = authCookie({ id: 1, role: "superadmin", schoolId: null });
    const schoolRevertRes = await request(app).post("/api/audit/restore/11").set("Cookie", saRestoreToken);
    expect(schoolRevertRes.status).toBe(200);
    expect(mockPrisma.school.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 2 },
        data: { name: "Original School", location: "Hyderabad", status: "ACTIVE" }
      })
    );

    // 3. Expired (> 7 days) rejected with 410 Gone
    mockPrisma.auditLog.findFirst.mockResolvedValueOnce({
      id: 12,
      schoolId: 1,
      actionType: "DELETE",
      entityType: "teacher",
      entityId: 5,
      revoked: false,
      revokeExpiry: new Date(Date.now() - 60 * 1000)
    });
    expect((await request(app).post("/api/audit/restore/12").set("Cookie", principalToken)).status).toBe(410);

    // 4. Already revoked -> 400; non-revertible CREATE -> 400; cross-school log -> 404
    mockPrisma.auditLog.findFirst.mockResolvedValueOnce({ id: 13, schoolId: 1, actionType: "DELETE", entityType: "fee", revoked: true, revokeExpiry: futureExpiry });
    expect((await request(app).post("/api/audit/restore/13").set("Cookie", principalToken)).status).toBe(400);

    mockPrisma.auditLog.findFirst.mockResolvedValueOnce({ id: 14, schoolId: 1, actionType: "CREATE", entityType: "ClassExport", revoked: false, revokeExpiry: futureExpiry });
    expect((await request(app).post("/api/audit/restore/14").set("Cookie", principalToken)).status).toBe(400);

    mockPrisma.auditLog.findFirst.mockResolvedValueOnce(null);
    expect((await request(app).post("/api/audit/restore/999").set("Cookie", principalToken)).status).toBe(404);
  });
});
