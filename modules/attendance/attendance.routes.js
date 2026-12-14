const express = require("express");
const router = express.Router();

const controller = require("./attendance.controller");
const auth = require("../../middlewares/auth");
const role = require("../../middlewares/role");
const featureGuard = require("../../middlewares/featureGuard");

// Teacher marks attendance (Requires ATTENDANCE feature)
router.post(
  "/mark",
  auth,
  role(["teacher"]),
  featureGuard("ATTENDANCE"),
  controller.markAttendance
);

// GET /api/attendance/today?classId= — today's attendance (teacher/principal view)
router.get(
  "/today",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("ATTENDANCE"),
  controller.getTodayAttendance
);

// GET /api/attendance/class/:classId?date=&period= — class attendance for a date
router.get(
  "/class/:classId",
  auth,
  role(["teacher", "principal", "superadmin"]),
  featureGuard("ATTENDANCE"),
  controller.getClassAttendance
);

// GET /api/attendance/student/:studentId?from=&to= — student attendance history
router.get(
  "/student/:studentId",
  auth,
  role(["teacher", "principal", "student", "superadmin"]),
  featureGuard("ATTENDANCE"),
  controller.getStudentAttendance
);

// GET /api/attendance/reports?classId=&from=&to=&status= — attendance summary report
router.get(
  "/reports",
  auth,
  role(["principal", "superadmin"]),
  featureGuard("ATTENDANCE"),
  controller.getAttendanceReports
);

// GET /api/attendance/call-queue?date=&status= — principal absentee call queue
router.get(
  "/call-queue",
  auth,
  role(["principal", "superadmin"]),
  featureGuard("ATTENDANCE"),
  controller.getCallQueue
);

// PATCH /api/attendance/call-queue/:id — update call outcome
router.patch(
  "/call-queue/:id",
  auth,
  role(["principal", "superadmin"]),
  featureGuard("ATTENDANCE"),
  controller.updateCallQueueEntry
);

module.exports = router;