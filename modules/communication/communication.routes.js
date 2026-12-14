const express = require("express");
const router = express.Router();
const controller = require("./communication.controller");
const auth = require("../../middlewares/auth");
const role = require("../../middlewares/role");
const featureGuard = require("../../middlewares/featureGuard");

// Verified message templates from database
router.get(
  "/templates",
  auth,
  role(["teacher", "principal"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_PARENT_COMMUNICATION"),
  controller.getTemplates
);

// Verified parent contacts for student
router.get(
  "/contacts/:studentId",
  auth,
  role(["teacher", "principal"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_PARENT_COMMUNICATION"),
  controller.getContacts
);

// Send message to verified parent contact
router.post(
  "/message",
  auth,
  role(["teacher", "principal"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_PARENT_COMMUNICATION"),
  controller.sendMessage
);

// Student message history
router.get(
  "/student/:studentId",
  auth,
  role(["teacher", "principal"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_PARENT_COMMUNICATION"),
  controller.getStudentMessages
);

// Class message history
router.get(
  "/class/:classId",
  auth,
  role(["teacher", "principal"]),
  featureGuard("CLASS_MENTOR"),
  featureGuard("MENTOR_PARENT_COMMUNICATION"),
  controller.getClassMessages
);

// Principal school-wide message history
router.get(
  "/school",
  auth,
  role(["principal"]),
  controller.getSchoolMessages
);

module.exports = router;
