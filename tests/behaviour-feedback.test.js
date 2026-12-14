const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");
const featureService = require("../modules/feature/feature.service");

describe("Behaviour, Staff Feedback & Mentor Student Feedback", () => {
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const mentorToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
  const studentToken = authCookie({ id: 20, role: "student", schoolId: 1 });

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
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classConfig.findFirst.mockResolvedValue({ id: 1, schoolId: 1, name: "10-A" });
    mockPrisma.classMentor.findFirst.mockResolvedValue({ id: 1, schoolId: 1, classId: 1, teacherId: 5, isActive: true });
    mockPrisma.student.findFirst.mockResolvedValue({ id: 100, schoolId: 1, classId: 1, isDeleted: false });
  });

  test("POST /api/behaviour — rejects invalid category/short description and creates valid observation", async () => {
    const badRes = await request(app)
      .post("/api/behaviour")
      .set("Cookie", mentorToken)
      .send({ studentId: 100, classId: 1, category: "INVALID", description: "short" });
    expect(badRes.status).toBe(400);

    mockPrisma.studentBehaviour.create.mockResolvedValue({
      id: 1,
      schoolId: 1,
      studentId: 100,
      classId: 1,
      mentorId: 5,
      category: "POSITIVE",
      description: "Helped peers during lab session",
      severity: "LOW"
    });

    const okRes = await request(app)
      .post("/api/behaviour")
      .set("Cookie", mentorToken)
      .send({
        studentId: 100,
        classId: 1,
        category: "POSITIVE",
        description: "Helped peers during lab session",
        severity: "LOW"
      });
    expect(okRes.status).toBe(201);
  });

  test("POST /api/staff-feedback & GET /api/staff-feedback/my-feedback — Principal evaluates teacher, teacher reads own feedback", async () => {
    const stuDeny = await request(app)
      .post("/api/staff-feedback")
      .set("Cookie", studentToken)
      .send({});
    expect(stuDeny.status).toBe(403);

    mockPrisma.teacher.findFirst.mockResolvedValue({ id: 5, schoolId: 1, isDeleted: false });
    mockPrisma.staffFeedback.create.mockResolvedValue({
      id: 11,
      schoolId: 1,
      fromUserId: 10,
      toTeacherId: 5,
      feedbackType: "PRINCIPAL_TO_MENTOR",
      category: "COMMUNICATION",
      description: "Consistent and clear parent follow-up",
      rating: 5
    });

    const createRes = await request(app)
      .post("/api/staff-feedback")
      .set("Cookie", principalToken)
      .send({
        toTeacherId: 5,
        feedbackType: "PRINCIPAL_TO_MENTOR",
        category: "COMMUNICATION",
        description: "Consistent and clear parent follow-up",
        rating: 5
      });
    expect(createRes.status).toBe(201);

    mockPrisma.staffFeedback.findMany.mockResolvedValue([
      { id: 11, feedbackType: "PRINCIPAL_TO_MENTOR", rating: 5, description: "Consistent and clear parent follow-up" }
    ]);
    const myRes = await request(app)
      .get("/api/staff-feedback/my-feedback")
      .set("Cookie", mentorToken);
    expect(myRes.status).toBe(200);
    expect(myRes.body.data.length).toBe(1);
  });

  test("POST /api/mentor/student-feedback — records mentor feedback for assigned class student", async () => {
    mockPrisma.mentorStudentFeedback.create.mockResolvedValue({
      id: 21,
      schoolId: 1,
      mentorId: 5,
      studentId: 100,
      classId: 1,
      feedbackType: "ACADEMIC",
      description: "Strong analytical progress in mathematics"
    });

    const res = await request(app)
      .post("/api/mentor/student-feedback")
      .set("Cookie", mentorToken)
      .send({
        studentId: 100,
        classId: 1,
        feedbackType: "ACADEMIC",
        description: "Strong analytical progress in mathematics"
      });

    expect(res.status).toBe(201);
  });
});
