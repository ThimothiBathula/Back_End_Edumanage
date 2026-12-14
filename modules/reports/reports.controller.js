const service = require("./reports.service");

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

exports.attendanceReport = async (req, res) => {
  try {
    const studentId = parsePositiveInt(req.query.studentId);
    if (!studentId) {
      return res.status(400).json({ message: "Valid positive studentId is required" });
    }

    const result = await service.getAttendanceReport(studentId, req.user, req.query.schoolId);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

exports.topStudents = async (req, res) => {
  try {
    const result = await service.getTopStudents(req.user, req.query.schoolId);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

exports.studentMarksReport = async (req, res) => {
  try {
    const studentId = parsePositiveInt(req.query.studentId);
    if (!studentId) {
      return res.status(400).json({ message: "Valid positive studentId is required" });
    }

    const result = await service.getStudentMarksReport(studentId, req.user, req.query.schoolId);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};