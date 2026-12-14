/*
  Warnings:

  - You are about to drop the `Syllabus` table. If the table is not empty, all the data it contains will be lost.
  - A unique constraint covering the columns `[studentId,date,period]` on the table `Attendance` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[utrNumber]` on the table `PaymentHistory` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[transactionId]` on the table `PaymentHistory` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "AttendanceMode" AS ENUM ('ONCE_DAILY', 'TWICE_DAILY', 'PERIOD_WISE');

-- CreateEnum
CREATE TYPE "AcademicYearStatus" AS ENUM ('DRAFT', 'ACTIVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "FeeCorrectionStatus" AS ENUM ('PENDING', 'OPEN', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'APPLIED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('PENDING', 'QUEUED', 'DIALING', 'RINGING', 'IN_PROGRESS', 'COMPLETED', 'NO_ANSWER', 'BUSY', 'REJECTED', 'FAILED', 'DROPPED', 'TIMEOUT', 'PROVIDER_ERROR', 'CANCELLED', 'CALLED', 'EXCUSED', 'EXHAUSTED');

-- CreateEnum
CREATE TYPE "CallPurpose" AS ENUM ('ABSENCE_NOTIFICATION', 'FEE_PAYMENT_REMINDER', 'FEE_UPDATE_FOLLOWUP', 'GENERAL_PARENT_NOTIFICATION');

-- CreateEnum
CREATE TYPE "CallOutcome" AS ENUM ('PARENT_ANSWERED', 'PARENT_ACKNOWLEDGED', 'CALLBACK_REQUESTED', 'PAYMENT_COMMITMENT', 'NO_ANSWER', 'BUSY', 'WRONG_NUMBER', 'INVALID_NUMBER', 'FAILED');

-- CreateEnum
CREATE TYPE "FeeUpdateRequestType" AS ENUM ('CORRECTION', 'WAIVER', 'DISCOUNT', 'STATUS_UPDATE');

-- CreateEnum
CREATE TYPE "FeeUpdateStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('PROMOTED', 'NOT_PROMOTED', 'RETAINED');

-- CreateEnum
CREATE TYPE "MentorAssignmentType" AS ENUM ('MANUAL', 'FIRST_PERIOD_DEFAULT');

-- DropForeignKey
ALTER TABLE "Syllabus" DROP CONSTRAINT "Syllabus_classId_fkey";

-- DropForeignKey
ALTER TABLE "Syllabus" DROP CONSTRAINT "Syllabus_schoolId_fkey";

-- DropForeignKey
ALTER TABLE "Syllabus" DROP CONSTRAINT "Syllabus_subjectId_fkey";

-- DropForeignKey
ALTER TABLE "Syllabus" DROP CONSTRAINT "Syllabus_teacherId_fkey";

-- DropIndex
DROP INDEX "Attendance_studentId_date_key";

-- DropIndex
DROP INDEX "TeacherFeedback_teacherId_idx";

-- AlterTable
ALTER TABLE "Attendance" ADD COLUMN     "academicYearId" INTEGER,
ADD COLUMN     "period" TEXT;

-- AlterTable
ALTER TABLE "AttendanceSession" ADD COLUMN     "period" TEXT;

-- AlterTable
ALTER TABLE "ClassConfig" ADD COLUMN     "academicYearId" INTEGER,
ADD COLUMN     "periodDuration" INTEGER,
ADD COLUMN     "schoolEndTime" TEXT,
ADD COLUMN     "schoolStartTime" TEXT;

-- AlterTable
ALTER TABLE "Marks" ADD COLUMN     "academicYearId" INTEGER;

-- AlterTable
ALTER TABLE "PaymentHistory" ADD COLUMN     "paymentMode" TEXT,
ADD COLUMN     "transactionId" TEXT,
ADD COLUMN     "utrNumber" TEXT;

-- AlterTable
ALTER TABLE "School" ADD COLUMN     "activeServices" JSONB NOT NULL DEFAULT '{"attendance": true, "fees": true, "marks": true, "calls": true}',
ADD COLUMN     "attendanceMode" "AttendanceMode" NOT NULL DEFAULT 'TWICE_DAILY',
ADD COLUMN     "canCreateAcademicYear" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "TeacherFeedback" ADD COLUMN     "campaignId" INTEGER,
ADD COLUMN     "classId" INTEGER,
ADD COLUMN     "feedbackType" TEXT NOT NULL DEFAULT 'SUBJECT_TEACHER',
ADD COLUMN     "mentorId" INTEGER,
ADD COLUMN     "subjectId" INTEGER;

-- DropTable
DROP TABLE "Syllabus";

-- CreateTable
CREATE TABLE "SyllabusPlan" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "academicYear" TEXT NOT NULL,
    "classId" INTEGER NOT NULL,
    "subjectId" INTEGER NOT NULL,
    "teacherId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyllabusPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyllabusWeek" (
    "id" SERIAL NOT NULL,
    "planId" INTEGER NOT NULL,
    "weekNumber" INTEGER NOT NULL,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "completionPercentage" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SyllabusWeek_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyllabusTopic" (
    "id" SERIAL NOT NULL,
    "weekId" INTEGER NOT NULL,
    "topicName" TEXT NOT NULL,
    "isCompleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SyllabusTopic_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeacherSyllabusUpdate" (
    "id" SERIAL NOT NULL,
    "weekId" INTEGER NOT NULL,
    "teacherId" INTEGER NOT NULL,
    "progressPercentage" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "completionNote" TEXT,
    "delayReason" TEXT,
    "fileUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeacherSyllabusUpdate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyllabusRemark" (
    "id" SERIAL NOT NULL,
    "weekId" INTEGER NOT NULL,
    "principalId" INTEGER,
    "teacherId" INTEGER,
    "remark" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyllabusRemark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduleBreak" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "classId" INTEGER NOT NULL,
    "breakName" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduleBreak_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeedbackCampaign" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "targetClass" TEXT NOT NULL,
    "campaignType" TEXT NOT NULL DEFAULT 'SUBJECT_TEACHER',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "academicYearId" INTEGER,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" INTEGER,
    "deleteReason" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeedbackCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcademicYear" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "AcademicYearStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicYear_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyAbsenteeCallQueue" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "studentId" INTEGER NOT NULL,
    "academicYearId" INTEGER,
    "date" TIMESTAMP(3) NOT NULL,
    "parentPhone" TEXT NOT NULL,
    "callStatus" "CallStatus" NOT NULL DEFAULT 'PENDING',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxRetries" INTEGER NOT NULL DEFAULT 3,
    "lastAttemptAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DailyAbsenteeCallQueue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeeCorrectionRequest" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "auditorId" INTEGER,
    "requestedById" INTEGER,
    "requestedByRole" TEXT,
    "studentId" INTEGER NOT NULL,
    "feeId" INTEGER,
    "paymentHistoryId" INTEGER,
    "amount" DECIMAL(10,2) NOT NULL,
    "originalValue" JSONB,
    "requestedValue" JSONB,
    "reason" TEXT NOT NULL,
    "status" "FeeCorrectionStatus" NOT NULL DEFAULT 'PENDING',
    "reviewedById" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeeCorrectionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudentPromotion" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "studentId" INTEGER NOT NULL,
    "fromAcademicYearId" INTEGER NOT NULL,
    "toAcademicYearId" INTEGER NOT NULL,
    "fromClassId" INTEGER NOT NULL,
    "toClassId" INTEGER NOT NULL,
    "status" "PromotionStatus" NOT NULL DEFAULT 'PROMOTED',
    "promotedBy" INTEGER NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudentPromotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClassMentor" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "academicYearId" INTEGER NOT NULL,
    "classId" INTEGER NOT NULL,
    "teacherId" INTEGER NOT NULL,
    "assignmentType" "MentorAssignmentType" NOT NULL DEFAULT 'MANUAL',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endDate" TIMESTAMP(3),
    "assignedById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClassMentor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SchoolFeature" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "featureKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "configuration" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SchoolFeature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CallRecord" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "academicYearId" INTEGER,
    "mentorId" INTEGER,
    "studentId" INTEGER NOT NULL,
    "parentPhone" TEXT NOT NULL,
    "callPurpose" "CallPurpose" NOT NULL,
    "callStatus" "CallStatus" NOT NULL DEFAULT 'PENDING',
    "outcome" "CallOutcome",
    "provider" TEXT NOT NULL DEFAULT 'AI_CALL_AGENT',
    "providerCallId" TEXT,
    "startedAt" TIMESTAMP(3),
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "duration" INTEGER NOT NULL DEFAULT 0,
    "cost" DECIMAL(10,4),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxRetries" INTEGER NOT NULL DEFAULT 3,
    "idempotencyKey" TEXT,
    "transcript" TEXT,
    "summary" TEXT,
    "metadata" JSONB,
    "notes" TEXT,
    "initiatedBy" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CallRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeeUpdateRequest" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "academicYearId" INTEGER,
    "studentId" INTEGER NOT NULL,
    "mentorId" INTEGER,
    "feeRecordId" INTEGER,
    "requestType" "FeeUpdateRequestType" NOT NULL DEFAULT 'CORRECTION',
    "oldValue" JSONB,
    "newValue" JSONB NOT NULL,
    "amount" DECIMAL(10,2),
    "reason" TEXT NOT NULL,
    "notes" TEXT,
    "status" "FeeUpdateStatus" NOT NULL DEFAULT 'PENDING',
    "requestedBy" INTEGER NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedBy" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "reviewComment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeeUpdateRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountantAssignment" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "teacherId" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endDate" TIMESTAMP(3),
    "assignedById" INTEGER NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountantAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SyllabusPlan_schoolId_idx" ON "SyllabusPlan"("schoolId");

-- CreateIndex
CREATE UNIQUE INDEX "SyllabusPlan_schoolId_classId_subjectId_academicYear_key" ON "SyllabusPlan"("schoolId", "classId", "subjectId", "academicYear");

-- CreateIndex
CREATE UNIQUE INDEX "SyllabusWeek_planId_weekNumber_key" ON "SyllabusWeek"("planId", "weekNumber");

-- CreateIndex
CREATE INDEX "ScheduleBreak_schoolId_classId_idx" ON "ScheduleBreak"("schoolId", "classId");

-- CreateIndex
CREATE INDEX "FeedbackCampaign_schoolId_status_idx" ON "FeedbackCampaign"("schoolId", "status");

-- CreateIndex
CREATE INDEX "FeedbackCampaign_schoolId_isDeleted_idx" ON "FeedbackCampaign"("schoolId", "isDeleted");

-- CreateIndex
CREATE INDEX "AcademicYear_schoolId_status_idx" ON "AcademicYear"("schoolId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicYear_schoolId_name_key" ON "AcademicYear"("schoolId", "name");

-- CreateIndex
CREATE INDEX "DailyAbsenteeCallQueue_schoolId_date_idx" ON "DailyAbsenteeCallQueue"("schoolId", "date");

-- CreateIndex
CREATE INDEX "DailyAbsenteeCallQueue_schoolId_callStatus_idx" ON "DailyAbsenteeCallQueue"("schoolId", "callStatus");

-- CreateIndex
CREATE INDEX "FeeCorrectionRequest_schoolId_status_idx" ON "FeeCorrectionRequest"("schoolId", "status");

-- CreateIndex
CREATE INDEX "FeeCorrectionRequest_auditorId_idx" ON "FeeCorrectionRequest"("auditorId");

-- CreateIndex
CREATE INDEX "FeeCorrectionRequest_requestedById_idx" ON "FeeCorrectionRequest"("requestedById");

-- CreateIndex
CREATE INDEX "FeeCorrectionRequest_studentId_idx" ON "FeeCorrectionRequest"("studentId");

-- CreateIndex
CREATE INDEX "StudentPromotion_schoolId_idx" ON "StudentPromotion"("schoolId");

-- CreateIndex
CREATE INDEX "StudentPromotion_studentId_idx" ON "StudentPromotion"("studentId");

-- CreateIndex
CREATE INDEX "StudentPromotion_fromAcademicYearId_idx" ON "StudentPromotion"("fromAcademicYearId");

-- CreateIndex
CREATE INDEX "StudentPromotion_toAcademicYearId_idx" ON "StudentPromotion"("toAcademicYearId");

-- CreateIndex
CREATE UNIQUE INDEX "StudentPromotion_studentId_toAcademicYearId_key" ON "StudentPromotion"("studentId", "toAcademicYearId");

-- CreateIndex
CREATE INDEX "ClassMentor_schoolId_academicYearId_classId_isActive_idx" ON "ClassMentor"("schoolId", "academicYearId", "classId", "isActive");

-- CreateIndex
CREATE INDEX "ClassMentor_schoolId_teacherId_isActive_idx" ON "ClassMentor"("schoolId", "teacherId", "isActive");

-- CreateIndex
CREATE INDEX "ClassMentor_classId_isActive_idx" ON "ClassMentor"("classId", "isActive");

-- CreateIndex
CREATE INDEX "SchoolFeature_schoolId_idx" ON "SchoolFeature"("schoolId");

-- CreateIndex
CREATE UNIQUE INDEX "SchoolFeature_schoolId_featureKey_key" ON "SchoolFeature"("schoolId", "featureKey");

-- CreateIndex
CREATE UNIQUE INDEX "CallRecord_providerCallId_key" ON "CallRecord"("providerCallId");

-- CreateIndex
CREATE UNIQUE INDEX "CallRecord_idempotencyKey_key" ON "CallRecord"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CallRecord_schoolId_createdAt_idx" ON "CallRecord"("schoolId", "createdAt");

-- CreateIndex
CREATE INDEX "CallRecord_schoolId_callStatus_idx" ON "CallRecord"("schoolId", "callStatus");

-- CreateIndex
CREATE INDEX "CallRecord_schoolId_callPurpose_idx" ON "CallRecord"("schoolId", "callPurpose");

-- CreateIndex
CREATE INDEX "CallRecord_schoolId_mentorId_idx" ON "CallRecord"("schoolId", "mentorId");

-- CreateIndex
CREATE INDEX "CallRecord_studentId_createdAt_idx" ON "CallRecord"("studentId", "createdAt");

-- CreateIndex
CREATE INDEX "FeeUpdateRequest_schoolId_status_idx" ON "FeeUpdateRequest"("schoolId", "status");

-- CreateIndex
CREATE INDEX "FeeUpdateRequest_schoolId_requestedBy_idx" ON "FeeUpdateRequest"("schoolId", "requestedBy");

-- CreateIndex
CREATE INDEX "FeeUpdateRequest_studentId_idx" ON "FeeUpdateRequest"("studentId");

-- CreateIndex
CREATE INDEX "AccountantAssignment_schoolId_isActive_idx" ON "AccountantAssignment"("schoolId", "isActive");

-- CreateIndex
CREATE INDEX "AccountantAssignment_userId_isActive_idx" ON "AccountantAssignment"("userId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Attendance_studentId_date_period_key" ON "Attendance"("studentId", "date", "period");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentHistory_utrNumber_key" ON "PaymentHistory"("utrNumber");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentHistory_transactionId_key" ON "PaymentHistory"("transactionId");

-- CreateIndex
CREATE INDEX "TeacherFeedback_teacherId_feedbackType_idx" ON "TeacherFeedback"("teacherId", "feedbackType");

-- CreateIndex
CREATE INDEX "TeacherFeedback_campaignId_studentId_idx" ON "TeacherFeedback"("campaignId", "studentId");

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Marks" ADD CONSTRAINT "Marks_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusPlan" ADD CONSTRAINT "SyllabusPlan_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusPlan" ADD CONSTRAINT "SyllabusPlan_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusPlan" ADD CONSTRAINT "SyllabusPlan_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusPlan" ADD CONSTRAINT "SyllabusPlan_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusWeek" ADD CONSTRAINT "SyllabusWeek_planId_fkey" FOREIGN KEY ("planId") REFERENCES "SyllabusPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusTopic" ADD CONSTRAINT "SyllabusTopic_weekId_fkey" FOREIGN KEY ("weekId") REFERENCES "SyllabusWeek"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherSyllabusUpdate" ADD CONSTRAINT "TeacherSyllabusUpdate_weekId_fkey" FOREIGN KEY ("weekId") REFERENCES "SyllabusWeek"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherSyllabusUpdate" ADD CONSTRAINT "TeacherSyllabusUpdate_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyllabusRemark" ADD CONSTRAINT "SyllabusRemark_weekId_fkey" FOREIGN KEY ("weekId") REFERENCES "SyllabusWeek"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassConfig" ADD CONSTRAINT "ClassConfig_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleBreak" ADD CONSTRAINT "ScheduleBreak_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleBreak" ADD CONSTRAINT "ScheduleBreak_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherFeedback" ADD CONSTRAINT "TeacherFeedback_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "FeedbackCampaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherFeedback" ADD CONSTRAINT "TeacherFeedback_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherFeedback" ADD CONSTRAINT "TeacherFeedback_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeacherFeedback" ADD CONSTRAINT "TeacherFeedback_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedbackCampaign" ADD CONSTRAINT "FeedbackCampaign_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedbackCampaign" ADD CONSTRAINT "FeedbackCampaign_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedbackCampaign" ADD CONSTRAINT "FeedbackCampaign_deletedBy_fkey" FOREIGN KEY ("deletedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeedbackCampaign" ADD CONSTRAINT "FeedbackCampaign_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicYear" ADD CONSTRAINT "AcademicYear_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyAbsenteeCallQueue" ADD CONSTRAINT "DailyAbsenteeCallQueue_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyAbsenteeCallQueue" ADD CONSTRAINT "DailyAbsenteeCallQueue_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyAbsenteeCallQueue" ADD CONSTRAINT "DailyAbsenteeCallQueue_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_auditorId_fkey" FOREIGN KEY ("auditorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_paymentHistoryId_fkey" FOREIGN KEY ("paymentHistoryId") REFERENCES "PaymentHistory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeCorrectionRequest" ADD CONSTRAINT "FeeCorrectionRequest_feeId_fkey" FOREIGN KEY ("feeId") REFERENCES "Fee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_fromAcademicYearId_fkey" FOREIGN KEY ("fromAcademicYearId") REFERENCES "AcademicYear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_toAcademicYearId_fkey" FOREIGN KEY ("toAcademicYearId") REFERENCES "AcademicYear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_fromClassId_fkey" FOREIGN KEY ("fromClassId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_toClassId_fkey" FOREIGN KEY ("toClassId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentPromotion" ADD CONSTRAINT "StudentPromotion_promotedBy_fkey" FOREIGN KEY ("promotedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassMentor" ADD CONSTRAINT "ClassMentor_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassMentor" ADD CONSTRAINT "ClassMentor_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassMentor" ADD CONSTRAINT "ClassMentor_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassMentor" ADD CONSTRAINT "ClassMentor_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassMentor" ADD CONSTRAINT "ClassMentor_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SchoolFeature" ADD CONSTRAINT "SchoolFeature_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallRecord" ADD CONSTRAINT "CallRecord_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallRecord" ADD CONSTRAINT "CallRecord_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallRecord" ADD CONSTRAINT "CallRecord_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallRecord" ADD CONSTRAINT "CallRecord_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallRecord" ADD CONSTRAINT "CallRecord_initiatedBy_fkey" FOREIGN KEY ("initiatedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_feeRecordId_fkey" FOREIGN KEY ("feeRecordId") REFERENCES "Fee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_requestedBy_fkey" FOREIGN KEY ("requestedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeeUpdateRequest" ADD CONSTRAINT "FeeUpdateRequest_reviewedBy_fkey" FOREIGN KEY ("reviewedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountantAssignment" ADD CONSTRAINT "AccountantAssignment_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountantAssignment" ADD CONSTRAINT "AccountantAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountantAssignment" ADD CONSTRAINT "AccountantAssignment_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountantAssignment" ADD CONSTRAINT "AccountantAssignment_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
