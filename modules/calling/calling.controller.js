/**
 * AI Calling Controller
 */

const callingService = require("./calling.service");
const callRequestService = require("./callRequest.service");

// Trigger a single call
exports.triggerSingleCall = async (req, res, next) => {
  try {
    const { studentId, callPurpose, metadata } = req.body;
    const schoolId = req.user.role === "superadmin" && req.body.schoolId ? Number(req.body.schoolId) : req.user.schoolId;

    if (!schoolId) {
      return res.status(400).json({ success: false, message: "schoolId is required." });
    }
    if (!studentId || !callPurpose) {
      return res.status(400).json({ success: false, message: "studentId and callPurpose are required." });
    }

    const result = await callingService.initiateCall({
      schoolId,
      studentId: Number(studentId),
      callPurpose,
      metadata: metadata || {},
      initiatedByUserId: req.user.id
    });

    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

// Batch trigger absence calls
exports.triggerAbsenceCalls = async (req, res, next) => {
  try {
    const { classId, date } = req.body;
    const schoolId = req.user.role === "superadmin" && req.body.schoolId ? Number(req.body.schoolId) : req.user.schoolId;

    if (!schoolId) {
      return res.status(400).json({ success: false, message: "schoolId is required." });
    }

    const result = await callingService.triggerAbsenceCallsForClass({
      schoolId,
      classId: classId ? Number(classId) : null,
      date: date ? new Date(date) : new Date(),
      triggeredByUserId: req.user.id
    });

    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

// Batch trigger fee reminder calls
exports.triggerFeeReminderCalls = async (req, res, next) => {
  try {
    const { classId } = req.body;
    const schoolId = req.user.role === "superadmin" && req.body.schoolId ? Number(req.body.schoolId) : req.user.schoolId;

    if (!schoolId) {
      return res.status(400).json({ success: false, message: "schoolId is required." });
    }

    const result = await callingService.triggerFeeReminderCalls({
      schoolId,
      classId: classId ? Number(classId) : null,
      triggeredByUserId: req.user.id
    });

    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

// Webhook endpoint for external telephony events
exports.handleWebhook = async (req, res) => {
  try {
    const result = await callingService.handleCallWebhook(req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error("[CallingController Webhook Error]", err.message);
    const status = err.status || 400;
    res.status(status).json({ success: false, message: err.message, error: err.message });
  }
};

// Mentor Communication Dashboard
exports.getMentorDashboard = async (req, res, next) => {
  try {
    const schoolId = req.user.schoolId;
    const result = await callingService.getMentorCommunicationDashboard(req.user.id, schoolId);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

// School-level Call Analytics (Super Admin can query global or ?schoolId=)
exports.getSchoolAnalytics = async (req, res, next) => {
  try {
    let schoolId;
    if (req.user.role === "superadmin") {
      if (req.query.schoolId !== undefined && req.query.schoolId !== "") {
        schoolId = Number(req.query.schoolId);
        if (!Number.isInteger(schoolId) || schoolId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid schoolId query parameter." });
        }
      } else {
        schoolId = null;
      }
    } else {
      schoolId = req.user.schoolId;
      if (!schoolId) {
        return res.status(401).json({ success: false, message: "Unauthorized: School context required." });
      }
    }

    const { startDate, endDate, mentorId, purpose } = req.query;

    const result = await callingService.getSchoolCallAnalytics(schoolId, {
      startDate,
      endDate,
      mentorId,
      purpose
    });

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

// Super Admin Cross-School Usage
exports.getSuperAdminUsage = async (req, res, next) => {
  try {
    const { startDate, endDate, schoolId } = req.query;
    const result = await callingService.getSuperAdminCallUsage({
      startDate,
      endDate,
      schoolId
    });

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

// Student Call History
exports.getStudentHistory = async (req, res, next) => {
  try {
    const { id } = req.params;
    const schoolId = req.user.role === "superadmin" && req.query.schoolId ? Number(req.query.schoolId) : req.user.schoolId;
    if (!schoolId) {
      return res.status(400).json({ success: false, message: "schoolId is required." });
    }

    const result = await callingService.getStudentCallHistory(Number(id), schoolId, req.user);
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// AI CALL REQUEST & 3-ATTEMPT RETRY CONTROLLERS
// ─────────────────────────────────────────────────────────────────────────────

exports.previewCall = async (req, res, next) => {
  try {
    const data = await callRequestService.previewCallDetails(req.user, req.body);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

exports.createCallRequest = async (req, res, next) => {
  try {
    const result = await callRequestService.createAICallRequest(req.user, req.body);
    res.status(result.isDuplicate ? 200 : 201).json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

exports.getClassCallRequests = async (req, res, next) => {
  try {
    const data = await callRequestService.getClassCallRequests(req.user, req.params.classId, req.query);
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    next(err);
  }
};

exports.getStudentCallRequests = async (req, res, next) => {
  try {
    const data = await callRequestService.getStudentCallRequests(req.user, req.params.studentId);
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    next(err);
  }
};

exports.getCallRequestById = async (req, res, next) => {
  try {
    const data = await callRequestService.getCallRequestById(req.user, req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

exports.manualRetryCallRequest = async (req, res, next) => {
  try {
    const result = await callRequestService.manualRetryCallRequest(req.params.id, req.user);
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

exports.cancelCallRequest = async (req, res, next) => {
  try {
    const data = await callRequestService.cancelCallRequest(req.params.id, req.user);
    res.json({ success: true, message: "Call request cancelled", data });
  } catch (err) {
    next(err);
  }
};
