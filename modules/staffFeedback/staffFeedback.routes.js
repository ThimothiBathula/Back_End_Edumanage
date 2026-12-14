const express = require("express");
const router = express.Router();
const controller = require("./staffFeedback.controller");
const auth = require("../../middlewares/auth");
const role = require("../../middlewares/role");

// GET /api/staff-feedback/categories — Public metadata
router.get("/categories", auth, role(["principal", "teacher", "superadmin"]), controller.getCategories);

// POST /api/staff-feedback — Principal creates feedback
router.post("/", auth, role(["principal", "superadmin"]), controller.createStaffFeedback);

// GET /api/staff-feedback — Principal views all feedback given
router.get("/", auth, role(["principal", "superadmin"]), controller.getPrincipalFeedback);

// GET /api/staff-feedback/my-feedback — Teacher views feedback received about them
router.get("/my-feedback", auth, role(["teacher"]), controller.getMyReceivedFeedback);

// GET /api/staff-feedback/mentor/:id — Feedback about a specific mentor
router.get("/mentor/:id", auth, role(["principal", "superadmin"]), controller.getMentorFeedback);

// GET /api/staff-feedback/teacher/:id — Feedback about a subject teacher
router.get("/teacher/:id", auth, role(["principal", "superadmin"]), controller.getTeacherFeedback);

// PUT /api/staff-feedback/:id — Update feedback
router.put("/:id", auth, role(["principal", "superadmin"]), controller.updateStaffFeedback);

module.exports = router;
