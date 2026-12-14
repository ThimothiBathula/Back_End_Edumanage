const service = require("./behaviour.service");
const { createBehaviourSchema, updateBehaviourSchema } = require("./behaviour.validation");

exports.createBehaviour = async (req, res, next) => {
  try {
    const { error, value } = createBehaviourSchema.validate(req.body, { abortEarly: false });
    if (error) return res.status(400).json({ message: error.details.map(d => d.message).join(", ") });

    const result = await service.createBehaviour(req.user, value);
    res.status(201).json({ message: "Behaviour observation recorded", data: result });
  } catch (err) { next(err); }
};

exports.getClassBehaviour = async (req, res, next) => {
  try {
    const { classId } = req.params;
    const { category, severity, studentId, from, to } = req.query;
    const result = await service.getClassBehaviour(req.user, classId, { category, severity, studentId, from, to });
    res.status(200).json({ data: result, count: result.length });
  } catch (err) { next(err); }
};

exports.getStudentBehaviour = async (req, res, next) => {
  try {
    const { studentId } = req.params;
    const { category, severity, from, to } = req.query;
    const result = await service.getStudentBehaviour(req.user, studentId, { category, severity, from, to });
    res.status(200).json(result);
  } catch (err) { next(err); }
};

exports.updateBehaviour = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { error, value } = updateBehaviourSchema.validate(req.body, { abortEarly: false });
    if (error) return res.status(400).json({ message: error.details.map(d => d.message).join(", ") });

    const result = await service.updateBehaviour(req.user, id, value);
    res.status(200).json({ message: "Behaviour record updated", data: result });
  } catch (err) { next(err); }
};

exports.deleteBehaviour = async (req, res, next) => {
  try {
    const { id } = req.params;
    const result = await service.deleteBehaviour(req.user, id);
    res.status(200).json(result);
  } catch (err) { next(err); }
};
