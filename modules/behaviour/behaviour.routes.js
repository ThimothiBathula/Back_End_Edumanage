const express = require("express");
const router = express.Router();
const controller = require("./behaviour.controller");
const auth = require("../../middlewares/auth");
const role = require("../../middlewares/role");
const featureGuard = require("../../middlewares/featureGuard");

// All behaviour routes require CLASS_MENTOR feature + MENTOR_DASHBOARD
// (Behaviour management is a Class Mentor feature)

// POST /api/behaviour — Create a behaviour observation
router.post(
  "/",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("CLASS_MENTOR"),
  controller.createBehaviour
);

// GET /api/behaviour/class/:classId — Get behaviour for a class
router.get(
  "/class/:classId",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("CLASS_MENTOR"),
  controller.getClassBehaviour
);

// GET /api/behaviour/student/:studentId — Get behaviour history for a student
router.get(
  "/student/:studentId",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("CLASS_MENTOR"),
  controller.getStudentBehaviour
);

// PUT /api/behaviour/:id — Update a behaviour observation
router.put(
  "/:id",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("CLASS_MENTOR"),
  controller.updateBehaviour
);

// DELETE /api/behaviour/:id — Soft delete a behaviour observation
router.delete(
  "/:id",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("CLASS_MENTOR"),
  controller.deleteBehaviour
);

module.exports = router;
