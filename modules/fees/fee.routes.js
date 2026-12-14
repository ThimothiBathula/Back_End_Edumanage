const express = require("express");
const router = express.Router();
const auth = require("../../middlewares/auth");
const role = require("../../middlewares/role");
const featureGuard = require("../../middlewares/featureGuard");
const controller = require("./fee.controller");
const uploadExcel = require("../../middlewares/uploadExcel");

// ─── PRINCIPAL / ACCOUNTANT ROUTES ──────────────────────────────────────────

// Bulk upload fees (Excel/CSV — validated via uploadExcel 5MB + MIME filter, strictly superadmin only)
router.post("/bulk-upload", auth, role(["superadmin"]), uploadExcel.single("file"), controller.bulkUpload);

// Update a payment manually
router.post("/update-payment", auth, role(["principal", "accountant"]), controller.updatePayment);

// Assign fee to class or student
router.post("/assign", auth, role(["principal", "accountant"]), controller.assignFee);

// Get all fees (with filters for analytics)
router.get("/", auth, role(["principal", "accountant", "superadmin"]), controller.getAllFees);

// Export fees report
router.get("/export", auth, role(["principal", "accountant", "superadmin"]), controller.exportFees);

// Principal fee monitoring report (collections, mentor breakdown, reminders, AI calls)
router.get("/principal/monitoring", auth, role(["principal", "accountant"]), controller.getPrincipalFeeMonitoringReport);

// ─── CLASS MENTOR FEE MANAGEMENT ROUTES ─────────────────────────────────────
// Mentors can only manage fee records for students in their assigned class (verified via ClassMentor)

router.get(
  "/mentor/class/:classId",
  auth,
  role(["teacher", "principal", "accountant"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_FEE_VISIBILITY"),
  controller.getMentorClassFees
);

router.get(
  "/mentor/student/:studentId",
  auth,
  role(["teacher", "principal", "accountant"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_FEE_VISIBILITY"),
  controller.getMentorStudentFeeDetail
);

router.get(
  "/mentor/overdue",
  auth,
  role(["teacher", "principal", "accountant"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_FEE_VISIBILITY"),
  controller.getMentorOverdueFees
);

router.post(
  "/mentor/assign",
  auth,
  role(["teacher", "principal", "accountant"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_FEE_VISIBILITY"),
  controller.assignMentorFee
);

router.post(
  "/mentor/payment",
  auth,
  role(["teacher", "principal", "accountant"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_FEE_VISIBILITY"),
  controller.recordMentorPayment
);

router.patch(
  "/mentor/:feeId/due-date",
  auth,
  role(["teacher", "principal", "accountant"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_FEE_VISIBILITY"),
  controller.updateFeeDueDate
);

// ─── STUDENT / PARENT ROUTES ────────────────────────────────────────────────

// Get own fee summary
router.get("/my-fees", auth, role(["student"]), controller.getMyFees);

// Download/View receipt
router.get("/receipt/:paymentId", auth, role(["student", "principal", "accountant", "teacher"]), controller.getReceipt);

module.exports = router;
