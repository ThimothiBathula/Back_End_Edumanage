const service = require("./fee.service");
const xlsx = require("xlsx");

exports.bulkUpload = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }

    const effectiveSchoolId =
      req.user.role === "superadmin" && req.body?.schoolId
        ? Number(req.body.schoolId)
        : req.user.schoolId;

    if (!effectiveSchoolId) {
      return res.status(400).json({ message: "Target schoolId is required for bulk fee upload" });
    }

    const results = await service.bulkUpload(req.file, { ...req.user, schoolId: effectiveSchoolId });

    return res.status(200).json({
      message: "Bulk upload completed",
      results
    });

  } catch (err) {
    return res.status(500).json({
      message: err.message || "Bulk upload failed"
    });
  }
};

exports.updatePayment = async (req, res) => {
  try {
    // console.log(req.body)
    const { feeId, amount, remarks, paymentMode, utrNumber } = req.body;

    if (!feeId || !amount || !paymentMode) {
      return res.status(400).json({
        message: "Fee ID, payment amount, and payment mode are required"
      });
    }

    const updatedFee = await service.updatePayment(
      Number(feeId),
      { amount: Number(amount), remarks, paymentMode, utrNumber },
      req.user
    );

    return res.status(200).json({
      message: "Payment updated successfully",
      fee: updatedFee
    });

  } catch (err) {
    return res.status(400).json({
      message: err.message || "Failed to update payment"
    });
  }
};

exports.getAllFees = async (req, res) => {
  try {

    const filters = {
      classId: req.query.classId,
      status: req.query.status,
      feeType: req.query.feeType,
      minAmount: req.query.minAmount,
      maxAmount: req.query.maxAmount,
      page: req.query.page,
      limit: req.query.limit
    };

    let targetSchoolId;

    if (req.user.role === "superadmin") {

      if (!req.query.schoolId) {
        return res.status(400).json({
          message: "schoolId is required for superadmin"
        });
      }

      targetSchoolId = Number(req.query.schoolId);

    } else {
      targetSchoolId = req.user.schoolId;
    }

    const data = await service.getAllFees(targetSchoolId, filters);

    return res.status(200).json(data);

  } catch (err) {
    return res.status(500).json({
      message: err.message || "Failed to fetch fees"
    });
  }
};

const { exportFeesWorkbook } = require("../reports/excelExport.service");
const { sendWorkbookResponse } = require("../../utils/excelHelper");

exports.exportFees = async (req, res) => {
  try {
    let targetSchoolId;

    if (req.user.role === "superadmin") {
      if (!req.query.schoolId) {
        return res.status(400).json({ message: "schoolId is required" });
      }
      targetSchoolId = Number(req.query.schoolId);
    } else {
      targetSchoolId = req.user.schoolId;
    }

    const { buffer } = await exportFeesWorkbook({
      schoolId: targetSchoolId,
      query: req.query
    });

    return sendWorkbookResponse(res, buffer, "Fees_Report.xlsx");
  } catch (err) {
    return res.status(err.status || 500).json({
      message: err.message || "Failed to export fees"
    });
  }
};
exports.getMyFees = async (req, res) => {
  try {

    const fees = await service.getMyFees(req.user);

    return res.status(200).json(fees);

  } catch (err) {
    return res.status(500).json({
      message: err.message || "Failed to fetch student fees"
    });
  }
};

exports.assignFee = async (req, res) => {
  try {
    const result = await service.assignFee(req.body, req.user);
    return res.status(200).json({
      message: "Fee assigned successfully",
      result
    });

  } catch (err) {
    return res.status(400).json({
      message: err.message
    });
  }
};

exports.getReceipt = async (req, res) => {
  try {
    const { paymentId } = req.params;

    if (!paymentId) {
      return res.status(400).json({ message: "Payment ID is required" });
    }

    const receipt = await service.getReceipt(paymentId, req.user);
    return res.status(200).json(receipt);
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// MENTOR FEE MANAGEMENT & PRINCIPAL MONITORING CONTROLLERS
// ─────────────────────────────────────────────────────────────────────────────

exports.getMentorClassFees = async (req, res) => {
  try {
    const data = await service.getMentorClassFees(req.params.classId, req.user);
    return res.status(200).json({ success: true, ...data });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

exports.getMentorStudentFeeDetail = async (req, res) => {
  try {
    const data = await service.getMentorStudentFeeDetail(req.params.studentId, req.user);
    return res.status(200).json({ success: true, ...data });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

exports.assignMentorFee = async (req, res) => {
  try {
    const result = await service.assignMentorFee(req.body, req.user);
    return res.status(201).json({ success: true, message: "Fee assigned successfully", result });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

exports.recordMentorPayment = async (req, res) => {
  try {
    const { feeId, amount, paymentMode, utrNumber, remarks } = req.body;
    if (!feeId || !amount || !paymentMode) {
      return res.status(400).json({ success: false, message: "feeId, amount, and paymentMode are required" });
    }
    const updatedFee = await service.recordMentorPayment(
      Number(feeId),
      { amount: Number(amount), paymentMode, utrNumber, remarks },
      req.user
    );
    return res.status(200).json({ success: true, message: "Fee payment recorded successfully", fee: updatedFee });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

exports.updateFeeDueDate = async (req, res) => {
  try {
    const { feeId } = req.params;
    const { dueDate } = req.body;
    if (!dueDate) {
      return res.status(400).json({ success: false, message: "dueDate is required" });
    }
    const updatedFee = await service.updateFeeDueDate(feeId, dueDate, req.user);
    return res.status(200).json({ success: true, message: "Due date updated", fee: updatedFee });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

exports.getMentorOverdueFees = async (req, res) => {
  try {
    const data = await service.getMentorOverdueFees(req.query.classId, req.user);
    return res.status(200).json({ success: true, count: data.length, overdueFees: data });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

exports.getPrincipalFeeMonitoringReport = async (req, res) => {
  try {
    const data = await service.getPrincipalFeeMonitoringReport(req.user, { classId: req.query.classId });
    return res.status(200).json({ success: true, ...data });
  } catch (err) {
    return res.status(err.status || 400).json({ success: false, message: err.message });
  }
};
