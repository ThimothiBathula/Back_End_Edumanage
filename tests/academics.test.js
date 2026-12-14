const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");
const featureService = require("../modules/feature/feature.service");

describe("Academic Management (Attendance, Marks, Corrections, Schedule, Syllabus, Holidays)", () => {
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const teacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "ONCE_DAILY",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.schoolFeature.findMany.mockResolvedValue([]);
  });

  test("POST /api/attendance/mark — blocks invalid payload and blocks marking on holidays", async () => {
    const badRes = await request(app)
      .post("/api/attendance/mark")
      .set("Cookie", teacherToken)
      .send({ records: [] });
    expect(badRes.status).toBe(400);

    mockPrisma.holiday.findFirst.mockResolvedValue({ id: 1, title: "Republic Day" });
    const holRes = await request(app)
      .post("/api/attendance/mark")
      .set("Cookie", teacherToken)
      .send({ records: [{ studentId: 100, status: "PRESENT" }] });
    expect(holRes.status).toBe(500);
    expect(holRes.body.message).toMatch(/holiday/i);
  });

  test("GET /api/attendance/class/:classId & /student/:studentId — enforces mentor class check for teacher", async () => {
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classMentor.findFirst.mockResolvedValue(null);

    const denyClass = await request(app)
      .get("/api/attendance/class/1")
      .set("Cookie", teacherToken);
    expect(denyClass.status).toBe(403);

    mockPrisma.classMentor.findFirst.mockResolvedValue({ id: 1, classId: 1, teacherId: 5, isActive: true });
    mockPrisma.attendance.findMany.mockResolvedValue([{ id: 1, studentId: 100, status: "PRESENT" }]);
    const allowClass = await request(app)
      .get("/api/attendance/class/1")
      .set("Cookie", teacherToken);
    expect(allowClass.status).toBe(200);
    expect(allowClass.body.count).toBe(1);
  });

  test("POST /api/marks/add — rejects cross-school studentId (School 2 student from School 1 teacher)", async () => {
    mockPrisma.holiday.findFirst.mockResolvedValue(null);
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    // Student belongs to schoolId: 2!
    mockPrisma.student.findUnique.mockResolvedValue({ id: 999, schoolId: 2, classId: 55, isDeleted: false });
    mockPrisma.student.findFirst.mockResolvedValue(null);

    const res = await request(app)
      .post("/api/marks/add")
      .set("Cookie", teacherToken)
      .send({
        records: [{ studentId: 999, subject: "Math", examType: "FA1", marks: 40 }]
      });

    expect([400, 403, 404, 500]).toContain(res.status);
    expect(res.body.message).toMatch(/Student 999 not found/i);
  });

  test("PATCH /api/teacher/syllabus/:id — updates TeacherSyllabusUpdate for valid teacher in school (regression)", async () => {
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.syllabusTopic.findFirst.mockResolvedValue({ id: 12, name: "Algebra" });
    mockPrisma.teacherSyllabusUpdate.upsert.mockResolvedValue({ id: 1, topicId: 12, teacherId: 5, completed: true });

    const res = await request(app)
      .patch("/api/teacher/syllabus/12")
      .set("Cookie", teacherToken);

    expect(res.status).toBe(200);
  });

  test("POST /api/holidays — prevents duplicate holiday on same date & title", async () => {
    mockPrisma.holiday.findFirst.mockResolvedValue({ id: 1, title: "Diwali" });

    const res = await request(app)
      .post("/api/holidays")
      .set("Cookie", principalToken)
      .send({ title: "Diwali", date: "2026-11-01", description: "Festival" });

    expect(res.status).toBe(400);
  });

  test("POST /api/attendance/mark — accepts period field for TWICE_DAILY mode (regression)", async () => {
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.holiday.findFirst.mockResolvedValue(null);
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.academicYear.findFirst.mockResolvedValue({ id: 1, schoolId: 1, status: "ACTIVE" });
    mockPrisma.attendance.findFirst.mockResolvedValue(null);
    mockPrisma.attendance.createMany.mockResolvedValue({ count: 1 });
    mockPrisma.student.findUnique.mockResolvedValue({ id: 100, schoolId: 1, classId: 1 });
    mockPrisma.attendanceSession.findFirst.mockResolvedValue(null);
    mockPrisma.attendanceSession.upsert.mockResolvedValue({ id: 1 });
    mockPrisma.classConfig.count.mockResolvedValue(2);
    mockPrisma.attendanceSession.count.mockResolvedValue(1);

    const res = await request(app)
      .post("/api/attendance/mark")
      .set("Cookie", teacherToken)
      .send({ records: [{ studentId: 100, status: "PRESENT", period: "AM" }] });

    expect(res.status).toBe(200);
    expect(mockPrisma.attendance.createMany).toHaveBeenCalled();
  });
});
