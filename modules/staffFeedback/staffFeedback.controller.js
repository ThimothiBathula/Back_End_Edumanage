const service = require("./staffFeedback.service");
const Joi = require("joi");

const createSchema = Joi.object({
  toTeacherId:    Joi.number().integer().positive().required(),
  feedbackType:   Joi.string().valid("PRINCIPAL_TO_MENTOR", "PRINCIPAL_TO_SUBJECT_TEACHER").required(),
  category:       Joi.string().min(2).max(60).required(),
  description:    Joi.string().min(10).max(2000).required(),
  rating:         Joi.number().integer().min(1).max(5).optional().allow(null),
  classId:        Joi.number().integer().positive().optional().allow(null),
  subjectId:      Joi.number().integer().positive().optional().allow(null),
  academicYearId: Joi.number().integer().positive().optional().allow(null),
});

exports.createStaffFeedback = async (req, res, next) => {
  try {
    const { error, value } = createSchema.validate(req.body, { abortEarly: false });
    if (error) return res.status(400).json({ message: error.details.map(d => d.message).join(", ") });
    const result = await service.createStaffFeedback(req.user, value);
    res.status(201).json({ message: "Staff feedback submitted successfully", data: result });
  } catch (err) { next(err); }
};

exports.getPrincipalFeedback = async (req, res, next) => {
  try {
    const { feedbackType, toTeacherId, academicYearId } = req.query;
    const result = await service.getPrincipalFeedback(req.user, { feedbackType, toTeacherId, academicYearId });
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};

exports.getMentorFeedback = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { academicYearId } = req.query;
    const result = await service.getMentorFeedback(req.user, id, { academicYearId });
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};

exports.getTeacherFeedback = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { academicYearId } = req.query;
    const result = await service.getTeacherFeedback(req.user, id, { academicYearId });
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};

exports.getMyReceivedFeedback = async (req, res, next) => {
  try {
    const result = await service.getMyReceivedFeedback(req.user);
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};

exports.updateStaffFeedback = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await service.updateStaffFeedback(req.user, id, req.body);
    res.status(200).json({ message: "Feedback updated", data: result });
  } catch (err) { next(err); }
};

exports.getCategories = async (req, res, next) => {
  try {
    const result = service.getCategories();
    res.status(200).json({ data: result });
  } catch (err) { next(err); }
};
