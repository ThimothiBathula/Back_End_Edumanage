const XLSX = require("xlsx");
const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);
jest.mock("nodemailer", () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn().mockResolvedValue({ messageId: "test-msg-id" })
  }))
}));

const app = require("../app");
const { sendEmail } = require("../utils/sendEmail");
const sendSMS = require("../utils/sendSMS");
const callRequestService = require("../modules/calling/callRequest.service");

describe("File Uploads, XLSX Bulk Imports, Integrations & Cron Jobs", () => {
  const superAdminToken = authCookie({ id: 1, role: "superadmin", schoolId: 1 });
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const teacherToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
  const studentToken = authCookie({ id: 20, role: "student", schoolId: 1 });
  const accountantToken = authCookie({ id: 40, role: "accountant", schoolId: 1 });
  const auditorToken = authCookie({ id: 50, role: "auditor", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
  });

  test("Bulk upload endpoints enforce strict superadmin-only RBAC across all other roles", async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
      { Title: "Annual Day", Date: "2026-12-20", Description: "School event" }
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Holidays");
    const validBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

    for (const deniedToken of [principalToken, teacherToken, studentToken, accountantToken, auditorToken]) {
      const r1 = await request(app)
        .post("/api/bulk/superadmin/upload")
        .set("Cookie", deniedToken)
        .attach("file", validBuf, { filename: "holidays.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      expect(r1.status).toBe(403);

      const r2 = await request(app)
        .post("/api/bulk/principal/upload")
        .set("Cookie", deniedToken)
        .attach("file", validBuf, { filename: "holidays.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      expect(r2.status).toBe(403);

      const r3 = await request(app)
        .post("/api/fees/bulk-upload")
        .set("Cookie", deniedToken)
        .attach("file", validBuf, { filename: "fees.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      expect(r3.status).toBe(403);

      const r4 = await request(app)
        .get("/api/bulk/template?type=students")
        .set("Cookie", deniedToken);
      expect(r4.status).toBe(403);
    }
  });

  test("POST /api/bulk/superadmin/upload — rejects non-Excel files and accepts valid XLSX sheet for superadmin", async () => {
    const badRes = await request(app)
      .post("/api/bulk/superadmin/upload")
      .set("Cookie", superAdminToken)
      .attach("file", Buffer.from("not excel"), { filename: "payload.txt", contentType: "text/plain" });
    expect(badRes.status).toBe(400);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet([
      { Title: "Annual Day", Date: "2026-12-20", Description: "School event" }
    ]);
    XLSX.utils.book_append_sheet(wb, ws, "Holidays");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

    mockPrisma.holiday.findFirst.mockResolvedValue(null);
    mockPrisma.holiday.create.mockResolvedValue({ id: 1, title: "Annual Day" });

    const okRes = await request(app)
      .post("/api/bulk/superadmin/upload")
      .set("Cookie", superAdminToken)
      .field("schoolId", "1")
      .attach("file", buf, {
        filename: "holidays.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      });

    expect(okRes.status).toBe(200);
    expect(okRes.body.holidays).toBeDefined();
  });

  test("Nodemailer integration (mocked transport) sends email cleanly", async () => {
    await expect(sendEmail("parent@test.com", "Test Subject", "Plain text", "<p>HTML</p>")).resolves.not.toThrow();
  });

  test("MSG91 SMS integration handles missing/failed upstream gracefully without throwing", async () => {
    const axios = require("axios");
    jest.spyOn(axios, "post").mockRejectedValueOnce(new Error("Network error"));
    const res = await sendSMS("9876543210", { name: "Student" });
    expect(res.success).toBe(false);
    axios.post.mockRestore();
  });

  test("Background Cron Jobs — otpCleanup, callQueueCleanup, and callRetryScheduler execute safely", async () => {
    expect(global.__capturedCronJobs.length).toBeGreaterThanOrEqual(3);

    mockPrisma.otp.deleteMany.mockResolvedValue({ count: 4 });
    mockPrisma.dailyAbsenteeCallQueue.deleteMany.mockResolvedValue({ count: 2 });
    mockPrisma.aICallRequest.findMany.mockResolvedValue([]);

    // Execute every registered cron handler captured at app startup
    for (const job of global.__capturedCronJobs) {
      await expect(job.fn()).resolves.not.toThrow();
    }

    // Also test callRetryScheduler processing + DB backoff helper cleanly
    process.env.ENFORCE_CALLING_HOURS = "false";
    const { runSchedulerTick, resetBackoffState } = require("../modules/cron/callRetryScheduler");
    resetBackoffState();
    mockPrisma.aICallRequest.findMany.mockRejectedValueOnce(
      Object.assign(new Error("Can't reach database server at `db.example:5432`"), { code: "P1001" })
    );
    const offlineTick = await runSchedulerTick();
    expect(offlineTick.error).toBe(true);
    // Immediate next tick respects exponential backoff instead of hammering offline DB
    const backedOffTick = await runSchedulerTick();
    expect(backedOffTick.skippedReason).toMatch(/backoff/i);
    resetBackoffState();

    const retryTick = await callRequestService.processDueCallRetries();
    expect(retryTick.processed).toBe(0);
    expect(mockPrisma.aICallRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isLocked: false,
          attemptCount: { lt: 3 }
        })
      })
    );
  });
});
