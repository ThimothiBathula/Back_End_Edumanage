const service = require("./communication.service");

exports.getTemplates = async (req, res, next) => {
  try {
    const { studentId, reason } = req.query;
    if (!studentId) return res.status(400).json({ success: false, message: "studentId is required" });
    const data = await service.getVerifiedTemplates(req.user, studentId, reason);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

exports.getContacts = async (req, res, next) => {
  try {
    const data = await service.getVerifiedContacts(req.user, req.params.studentId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

exports.sendMessage = async (req, res, next) => {
  try {
    const data = await service.sendParentMessage(req.user, req.body);
    res.status(201).json({ success: true, message: "Message processed", data });
  } catch (err) {
    next(err);
  }
};

exports.getStudentMessages = async (req, res, next) => {
  try {
    const data = await service.getStudentMessages(req.user, req.params.studentId, req.query);
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    next(err);
  }
};

exports.getClassMessages = async (req, res, next) => {
  try {
    const data = await service.getClassMessages(req.user, req.params.classId, req.query);
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    next(err);
  }
};

exports.getSchoolMessages = async (req, res, next) => {
  try {
    const data = await service.getSchoolMessages(req.user, req.query);
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    next(err);
  }
};
