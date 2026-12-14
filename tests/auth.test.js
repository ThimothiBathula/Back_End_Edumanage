const request = require("supertest");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { createPrismaMock, resetPrismaMock, signTestJwt, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);
jest.mock("../utils/sendEmail", () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));

const app = require("../app");
const featureService = require("../modules/feature/feature.service");
const { sendEmail } = require("../utils/sendEmail");

describe("Auth Module (/api/auth)", () => {
  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    mockPrisma.schoolFeature.findMany.mockResolvedValue([]);
  });

  test("POST /api/auth/staff-login — valid principal credentials sets HttpOnly JWT cookie", async () => {
    const hash = await bcrypt.hash("StrongPass1!", 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 10,
      name: "Principal A",
      email: "principal@school1.com",
      password: hash,
      role: "principal",
      status: "ACTIVE",
      schoolId: 1,
      userCode: "PRIN01",
      profileImage: null
    });
    mockPrisma.school.findFirst.mockResolvedValue({ id: 1, status: "ACTIVE", isDeleted: false });
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.principal.findUnique.mockResolvedValue({ phone: "9876543210" });

    const res = await request(app)
      .post("/api/auth/staff-login")
      .send({ email: "principal@school1.com", password: "StrongPass1!" });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Login successful");
    expect(res.body.user.role).toBe("principal");
    expect(res.body.user.password).toBeUndefined();
    const cookies = res.headers["set-cookie"] || [];
    expect(cookies.some((c) => c.startsWith("accessToken=") && c.includes("HttpOnly"))).toBe(true);
  });

  test("POST /api/auth/student-login — returns student class name on login", async () => {
    const hash = await bcrypt.hash("StudentPass1!", 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 20,
      name: "Student A",
      email: "stu@school1.com",
      password: hash,
      role: "student",
      status: "ACTIVE",
      schoolId: 1,
      userCode: "STU01",
      profileImage: null
    });
    mockPrisma.school.findFirst.mockResolvedValue({ id: 1, status: "ACTIVE", isDeleted: false });
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: {}
    });
    mockPrisma.student.findUnique.mockResolvedValue({
      id: 100,
      userId: 20,
      phone: "9999999999",
      fatherName: "Father A",
      class: { name: "10-A" }
    });

    const res = await request(app)
      .post("/api/auth/student-login")
      .send({ email: "stu@school1.com", password: "StudentPass1!" });

    expect(res.status).toBe(200);
    expect(res.body.user.class).toBe("10-A");
  });

  test("POST /api/auth/staff-login — rejects wrong password with 401", async () => {
    const hash = await bcrypt.hash("CorrectPass1!", 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 10,
      email: "principal@school1.com",
      password: hash,
      role: "principal",
      status: "ACTIVE",
      schoolId: 1
    });

    const res = await request(app)
      .post("/api/auth/staff-login")
      .send({ email: "principal@school1.com", password: "WrongPassword!" });

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Invalid credentials");
  });

  test("POST /api/auth/staff-login — rejects missing password with 400 validation error", async () => {
    const res = await request(app)
      .post("/api/auth/staff-login")
      .send({ email: "principal@school1.com" });

    expect(res.status).toBe(400);
  });

  test("POST /api/auth/student-login — blocks staff user logging into student endpoint (401)", async () => {
    const hash = await bcrypt.hash("StaffPass1!", 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 10,
      email: "teacher@school1.com",
      password: hash,
      role: "teacher",
      status: "ACTIVE",
      schoolId: 1
    });

    const res = await request(app)
      .post("/api/auth/student-login")
      .send({ email: "teacher@school1.com", password: "StaffPass1!" });

    expect(res.status).toBe(401);
  });

  test("POST /api/auth/staff-login — blocks login when school is SUSPENDED", async () => {
    const hash = await bcrypt.hash("StaffPass1!", 4);
    mockPrisma.user.findFirst.mockResolvedValue({
      id: 10,
      email: "teacher@school1.com",
      password: hash,
      role: "teacher",
      status: "ACTIVE",
      schoolId: 1
    });
    mockPrisma.school.findFirst.mockResolvedValue({ id: 1, status: "SUSPENDED", isDeleted: false });

    const res = await request(app)
      .post("/api/auth/staff-login")
      .send({ email: "teacher@school1.com", password: "StaffPass1!" });

    expect(res.status).toBe(401);
  });

  test("GET /api/auth/me — rejects missing, invalid, and expired JWT with 401", async () => {
    const noAuth = await request(app).get("/api/auth/me");
    expect(noAuth.status).toBe(401);

    const badJwt = await request(app)
      .get("/api/auth/me")
      .set("Cookie", "accessToken=invalid.jwt.token");
    expect(badJwt.status).toBe(401);

    const expired = jwt.sign({ id: 1, role: "principal", schoolId: 1 }, process.env.JWT_SECRET, { expiresIn: "-10s" });
    const expRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${expired}`);
    expect(expRes.status).toBe(401);
  });

  test("GET /api/auth/me — accepts valid JWT cookie and returns enriched profile", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: 10,
      name: "Principal A",
      email: "principal@school1.com",
      role: "principal",
      userCode: "PRIN01",
      profileImage: null,
      schoolId: 1
    });
    mockPrisma.principal.findUnique.mockResolvedValue({ phone: "9876543210" });
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: {}
    });

    const res = await request(app)
      .get("/api/auth/me")
      .set("Cookie", authCookie({ id: 10, role: "principal", schoolId: 1 }));

    expect(res.status).toBe(200);
    expect(res.body.email).toBe("principal@school1.com");
    expect(res.body.isMentor).toBe(true);
  });

  test("POST /api/auth/logout — clears accessToken cookie with matching SameSite policy in production", async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const res = await request(app).post("/api/auth/logout");
      expect(res.status).toBe(200);
      const cookies = res.headers["set-cookie"] || [];
      const cleared = cookies.find((c) => c.startsWith("accessToken=")) || "";
      expect(cleared).toContain("SameSite=None");
      expect(cleared).toContain("Secure");
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  test("POST /api/auth/reset-password — enforces password complexity and OTP verification", async () => {
    const weakRes = await request(app)
      .post("/api/auth/reset-password")
      .send({ email: "u@test.com", newPassword: "weak" });
    expect(weakRes.status).toBe(400);

    mockPrisma.user.findUnique.mockResolvedValue({ id: 5, email: "u@test.com", password: "old" });
    mockPrisma.otp.findFirst.mockResolvedValue(null);
    const noOtpRes = await request(app)
      .post("/api/auth/reset-password")
      .send({ email: "u@test.com", newPassword: "StrongPassword1!" });
    expect(noOtpRes.status).toBe(400);
  });

  test("PUT /api/auth/password — changes password for authenticated user", async () => {
    const hash = await bcrypt.hash("OldPass1!", 4);
    mockPrisma.user.findUnique.mockResolvedValue({ id: 10, password: hash });

    const res = await request(app)
      .put("/api/auth/password")
      .set("Authorization", `Bearer ${signTestJwt({ id: 10, role: "teacher", schoolId: 1 })}`)
      .send({ currentPassword: "OldPass1!", newPassword: "NewStrongPass1!" });

    expect(res.status).toBe(200);
    expect(mockPrisma.user.update).toHaveBeenCalled();
  });

  test("POST /api/auth/forgot-password — sends OTP for existing user and rolls back OTP on SMTP failure", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ id: 10, email: "teacher@school1.com" });
    mockPrisma.otp.count.mockResolvedValue(0);
    mockPrisma.otp.create.mockResolvedValue({ id: 99, email: "teacher@school1.com", code: "123456" });

    const okRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "teacher@school1.com" });

    expect(okRes.status).toBe(200);
    expect(okRes.body.otpSent).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(mockPrisma.otp.delete).not.toHaveBeenCalled();

    const smtpErr = new Error("Invalid login: 535-5.7.8 Username and Password not accepted");
    smtpErr.code = "EAUTH";
    smtpErr.responseCode = 535;
    sendEmail.mockRejectedValueOnce(smtpErr);

    const failRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "teacher@school1.com" });

    expect(failRes.status).toBe(503);
    expect(failRes.body.otpSent).toBe(false);
    expect(mockPrisma.otp.delete).toHaveBeenCalledWith({ where: { id: 99 } });
  });

  test("POST /api/auth/forgot-password — returns 400 for missing email, 404 for unknown user, 429 on rate limit", async () => {
    const missingRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({});
    expect(missingRes.status).toBe(400);

    mockPrisma.user.findUnique.mockResolvedValueOnce(null);
    const notFoundRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "missing@school1.com" });
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.body.otpSent).toBe(false);

    mockPrisma.user.findUnique.mockResolvedValueOnce({ id: 10, email: "teacher@school1.com" });
    mockPrisma.otp.count.mockResolvedValueOnce(3);
    const limitRes = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "teacher@school1.com" });
    expect(limitRes.status).toBe(429);
    expect(limitRes.body.otpSent).toBe(false);
  });
});
