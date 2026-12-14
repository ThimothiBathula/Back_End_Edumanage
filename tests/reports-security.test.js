const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");

describe("Reports Module & Platform Security Audit (/api/reports, CORS, Helmet, Sanitizer)", () => {
  const principalSchool1 = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const teacherSchool1 = authCookie({ id: 30, role: "teacher", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
  });

  test("GET /api/reports/top-students — enforces schoolId & isDeleted=false filter (no cross-tenant leak)", async () => {
    mockPrisma.marks.groupBy.mockResolvedValue([]);
    const res = await request(app)
      .get("/api/reports/top-students")
      .set("Cookie", principalSchool1);

    expect(res.status).toBe(200);
    expect(mockPrisma.marks.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          schoolId: 1,
          isDeleted: false
        })
      })
    );
  });

  test("GET /api/reports/attendance & /marks — validates studentId and blocks teacher from non-mentored students", async () => {
    const nanRes = await request(app)
      .get("/api/reports/attendance?studentId=abc")
      .set("Cookie", principalSchool1);
    expect(nanRes.status).toBe(400);

    // Teacher querying student from class 9 where teacher is NOT assigned mentor
    mockPrisma.student.findFirst.mockResolvedValue({ id: 100, schoolId: 1, classId: 9, isDeleted: false });
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classMentor.findFirst.mockResolvedValue(null);

    const unauthTeacherRes = await request(app)
      .get("/api/reports/marks?studentId=100")
      .set("Cookie", teacherSchool1);
    expect(unauthTeacherRes.status).toBe(403);
  });

  test("Security Headers (Helmet) & CORS origin policy enforcement", async () => {
    const allowedRes = await request(app)
      .get("/api/holidays")
      .set("Origin", "http://localhost:5173")
      .set("Cookie", principalSchool1);

    expect(allowedRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(allowedRes.headers["access-control-allow-origin"]).toBe("http://localhost:5173");

    const blockedRes = await request(app)
      .get("/api/holidays")
      .set("Origin", "https://evil-attacker.example.com")
      .set("Cookie", principalSchool1);
    expect(blockedRes.status).toBe(403);
  });

  test("Sanitizer preserves normal SQL words like 'Select' while stripping null bytes", async () => {
    mockPrisma.holiday.findFirst.mockResolvedValue(null);
    mockPrisma.holiday.create.mockImplementation(({ data }) => Promise.resolve({ id: 1, ...data }));

    const res = await request(app)
      .post("/api/holidays")
      .set("Cookie", principalSchool1)
      .send({
        title: "Select Committee Holiday\0",
        date: "2026-12-15",
        description: "Update & Select day"
      });

    expect(res.status).toBe(200);
    expect(mockPrisma.holiday.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: "Select Committee Holiday"
        })
      })
    );
  });
});
