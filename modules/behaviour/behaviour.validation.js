const Joi = require("joi");

const BEHAVIOUR_CATEGORIES = [
  "POSITIVE", "DISCIPLINE", "PARTICIPATION", "PUNCTUALITY",
  "COOPERATION", "ACADEMIC_RESPONSIBILITY", "IMPROVEMENT_REQUIRED"
];
const SEVERITY_LEVELS = ["LOW", "MEDIUM", "HIGH"];

exports.createBehaviourSchema = Joi.object({
  studentId:       Joi.number().integer().positive().required(),
  classId:         Joi.number().integer().positive().required(),
  observationDate: Joi.date().iso().optional(),
  category:        Joi.string().valid(...BEHAVIOUR_CATEGORIES).required(),
  description:     Joi.string().min(10).max(1000).required(),
  severity:        Joi.string().valid(...SEVERITY_LEVELS).default("LOW"),
  actionTaken:     Joi.string().max(500).optional().allow(""),
  followUpRequired: Joi.boolean().default(false),
  parentNotified:  Joi.boolean().default(false),
});

exports.updateBehaviourSchema = Joi.object({
  observationDate: Joi.date().iso().optional(),
  category:        Joi.string().valid(...BEHAVIOUR_CATEGORIES).optional(),
  description:     Joi.string().min(10).max(1000).optional(),
  severity:        Joi.string().valid(...SEVERITY_LEVELS).optional(),
  actionTaken:     Joi.string().max(500).optional().allow(""),
  followUpRequired: Joi.boolean().optional(),
  parentNotified:  Joi.boolean().optional(),
}).min(1);

exports.BEHAVIOUR_CATEGORIES = BEHAVIOUR_CATEGORIES;
exports.SEVERITY_LEVELS = SEVERITY_LEVELS;
