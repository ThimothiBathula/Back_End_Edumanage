const crypto = require("crypto");
const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);
jest.mock("../utils/sendSMS", () => jest.fn().mockResolvedValue({ success: true, data: { request_id: "sms_123" } }));
jest.mock("../utils/sendEmail", () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));

const app = require("../app");
const featureService = require("../modules/feature/feature.service");
const callRequestService = require("../modules/calling/callRequest.service");
const callingProvider = require("../modules/calling/callingProvider");
const { resetWebhookReplayCache } = require("../middlewares/verifyCallingWebhook");

describe("Parent Communication & AI Call 3-Attempt Retry + Locking", () => {
  const mentorToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    delete process.env.BLAND_AI_API_KEY;
    delete process.env.EDESY_API_KEY;
    delete process.env.CALLING_PROVIDER;
    delete process.env.EDESY_WEBHOOK_SECRET;
    process.env.ENFORCE_CALLING_HOURS = "false";

    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      name: "Sunrise Academy",
      smsEnabled: false,
      canCreateAcademicYear: true,
      attendanceMode: "TWICE_DAILY",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.schoolFeature.findMany.mockResolvedValue([]);
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classConfig.findFirst.mockResolvedValue({ id: 1, schoolId: 1, name: "10-A" });
    mockPrisma.classMentor.findFirst.mockResolvedValue({
      id: 1,
      schoolId: 1,
      classId: 1,
      teacherId: 5,
      isActive: true,
      teacher: { user: { name: "Mentor Rao" } }
    });
  });

  test("POST /api/communication/message — blocks SMS when school smsEnabled=false, delivers IN_APP", async () => {
    mockPrisma.student.findFirst.mockResolvedValue({
      id: 100,
      userId: 20,
      schoolId: 1,
      classId: 1,
      phone: "9876543210",
      fatherName: "Parent A",
      user: { id: 20, name: "Student A", email: "s@test.com", userCode: "STU1" },
      class: { id: 1, name: "10-A" },
      school: { id: 1, name: "Sunrise Academy", smsEnabled: false, smsLimit: 100, smsUsed: 0 }
    });

    const smsRes = await request(app)
      .post("/api/communication/message")
      .set("Cookie", mentorToken)
      .send({
        studentId: 100,
        communicationType: "SMS",
        communicationReason: "FEE_REMINDER",
        messageContent: "Dear parent, please pay pending tuition fee."
      });
    expect(smsRes.status).toBe(403);

    mockPrisma.notification.create.mockResolvedValue({ id: 88 });
    mockPrisma.parentCommunication.create.mockResolvedValue({ id: 12, status: "PENDING" });
    mockPrisma.parentCommunication.update.mockResolvedValue({
      id: 12,
      status: "DELIVERED",
      communicationType: "IN_APP",
      communicationReason: "FEE_REMINDER",
      parentPhone: "9876543210",
      student: { user: { name: "Student A", userCode: "STU1" }, class: { name: "10-A" } },
      sender: { name: "Mentor Rao", role: "teacher" }
    });

    const inAppRes = await request(app)
      .post("/api/communication/message")
      .set("Cookie", mentorToken)
      .send({
        studentId: 100,
        communicationType: "IN_APP",
        communicationReason: "FEE_REMINDER",
        messageContent: "Dear parent, please check your pending fee balance."
      });
    expect(inAppRes.status).toBe(201);
    expect(inAppRes.body.data.status).toBe("DELIVERED");
  });

  test("POST /api/calling/preview — verifies database facts without inventing values", async () => {
    mockPrisma.student.findFirst.mockResolvedValue({
      id: 100,
      schoolId: 1,
      classId: 1,
      phone: "9876543210",
      fatherName: "Parent A",
      user: { name: "Student A", userCode: "STU1" },
      class: { id: 1, name: "10-A" },
      school: { id: 1, name: "Sunrise Academy" }
    });
    mockPrisma.fee.findFirst.mockResolvedValue({
      id: 50,
      feeType: "Tuition",
      totalFee: 12000,
      paidAmount: 4000,
      pendingAmount: 8000,
      dueDate: new Date("2026-10-01"),
      paymentStatus: "PARTIAL"
    });

    const res = await request(app)
      .post("/api/calling/preview")
      .set("Cookie", mentorToken)
      .send({ studentId: 100, callReason: "FEE_PAYMENT_REMINDER" });

    expect(res.status).toBe(200);
    expect(res.body.data.verifiedFacts.pendingAmount).toBe(8000);
    expect(res.body.data.scriptPreview).toContain("8,000");
  });

  test("AI Call 3-Attempt Retry & Permanent Lock — locks after 3 NO_ANSWER attempts and blocks 4th retry", async () => {
    mockPrisma.student.findFirst.mockResolvedValue({
      id: 100,
      schoolId: 1,
      classId: 1,
      phone: "9876543888", // Ends with 888 -> simulated NO_ANSWER
      fatherName: "Parent Unreachable",
      user: { name: "Student A", userCode: "STU1" },
      class: { id: 1, name: "10-A" },
      school: { id: 1, name: "Sunrise Academy" }
    });
    mockPrisma.aICallRequest.findFirst.mockResolvedValueOnce(null); // no duplicate

    // Attempt 1
    mockPrisma.aICallRequest.create.mockResolvedValue({
      id: 200,
      schoolId: 1,
      studentId: 100,
      parentPhone: "9876543888",
      callReason: "CUSTOM",
      customReason: "Parent meeting schedule",
      attemptCount: 0,
      maxAttempts: 3,
      isLocked: false,
      requestStatus: "PENDING"
    });
    mockPrisma.aICallRequest.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.aICallRequest.findUnique.mockResolvedValueOnce({
      id: 200,
      schoolId: 1,
      studentId: 100,
      parentPhone: "9876543888",
      callReason: "CUSTOM",
      customReason: "Parent meeting schedule",
      attemptCount: 0,
      maxAttempts: 3,
      isLocked: false,
      verifiedContext: { studentName: "Student A", className: "10-A", schoolName: "Sunrise Academy", mentorName: "Mentor Rao", verifiedFacts: {} },
      student: { id: 100, isDeleted: false }
    });
    mockPrisma.aICallRequest.update.mockResolvedValueOnce({
      id: 200,
      attemptCount: 1,
      maxAttempts: 3,
      requestStatus: "SCHEDULED",
      isLocked: false,
      attempts: [{ attemptNumber: 1, callStatus: "NO_ANSWER", wasConnected: false }]
    });

    const createRes = await request(app)
      .post("/api/calling/request")
      .set("Cookie", mentorToken)
      .send({ studentId: 100, callReason: "CUSTOM", customReason: "Parent meeting schedule" });

    expect(createRes.status).toBe(201);
    expect(createRes.body.callRequest.attemptCount).toBe(1);
    expect(createRes.body.callRequest.requestStatus).toBe("SCHEDULED");
    expect(createRes.body.callRequest.isLocked).toBe(false);

    // Attempt 3 fails -> sets MAX_ATTEMPTS_REACHED + isLocked=true
    mockPrisma.aICallRequest.findUnique.mockResolvedValueOnce({
      id: 200,
      schoolId: 1,
      studentId: 100,
      parentPhone: "9876543888",
      callReason: "CUSTOM",
      customReason: "Parent meeting schedule",
      attemptCount: 2,
      maxAttempts: 3,
      isLocked: false,
      verifiedContext: { studentName: "Student A", className: "10-A", schoolName: "Sunrise Academy", mentorName: "Mentor Rao", verifiedFacts: {} },
      student: { id: 100, isDeleted: false }
    });
    mockPrisma.aICallRequest.update.mockResolvedValueOnce({
      id: 200,
      attemptCount: 3,
      maxAttempts: 3,
      requestStatus: "MAX_ATTEMPTS_REACHED",
      isLocked: true,
      nextRetryAt: null,
      attempts: [{ attemptNumber: 3, callStatus: "NO_ANSWER", wasConnected: false }]
    });

    const attempt3 = await callRequestService.executeCallAttempt(200);
    expect(attempt3.callRequest.requestStatus).toBe("MAX_ATTEMPTS_REACHED");
    expect(attempt3.callRequest.isLocked).toBe(true);
    expect(attempt3.callRequest.nextRetryAt).toBeNull();

    // Attempt 4 via manual retry endpoint MUST BE REJECTED
    mockPrisma.aICallRequest.findFirst.mockResolvedValueOnce({
      id: 200,
      schoolId: 1,
      attemptCount: 3,
      maxAttempts: 3,
      isLocked: true,
      requestStatus: "MAX_ATTEMPTS_REACHED",
      student: { classId: 1 }
    });
    const retry4Res = await request(app)
      .post("/api/calling/request/200/retry")
      .set("Cookie", mentorToken);
    expect(retry4Res.status).toBe(400);
    expect(retry4Res.body.message).toMatch(/permanently locked/i);
  });

  test("callingProvider handles external provider error honestly without faking COMPLETED", async () => {
    process.env.BLAND_AI_API_KEY = "test_bland_key_not_real";
    const axios = require("axios");
    jest.spyOn(axios, "post").mockRejectedValueOnce(new Error("Upstream 503"));

    const res = await callingProvider.dispatchCall({
      schoolId: 1,
      studentId: 100,
      parentPhone: "9876543210",
      callPurpose: "ABSENCE_NOTIFICATION",
      verifiedContext: { studentName: "Student A" }
    });

    expect(res.status).toBe("PROVIDER_ERROR");
    expect(res.wasConnected).toBe(false);
    expect(res.recordingUrl).toBeNull();
    axios.post.mockRestore();
    delete process.env.BLAND_AI_API_KEY;
  });

  describe("POST /api/calling/webhook — SEC-08 Signature, Replay & Idempotency", () => {
    const WEBHOOK_SECRET = "test-bland-webhook-secret-key";

    function signPayload(rawBody, secret = WEBHOOK_SECRET) {
      return crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
    }

    beforeEach(() => {
      process.env.BLAND_AI_WEBHOOK_SECRET = WEBHOOK_SECRET;
      process.env.WEBHOOK_TIMESTAMP_TOLERANCE_SEC = "300";
      resetWebhookReplayCache();
    });

    afterEach(() => {
      delete process.env.BLAND_AI_WEBHOOK_SECRET;
      delete process.env.WEBHOOK_TIMESTAMP_TOLERANCE_SEC;
    });

    test("1. Valid X-Webhook-Signature + fresh timestamp updates matching IN_PROGRESS attempt", async () => {
      const payload = {
        call_id: "call_valid_1",
        status: "COMPLETED",
        duration: 42,
        transcript: "Parent confirmed attendance update.",
        metadata: { schoolId: 1, studentId: 100 }
      };
      const raw = JSON.stringify(payload);
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = signPayload(raw);

      mockPrisma.aICallAttempt.findUnique.mockResolvedValue({
        id: 10,
        providerCallId: "call_valid_1",
        callStatus: "IN_PROGRESS",
        callRequest: { id: 200, schoolId: 1, studentId: 100, attemptCount: 1, maxAttempts: 3, isLocked: false, requestStatus: "IN_PROGRESS" }
      });
      mockPrisma.aICallAttempt.update.mockResolvedValue({ id: 10, callStatus: "COMPLETED" });
      mockPrisma.aICallRequest.update.mockResolvedValue({ id: 200, requestStatus: "COMPLETED" });

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig)
        .set("X-Webhook-Timestamp", ts)
        .send(raw);

      expect(res.status).toBe(200);
      expect(res.body.updated).toBe(true);
      expect(res.body.status).toBe("COMPLETED");
      expect(mockPrisma.aICallAttempt.update).toHaveBeenCalledTimes(1);
      expect(mockPrisma.aICallRequest.update).toHaveBeenCalledTimes(1);
    });

    test("2. Invalid signature is rejected (401) and never modifies call records", async () => {
      const raw = JSON.stringify({ call_id: "call_valid_1", status: "COMPLETED" });
      const wrongSig = signPayload(raw, "attacker-wrong-secret");

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", wrongSig)
        .send(raw);

      expect(res.status).toBe(401);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
      expect(mockPrisma.aICallRequest.update).not.toHaveBeenCalled();
      expect(mockPrisma.callRecord.update).not.toHaveBeenCalled();
    });

    test("3. Missing signature is rejected (401) with zero DB writes", async () => {
      const res = await request(app)
        .post("/api/calling/webhook")
        .send({ call_id: "call_valid_1", status: "COMPLETED" });

      expect(res.status).toBe(401);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
      expect(mockPrisma.callRecord.update).not.toHaveBeenCalled();
    });

    test("4. Modified request body after signing fails raw-body HMAC verification (401)", async () => {
      const originalRaw = JSON.stringify({ call_id: "call_valid_1", status: "NO_ANSWER" });
      const sigForOriginal = signPayload(originalRaw);
      const tamperedRaw = JSON.stringify({ call_id: "call_valid_1", status: "COMPLETED" });

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sigForOriginal)
        .send(tamperedRaw);

      expect(res.status).toBe(401);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
    });

    test("5. Expired timestamp outside tolerance is rejected (401)", async () => {
      const raw = JSON.stringify({ call_id: "call_valid_1", status: "COMPLETED" });
      const sig = signPayload(raw);
      const expiredTs = String(Math.floor(Date.now() / 1000) - 900); // 15m old > 300s window

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig)
        .set("X-Webhook-Timestamp", expiredTs)
        .send(raw);

      expect(res.status).toBe(401);
      expect(res.body.message).toMatch(/Expired/i);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
    });

    test("6. Replayed webhook event (exact same signature/timestamp) is rejected (409) without DB mutation", async () => {
      const raw = JSON.stringify({ call_id: "call_replay_1", status: "COMPLETED" });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = signPayload(raw);

      mockPrisma.aICallAttempt.findUnique.mockResolvedValue({
        id: 11,
        providerCallId: "call_replay_1",
        callStatus: "IN_PROGRESS",
        callRequest: { id: 201, schoolId: 1, studentId: 100, attemptCount: 1, maxAttempts: 3, isLocked: false, requestStatus: "IN_PROGRESS" }
      });

      const first = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig)
        .set("X-Webhook-Timestamp", ts)
        .send(raw);
      expect(first.status).toBe(200);

      const replay = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig)
        .set("X-Webhook-Timestamp", ts)
        .send(raw);
      expect(replay.status).toBe(409);
      expect(replay.body.replayed).toBe(true);
      expect(mockPrisma.aICallAttempt.update).toHaveBeenCalledTimes(1);
    });

    test("7. Unknown call ID returns ignored=true cleanly without updating any DB records", async () => {
      const raw = JSON.stringify({ call_id: "unknown_call_999", status: "COMPLETED" });
      const sig = signPayload(raw);

      mockPrisma.aICallAttempt.findUnique.mockResolvedValue(null);
      mockPrisma.callRecord.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig)
        .send(raw);

      expect(res.status).toBe(200);
      expect(res.body.ignored).toBe(true);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
      expect(mockPrisma.callRecord.update).not.toHaveBeenCalled();
    });

    test("8. Cross-school or unrelated call ID metadata mismatch is rejected (403)", async () => {
      const raw = JSON.stringify({
        call_id: "call_school_1",
        status: "COMPLETED",
        metadata: { schoolId: 2, studentId: 999 }
      });
      const sig = signPayload(raw);

      mockPrisma.aICallAttempt.findUnique.mockResolvedValue({
        id: 12,
        providerCallId: "call_school_1",
        callStatus: "IN_PROGRESS",
        callRequest: { id: 202, schoolId: 1, studentId: 100, attemptCount: 1, maxAttempts: 3, isLocked: false, requestStatus: "IN_PROGRESS" }
      });

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig)
        .send(raw);

      expect(res.status).toBe(403);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
      expect(mockPrisma.aICallRequest.update).not.toHaveBeenCalled();
    });

    test("9. Malformed webhook payload or unsupported status rejected (400)", async () => {
      const badJson = "{not-valid-json";
      const badJsonSig = signPayload(badJson);
      const resJson = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", badJsonSig)
        .send(badJson);
      expect(resJson.status).toBe(400);

      const badStatusRaw = JSON.stringify({ call_id: "call_1", status: "HACKED_STATUS" });
      const resStatus = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", signPayload(badStatusRaw))
        .send(badStatusRaw);
      expect(resStatus.status).toBe(400);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
    });

    test("10. Duplicate callback delivery (different timestamp/sig for already-finalized call) does not mutate record again", async () => {
      const payload = { call_id: "call_done_1", status: "NO_ANSWER" };
      const raw = JSON.stringify(payload);
      const ts2 = String(Math.floor(Date.now() / 1000) + 1);
      const sig2 = signPayload(raw);

      mockPrisma.aICallAttempt.findUnique.mockResolvedValue({
        id: 13,
        providerCallId: "call_done_1",
        callStatus: "COMPLETED",
        callRequest: { id: 203, schoolId: 1, studentId: 100, attemptCount: 1, maxAttempts: 3, isLocked: false, requestStatus: "COMPLETED" }
      });

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Webhook-Signature", sig2)
        .set("X-Webhook-Timestamp", ts2)
        .send(raw);

      expect(res.status).toBe(200);
      expect(res.body.duplicate).toBe(true);
      expect(res.body.ignored).toBe(true);
      expect(mockPrisma.aICallAttempt.update).not.toHaveBeenCalled();
      expect(mockPrisma.aICallRequest.update).not.toHaveBeenCalled();
    });
  });

  describe("Phase 5: Mentor-Controlled Absence & Fee Calling Validation", () => {
    const baseStudent = {
      id: 100,
      schoolId: 1,
      classId: 1,
      phone: "9876543210",
      fatherPhone: "9876543210",
      fatherName: "Parent A",
      user: { id: 20, name: "Student A", userCode: "STU1" },
      class: { id: 1, name: "10-A" },
      school: { id: 1, name: "Sunrise Academy", attendanceMode: "TWICE_DAILY" }
    };

    beforeEach(() => {
      mockPrisma.academicYear.findFirst.mockResolvedValue({ id: 9, schoolId: 1, name: "2026-2027", isCurrent: true });
      mockPrisma.student.findFirst.mockResolvedValue(baseStudent);
      mockPrisma.attendance.findMany.mockResolvedValue([]);
      mockPrisma.aICallRequest.findFirst.mockResolvedValue(null);
      mockPrisma.aICallRequest.findMany.mockResolvedValue([]);
    });

    test("Absence call: succeeds when student is genuinely ABSENT in selected AM session", async () => {
      mockPrisma.attendance.findFirst.mockResolvedValueOnce({
        id: 1,
        studentId: 100,
        date: new Date("2026-12-09T00:00:00.000Z"),
        period: "AM",
        status: "ABSENT",
        createdAt: new Date()
      });
      mockPrisma.attendance.findMany.mockResolvedValueOnce([{ status: "ABSENT" }]);

      const res = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "ABSENCE_NOTIFICATION", date: "2026-12-09", period: "AM" });

      expect(res.status).toBe(200);
      expect(res.body.data.verifiedFacts.todayStatus).toBe("ABSENT");
      expect(res.body.data.verifiedFacts.period).toBe("AM");
      expect(res.body.data.scriptPreview).toContain("AM");
      expect(res.body.data.scriptPreview).toContain("2026-12-09");
      expect(res.body.data.scriptPreview).not.toMatch(/\{\{[^}]+\}\}/);
      expect(res.body.data.scriptPreview).toContain("నమస్కారం Parent A గారు");
    });

    test("callingProvider sends Telugu request_data, first_sentence, language=te & analysis_schema to Bland AI", async () => {
      process.env.BLAND_AI_API_KEY = "test_bland_key_not_real";
      const axios = require("axios");
      const spy = jest.spyOn(axios, "post").mockResolvedValueOnce({ data: { call_id: "bland_tel_1" } });

      const dispatchRes = await callingProvider.dispatchCall({
        schoolId: 1,
        studentId: 100,
        parentPhone: "9876543210",
        callPurpose: "ABSENCE_NOTIFICATION",
        verifiedContext: {
          studentName: "Aarav",
          parentName: "Ramesh",
          className: "10-A",
          schoolName: "Green Valley School",
          mentorName: "Mentor Rao",
          verifiedFacts: { date: "2026-12-11", period: "AM", todayStatus: "ABSENT", presentCount: 18, totalSessions: 20, attendanceRate: 90 }
        }
      });

      expect(dispatchRes.providerCallId).toBe("bland_tel_1");
      expect(spy).toHaveBeenCalledTimes(1);
      const sentBody = spy.mock.calls[0][1];
      expect(sentBody.phone_number).toBe("+919876543210");
      expect(sentBody.language).toBe("te");
      expect(sentBody.wait_for_greeting).toBe(true);
      expect(sentBody.first_sentence).toContain("నమస్కారం Ramesh గారు");
      expect(sentBody.request_data).toEqual(expect.objectContaining({
        parent_name: "Ramesh",
        student_name: "Aarav",
        class_section: "10-A",
        school_name: "Green Valley School",
        date: "2026-12-11",
        period: "AM",
        class_teacher_name: "Mentor Rao"
      }));
      expect(sentBody.analysis_schema).toHaveProperty("absence_reason");
      expect(sentBody.analysis_schema).toHaveProperty("escalation_needed");
      expect(sentBody.task).not.toMatch(/\{\{[^}]+\}\}/);
      expect(sentBody.transfer_phone_number).toBeUndefined();

      spy.mockRestore();
      delete process.env.BLAND_AI_API_KEY;
    });

    test("Absence call: rejects PRESENT student (400) and PM session when only AM was absent", async () => {
      mockPrisma.attendance.findFirst.mockResolvedValueOnce({
        id: 2,
        studentId: 100,
        date: new Date("2026-12-09T00:00:00.000Z"),
        period: "PM",
        status: "PRESENT",
        createdAt: new Date()
      });
      mockPrisma.attendance.findMany.mockResolvedValueOnce([{ status: "PRESENT" }]);

      const res = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "ABSENCE_NOTIFICATION", date: "2026-12-09", period: "PM" });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/PRESENT/i);
    });

    test("Absence call: rejects missing attendance (NOT_MARKED) and EXCUSED leave", async () => {
      mockPrisma.attendance.findFirst.mockResolvedValueOnce(null);
      mockPrisma.attendance.findMany.mockResolvedValueOnce([]);
      const missingRes = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "ABSENCE_NOTIFICATION", date: "2026-12-09", period: "AM" });
      expect(missingRes.status).toBe(400);
      expect(missingRes.body.message).toMatch(/not marked/i);

      mockPrisma.attendance.findFirst.mockResolvedValueOnce({
        id: 3,
        studentId: 100,
        date: new Date("2026-12-09T00:00:00.000Z"),
        period: "AM",
        status: "EXCUSED",
        createdAt: new Date()
      });
      mockPrisma.attendance.findMany.mockResolvedValueOnce([]);
      const excusedRes = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "ABSENCE_NOTIFICATION", date: "2026-12-09", period: "AM" });
      expect(excusedRes.status).toBe(400);
      expect(excusedRes.body.message).toMatch(/EXCUSED/i);
    });

    test("Absence call: blocks duplicate active/existing absence call for same student, date & session", async () => {
      mockPrisma.attendance.findFirst.mockResolvedValueOnce({
        id: 1,
        studentId: 100,
        date: new Date("2026-12-09T00:00:00.000Z"),
        period: "AM",
        status: "ABSENT",
        createdAt: new Date()
      });
      mockPrisma.attendance.findMany.mockResolvedValueOnce([{ status: "ABSENT" }]);
      mockPrisma.aICallRequest.findMany.mockResolvedValueOnce([
        {
          id: 555,
          callReason: "ABSENCE_NOTIFICATION",
          requestStatus: "SCHEDULED",
          attemptCount: 1,
          verifiedContext: { verifiedFacts: { date: "2026-12-09", period: "AM" } }
        }
      ]);

      const dupRes = await request(app)
        .post("/api/calling/request")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "ABSENCE_NOTIFICATION", date: "2026-12-09", period: "AM" });

      expect(dupRes.status).toBe(200);
      expect(dupRes.body.isDuplicate).toBe(true);
      expect(mockPrisma.aICallRequest.create).not.toHaveBeenCalled();
    });

    test("Fee call: computes Applicable - Confirmed Paid - Approved Waivers; ignores PENDING & REVERSED payments", async () => {
      mockPrisma.fee.findMany.mockResolvedValueOnce([
        {
          id: 50,
          feeType: "Tuition",
          totalFee: 10000,
          paidAmount: 2000,
          pendingAmount: 8000,
          dueDate: new Date("2025-01-01T00:00:00.000Z"),
          payments: [
            { amount: 3000, status: "COMPLETED", isDeleted: false },
            { amount: 4000, status: "PENDING", isDeleted: false },
            { amount: 2500, status: "REVERSED", isDeleted: false }
          ],
          feeUpdateRequests: [
            { status: "APPROVED", requestType: "WAIVER", amount: 1500, academicYearId: 9 },
            { status: "PENDING", requestType: "DISCOUNT", amount: 2000, academicYearId: 9 }
          ],
          corrections: []
        }
      ]);

      const res = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "FEE_PAYMENT_REMINDER", academicYearId: 9 });

      expect(res.status).toBe(200);
      const vf = res.body.data.verifiedFacts;
      expect(vf.applicableTotalFee).toBe(10000);
      expect(vf.confirmedPaid).toBe(3000);
      expect(vf.approvedWaivers).toBe(1500);
      expect(vf.outstandingBalance).toBe(5500);
      expect(vf.isOverdue).toBe(true);
    });

    test("Fee call: blocks call when fees are fully paid or settled via approved waiver", async () => {
      mockPrisma.fee.findMany.mockResolvedValueOnce([
        {
          id: 51,
          feeType: "Tuition",
          totalFee: 5000,
          paidAmount: 4000,
          pendingAmount: 0,
          dueDate: new Date("2026-06-01T00:00:00.000Z"),
          payments: [{ amount: 4000, status: "COMPLETED", isDeleted: false }],
          feeUpdateRequests: [{ status: "APPROVED", requestType: "WAIVER", amount: 1000, academicYearId: 9 }],
          corrections: []
        }
      ]);

      const res = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "FEE_PAYMENT_REMINDER" });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/already fully paid/i);
    });

    test("Fee call: rejects mismatched academicYearId (400)", async () => {
      mockPrisma.academicYear.findFirst
        .mockResolvedValueOnce({ id: 9, schoolId: 1, name: "2026-2027", status: "ACTIVE" })
        .mockResolvedValueOnce(null);

      const res = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "FEE_PAYMENT_REMINDER", academicYearId: 999 });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/academic year/i);
    });

    test("Authorization & validation: rejects non-mentor/outside class (403) and invalid parent phone (400)", async () => {
      // Non-mentor teacher (neither auth nor assertMentorFeeAccess finds a classMentor assignment)
      mockPrisma.classMentor.findFirst.mockResolvedValue(null);
      const nonMentorRes = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "CUSTOM", customReason: "Check student progress" });
      expect(nonMentorRes.status).toBe(403);

      // Student outside mentor's assigned class (mentor owns classId: 1, student is in classId: 2)
      mockPrisma.student.findFirst.mockResolvedValueOnce({ ...baseStudent, classId: 2 });
      mockPrisma.classMentor.findFirst.mockImplementation(({ where }) =>
        where?.classId === 2 ? Promise.resolve(null) : Promise.resolve({ id: 1, classId: 1, teacherId: 5 })
      );
      const outsideClassRes = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "CUSTOM", customReason: "Outside class check" });
      expect(outsideClassRes.status).toBe(403);

      // Student role denied at route level (403)
      const studentToken = authCookie({ id: 20, role: "student", schoolId: 1 });
      const studentRoleRes = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", studentToken)
        .send({ studentId: 100, callReason: "CUSTOM", customReason: "Unauthorized role" });
      expect(studentRoleRes.status).toBe(403);

      // Invalid parent phone (restore mentor mock for classId: 1)
      mockPrisma.classMentor.findFirst.mockResolvedValue({ id: 1, classId: 1, teacherId: 5 });
      mockPrisma.student.findFirst
        .mockResolvedValueOnce({ id: 100, classId: 1, schoolId: 1 })
        .mockResolvedValueOnce({ ...baseStudent, phone: "123", fatherPhone: "12" });
      const badPhoneRes = await request(app)
        .post("/api/calling/preview")
        .set("Cookie", mentorToken)
        .send({ studentId: 100, callReason: "CUSTOM", customReason: "Valid reason text" });
      expect(badPhoneRes.status).toBe(400);
      expect(badPhoneRes.body.message).toMatch(/No valid verified parent phone/i);
    });

    test("GET /api/calling/analytics — SuperAdmin with schoolId=null returns global 200 without Prisma error; invalid schoolId=abc returns 400", async () => {
      const superAdminToken = authCookie({ id: 1, role: "superadmin", schoolId: null });
      mockPrisma.callRecord.findMany.mockResolvedValueOnce([]);
      mockPrisma.aICallRequest.findMany.mockResolvedValueOnce([]);

      const okRes = await request(app)
        .get("/api/calling/analytics")
        .set("Cookie", superAdminToken);

      expect(okRes.status).toBe(200);
      expect(okRes.body.success).toBe(true);
      expect(okRes.body.data.summary.totalCalls).toBe(0);
      expect(mockPrisma.callRecord.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} })
      );

      const scopedRes = await request(app)
        .get("/api/calling/analytics?schoolId=1")
        .set("Cookie", superAdminToken);
      expect(scopedRes.status).toBe(200);
      expect(mockPrisma.callRecord.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { schoolId: 1 } })
      );

      const badRes = await request(app)
        .get("/api/calling/analytics?schoolId=abc")
        .set("Cookie", superAdminToken);
      expect([400, 403]).toContain(badRes.status);
    });

    test("Edesy Voice Agent: dispatchCall sends agentId, E.164 phoneNumber, variables, Bearer & Idempotency-Key", async () => {
      process.env.EDESY_API_KEY = "edesy_test_token_not_real";
      process.env.EDESY_AGENT_ID = "75159";
      const axios = require("axios");
      const spy = jest.spyOn(axios, "post").mockResolvedValueOnce({ data: { callId: "edesy_call_501" } });

      const dispatchRes = await callingProvider.dispatchCall({
        schoolId: 1,
        studentId: 100,
        parentPhone: "9876543210",
        callPurpose: "ABSENCE_NOTIFICATION",
        verifiedContext: {
          studentName: "Aarav",
          parentName: "Ramesh",
          className: "10-A",
          schoolName: "Green Valley School",
          mentorName: "Mentor Rao",
          verifiedFacts: { date: "2026-12-11", period: "AM", todayStatus: "ABSENT" }
        },
        metadata: { callRequestId: 42, attemptNumber: 1 }
      });

      expect(dispatchRes.provider).toBe("EDESY_AI");
      expect(dispatchRes.providerCallId).toBe("edesy_call_501");
      expect(spy).toHaveBeenCalledTimes(1);
      const [url, sentBody, sentConfig] = spy.mock.calls[0];
      expect(url).toBe("https://voice-agent.edesy.in/api/v1/calls");
      expect(sentBody.agentId).toBe(75159);
      expect(sentBody.phoneNumber).toBe("+919876543210");
      expect(sentBody.variables).toEqual(expect.objectContaining({
        school_name: "Green Valley School",
        parent_name: "Ramesh",
        student_name: "Aarav",
        class_section: "10-A",
        date: "2026-12-11",
        class_teacher_name: "Mentor Rao"
      }));
      expect(sentConfig.headers.Authorization).toBe("Bearer edesy_test_token_not_real");
      expect(sentConfig.headers["Idempotency-Key"]).toBe("edumanage_req_42_att_1");

      spy.mockRestore();
      delete process.env.EDESY_API_KEY;
    });

    test("Edesy Webhook: verifies t=...,v1= & X-Edesy-Signature + saves transcript turns to AICallAttempt", async () => {
      resetWebhookReplayCache();
      process.env.EDESY_WEBHOOK_SECRET = "edesy_test_whsec_not_real";
      const ts = String(Math.floor(Date.now() / 1000));
      const payload = {
        event: "call.completed",
        data: {
          callId: "edesy_call_501",
          status: "completed",
          duration: 42,
          recordingUrl: "https://cdn.edesy.in/rec/501.mp3",
          transcript: [
            { role: "agent", content: "నమస్కారం Ramesh గారు" },
            { role: "parent", content: "ఆయనకు జ్వరం వచ్చింది" }
          ],
          summary: "Parent confirmed absence due to fever.",
          metadata: { school_id: "1", student_id: "100" }
        }
      };
      const raw = JSON.stringify(payload);
      const sigHex = crypto
        .createHmac("sha256", process.env.EDESY_WEBHOOK_SECRET)
        .update(`${ts}.${raw}`)
        .digest("hex");

      mockPrisma.aICallAttempt.findUnique.mockResolvedValueOnce({
        id: 77,
        providerCallId: "edesy_call_501",
        callStatus: "IN_PROGRESS",
        callRequest: { id: 300, schoolId: 1, studentId: 100, attemptCount: 1, maxAttempts: 3, isLocked: false, requestStatus: "IN_PROGRESS" }
      });

      const res = await request(app)
        .post("/api/calling/webhook")
        .set("Content-Type", "application/json")
        .set("X-Edesy-Signature", `sha256=${sigHex}`)
        .set("X-Edesy-Timestamp", ts)
        .send(raw);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.status).toBe("COMPLETED");
      expect(mockPrisma.aICallAttempt.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 77 },
          data: expect.objectContaining({
            callStatus: "COMPLETED",
            recordingUrl: "https://cdn.edesy.in/rec/501.mp3",
            transcript: "[agent]: నమస్కారం Ramesh గారు\n[parent]: ఆయనకు జ్వరం వచ్చింది",
            callSummary: "Parent confirmed absence due to fever."
          })
        })
      );
      delete process.env.EDESY_WEBHOOK_SECRET;
    });

    test("Edesy Fee Agent (Neha): formats Upcoming/Overdue variables, defaults to 75161 / EDESY_FEE_AGENT_ID, zero raw {{}} placeholders", async () => {
      process.env.EDESY_API_KEY = "edesy_test_token_not_real";
      process.env.EDESY_AGENT_ID = "75159";
      delete process.env.EDESY_FEE_AGENT_ID;
      const axios = require("axios");
      const spy = jest.spyOn(axios, "post").mockResolvedValueOnce({ data: { callId: "edesy_fee_901" } });

      const feePrompt = callingProvider.buildVerifiedTaskPrompt("FEE_PAYMENT_REMINDER", {
        studentName: "Aarav",
        parentName: "Ramesh",
        schoolName: "Sunrise Junior College",
        mentorName: "Mentor Rao",
        className: "12-B",
        verifiedFacts: {
          feeType: "Semester 2 Fee",
          applicableTotalFee: 30000,
          confirmedPaid: 8000,
          approvedWaivers: 0,
          outstandingBalance: 22000,
          dueDate: "2026-01-15T00:00:00.000Z",
          isOverdue: true
        }
      });

      expect(feePrompt).not.toMatch(/\{\{[^}]+\}\}/);
      expect(feePrompt).toContain("నేహా మాట్లాడుతున్నాను");
      expect(feePrompt).toContain("22,000 రూపాయలు");
      expect(feePrompt).toContain("Overdue");

      await callingProvider.dispatchCall({
        schoolId: 1,
        studentId: 100,
        parentPhone: "9876543210",
        callPurpose: "FEE_PAYMENT_REMINDER",
        verifiedContext: {
          studentName: "Aarav",
          parentName: "Ramesh",
          schoolName: "Sunrise Junior College",
          mentorName: "Mentor Rao",
          className: "12-B",
          verifiedFacts: {
            feeType: "Semester 2 Fee",
            applicableTotalFee: 30000,
            confirmedPaid: 8000,
            approvedWaivers: 0,
            outstandingBalance: 22000,
            dueDate: "2026-12-30T00:00:00.000Z",
            isOverdue: false
          }
        }
      });

      const [, sentBody] = spy.mock.calls[0];
      expect(sentBody.agentId).toBe(75161);
      expect(sentBody.variables).toEqual(expect.objectContaining({
        college_name: "Sunrise Junior College",
        parent_name: "Ramesh",
        student_name: "Aarav",
        fee_term: "Semester 2 Fee",
        amount_due: "22,000 రూపాయలు",
        due_date: "2026-12-30",
        payment_status: "Upcoming"
      }));

      spy.mockRestore();
      delete process.env.EDESY_API_KEY;
      delete process.env.EDESY_FEE_AGENT_ID;
    });
  });
});
