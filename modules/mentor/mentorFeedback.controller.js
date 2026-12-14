const service = require("./mentorFeedback.service");
const Joi = require("joi");

const createSchema = Joi.object({
  studentId:      Joi.number().integer().positive().required(),
  classId:        Joi.number().integer().positive().required(),
  feedbackType:   Joi.string().valid("ACADEMIC", "ATTENDANCE", "BEHAVIOUR", "GENERAL").default("GENERAL"),
  description:    Joi.string().min(10).max(2000).required(),
  strengths:      Joi.string().max(500).optional().allow(""),
  improvements:   Joi.string().max(500).optional().allow(""),
  academicYearId: Joi.number().integer().positive().optional().allow(null),
});

exports.createStudentFeedback = async (req, res, next) => {
  try {
    const { error, value } = createSchema.validate(req.body, { abortEarly: false });
    if (error) return res.status(400).json({ message: error.details.map(d => d.message).join(", ") });
    const result = await service.createStudentFeedback(req.user, value);
    res.status(201).json({ message: "Student feedback recorded", data: result });
  } catch (err) { next(err); }
};

exports.getStudentFeedback = async (req, res, next) => {
  try {
    const result = await service.getStudentFeedback(req.user, req.params.studentId);
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};

exports.getClassStudentFeedback = async (req, res, next) => {
  try {
    const result = await service.getClassStudentFeedback(req.user, req.params.classId);
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};
