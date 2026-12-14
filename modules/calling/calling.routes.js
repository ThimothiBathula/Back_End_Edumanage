const express = require("express");
const router = express.Router();
const controller = require("./calling.controller");
const auth = require("../../middlewares/auth");
const role = require("../../middlewares/role");
const featureGuard = require("../../middlewares/featureGuard");
const verifyCallingWebhook = require("../../middlewares/verifyCallingWebhook");

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC / WEBHOOK ROUTES (External telephony providers — HMAC authenticated)
// ─────────────────────────────────────────────────────────────────────────────
router.post("/webhook", verifyCallingWebhook, controller.handleWebhook);

// ─────────────────────────────────────────────────────────────────────────────
// MENTOR & CALL TRIGGER ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// Single call trigger (absentee, fee reminder, followup)
router.post(
  "/trigger/single",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.triggerSingleCall
);

// Batch trigger absence calls
router.post(
  "/trigger/absence",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("AI_ABSENCE_CALLING"),
  controller.triggerAbsenceCalls
);

// Batch trigger fee reminder calls
router.post(
  "/trigger/fee-reminder",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("AI_FEE_REMINDER_CALLING"),
  controller.triggerFeeReminderCalls
);

// Mentor parent communication dashboard
router.get(
  "/mentor/dashboard",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("MENTOR_PARENT_COMMUNICATION"),
  controller.getMentorDashboard
);

// Student call communication history
router.get(
  "/student/:id/history",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.getStudentHistory
);

// ─────────────────────────────────────────────────────────────────────────────
// AI CALL REQUEST & 3-ATTEMPT RETRY LIFECYCLE ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// Preview verified DB call context & AI script before initiating
router.post(
  "/preview",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.previewCall
);

// Create a new AI call request (executes Attempt 1 immediately when within calling window)
router.post(
  "/request",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.createCallRequest
);

// Class call requests (with attempt logs & lock statuses)
router.get(
  "/request/class/:classId",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.getClassCallRequests
);

// Student call requests
router.get(
  "/request/student/:studentId",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.getStudentCallRequests
);

// Single call request with attempts
router.get(
  "/request/:id",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.getCallRequestById
);

// Explicit retry (rejected if locked or max 3 attempts reached)
router.post(
  "/request/:id/retry",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.manualRetryCallRequest
);

// Cancel pending/scheduled call request
router.post(
  "/request/:id/cancel",
  auth,
  role(["teacher", "principal"]),
  featureGuard("AI_PARENT_CALLING"),
  controller.cancelCallRequest
);

// ─────────────────────────────────────────────────────────────────────────────
// ANALYTICS ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// School-level call analytics & trend charts
router.get(
  "/analytics",
  auth,
  role(["principal", "superadmin"]),
  featureGuard("CALL_ANALYTICS"),
  controller.getSchoolAnalytics
);

// Super Admin multi-school call usage & accounting
router.get(
  "/superadmin-usage",
  auth,
  role(["superadmin"]),
  controller.getSuperAdminUsage
);

module.exports = router;
