const service = require("./attendance.service");
const { markAttendanceSchema } = require("./attendance.validation");

exports.markAttendance = async (req, res) => {
  try {
    const { error } = markAttendanceSchema.validate(req.body);

    if (error) {
      return res.status(400).json({
        message: error.details[0].message
      });
    }

    await service.markAttendance(req.body.records, req.user);

    res.json({ message: "Attendance marked successfully" });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getTodayAttendance = async (req, res) => {
  try {
    const classId = req.query.classId || req.query.class || null;
    const data = await service.getTodayAttendance(classId, req.user);
    res.json(data);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/attendance/class/:classId?date=&period=
exports.getClassAttendance = async (req, res) => {
  try {
    const { classId } = req.params;
    const { date, period } = req.query;
    const data = await service.getClassAttendance(Number(classId), req.user, { date, period });
    res.json({ data, count: data.length });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ message: err.message });
  }
};

// GET /api/attendance/student/:studentId?from=&to=
exports.getStudentAttendance = async (req, res) => {
  try {
    const { studentId } = req.params;
    const { from, to } = req.query;
    const data = await service.getStudentAttendance(Number(studentId), req.user, { from, to });
    res.json({ data, count: data.length });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ message: err.message });
  }
};

// GET /api/attendance/reports?classId=&from=&to=&status=
exports.getAttendanceReports = async (req, res) => {
  try {
    const data = await service.getAttendanceReports(req.user, req.query);
    res.json({ data });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({ message: err.message });
  }
};

// GET /api/attendance/call-queue?date=&status=
exports.getCallQueue = async (req, res) => {
  try {
    const { date, status } = req.query;
    const data = await service.getCallQueue(req.user.schoolId, date || new Date().toISOString(), status);
    res.json({ data, count: data.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PATCH /api/attendance/call-queue/:id
exports.updateCallQueueEntry = async (req, res) => {
  try {
    const { callOutcome, notes } = req.body;
    const data = await service.updateCallQueueEntry(req.params.id, callOutcome, notes, req.user.schoolId);
    res.json({ message: "Call outcome logged", data });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};