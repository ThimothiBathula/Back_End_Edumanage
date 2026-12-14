-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CallPurpose" ADD VALUE 'ATTENDANCE_CONCERN';
ALTER TYPE "CallPurpose" ADD VALUE 'BEHAVIOUR_DISCUSSION';
ALTER TYPE "CallPurpose" ADD VALUE 'ACADEMIC_PERFORMANCE';
ALTER TYPE "CallPurpose" ADD VALUE 'CUSTOM';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CallStatus" ADD VALUE 'SCHEDULED';
ALTER TYPE "CallStatus" ADD VALUE 'CONNECTED';
ALTER TYPE "CallStatus" ADD VALUE 'MAX_ATTEMPTS_REACHED';

-- CreateTable
CREATE TABLE "StudentBehaviour" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "studentId" INTEGER NOT NULL,
    "classId" INTEGER NOT NULL,
    "mentorId" INTEGER NOT NULL,
    "observationDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'LOW',
    "actionTaken" TEXT,
    "followUpRequired" BOOLEAN NOT NULL DEFAULT false,
    "parentNotified" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentBehaviour_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffFeedback" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "academicYearId" INTEGER,
    "fromUserId" INTEGER NOT NULL,
    "toTeacherId" INTEGER NOT NULL,
    "feedbackType" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "rating" INTEGER,
    "classId" INTEGER,
    "subjectId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MentorStudentFeedback" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "academicYearId" INTEGER,
    "mentorId" INTEGER NOT NULL,
    "studentId" INTEGER NOT NULL,
    "classId" INTEGER NOT NULL,
    "feedbackType" TEXT NOT NULL DEFAULT 'GENERAL',
    "description" TEXT NOT NULL,
    "strengths" TEXT,
    "improvements" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MentorStudentFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ParentCommunication" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "studentId" INTEGER NOT NULL,
    "parentId" INTEGER,
    "parentName" TEXT,
    "parentPhone" TEXT NOT NULL,
    "mentorId" INTEGER,
    "sentByUserId" INTEGER NOT NULL,
    "communicationType" TEXT NOT NULL DEFAULT 'SMS',
    "communicationReason" TEXT NOT NULL,
    "messageContent" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "providerMessageId" TEXT,
    "failureReason" TEXT,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParentCommunication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AICallRequest" (
    "id" SERIAL NOT NULL,
    "schoolId" INTEGER NOT NULL,
    "studentId" INTEGER NOT NULL,
    "parentId" INTEGER,
    "parentName" TEXT,
    "parentPhone" TEXT NOT NULL,
    "mentorId" INTEGER,
    "initiatedBy" INTEGER,
    "academicYearId" INTEGER,
    "callReason" "CallPurpose" NOT NULL,
    "customReason" TEXT,
    "verifiedContext" JSONB,
    "requestStatus" "CallStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "lockedAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "processingToken" TEXT,
    "processingStartedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AICallRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AICallAttempt" (
    "id" SERIAL NOT NULL,
    "callRequestId" INTEGER NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'AI_CALL_AGENT',
    "providerCallId" TEXT,
    "callStatus" "CallStatus" NOT NULL,
    "outcome" "CallOutcome",
    "wasConnected" BOOLEAN NOT NULL DEFAULT false,
    "failureReason" TEXT,
    "recordingUrl" TEXT,
    "transcript" TEXT,
    "callSummary" TEXT,
    "duration" INTEGER NOT NULL DEFAULT 0,
    "cost" DECIMAL(10,4),
    "startedAt" TIMESTAMP(3),
    "answeredAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AICallAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StudentBehaviour_schoolId_studentId_idx" ON "StudentBehaviour"("schoolId", "studentId");

-- CreateIndex
CREATE INDEX "StudentBehaviour_schoolId_classId_idx" ON "StudentBehaviour"("schoolId", "classId");

-- CreateIndex
CREATE INDEX "StudentBehaviour_mentorId_idx" ON "StudentBehaviour"("mentorId");

-- CreateIndex
CREATE INDEX "StudentBehaviour_schoolId_isDeleted_idx" ON "StudentBehaviour"("schoolId", "isDeleted");

-- CreateIndex
CREATE INDEX "StaffFeedback_schoolId_toTeacherId_idx" ON "StaffFeedback"("schoolId", "toTeacherId");

-- CreateIndex
CREATE INDEX "StaffFeedback_schoolId_feedbackType_idx" ON "StaffFeedback"("schoolId", "feedbackType");

-- CreateIndex
CREATE INDEX "StaffFeedback_schoolId_isDeleted_idx" ON "StaffFeedback"("schoolId", "isDeleted");

-- CreateIndex
CREATE INDEX "MentorStudentFeedback_schoolId_studentId_idx" ON "MentorStudentFeedback"("schoolId", "studentId");

-- CreateIndex
CREATE INDEX "MentorStudentFeedback_mentorId_studentId_idx" ON "MentorStudentFeedback"("mentorId", "studentId");

-- CreateIndex
CREATE INDEX "MentorStudentFeedback_schoolId_isDeleted_idx" ON "MentorStudentFeedback"("schoolId", "isDeleted");

-- CreateIndex
CREATE INDEX "ParentCommunication_schoolId_studentId_createdAt_idx" ON "ParentCommunication"("schoolId", "studentId", "createdAt");

-- CreateIndex
CREATE INDEX "ParentCommunication_schoolId_mentorId_createdAt_idx" ON "ParentCommunication"("schoolId", "mentorId", "createdAt");

-- CreateIndex
CREATE INDEX "ParentCommunication_schoolId_communicationReason_idx" ON "ParentCommunication"("schoolId", "communicationReason");

-- CreateIndex
CREATE INDEX "ParentCommunication_schoolId_status_idx" ON "ParentCommunication"("schoolId", "status");

-- CreateIndex
CREATE INDEX "AICallRequest_schoolId_requestStatus_isLocked_nextRetryAt_idx" ON "AICallRequest"("schoolId", "requestStatus", "isLocked", "nextRetryAt");

-- CreateIndex
CREATE INDEX "AICallRequest_requestStatus_isLocked_nextRetryAt_idx" ON "AICallRequest"("requestStatus", "isLocked", "nextRetryAt");

-- CreateIndex
CREATE INDEX "AICallRequest_schoolId_studentId_createdAt_idx" ON "AICallRequest"("schoolId", "studentId", "createdAt");

-- CreateIndex
CREATE INDEX "AICallRequest_schoolId_mentorId_idx" ON "AICallRequest"("schoolId", "mentorId");

-- CreateIndex
CREATE UNIQUE INDEX "AICallAttempt_providerCallId_key" ON "AICallAttempt"("providerCallId");

-- CreateIndex
CREATE INDEX "AICallAttempt_callRequestId_createdAt_idx" ON "AICallAttempt"("callRequestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AICallAttempt_callRequestId_attemptNumber_key" ON "AICallAttempt"("callRequestId", "attemptNumber");

-- AddForeignKey
ALTER TABLE "StudentBehaviour" ADD CONSTRAINT "StudentBehaviour_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentBehaviour" ADD CONSTRAINT "StudentBehaviour_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentBehaviour" ADD CONSTRAINT "StudentBehaviour_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentBehaviour" ADD CONSTRAINT "StudentBehaviour_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffFeedback" ADD CONSTRAINT "StaffFeedback_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffFeedback" ADD CONSTRAINT "StaffFeedback_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffFeedback" ADD CONSTRAINT "StaffFeedback_toTeacherId_fkey" FOREIGN KEY ("toTeacherId") REFERENCES "Teacher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffFeedback" ADD CONSTRAINT "StaffFeedback_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffFeedback" ADD CONSTRAINT "StaffFeedback_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MentorStudentFeedback" ADD CONSTRAINT "MentorStudentFeedback_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MentorStudentFeedback" ADD CONSTRAINT "MentorStudentFeedback_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MentorStudentFeedback" ADD CONSTRAINT "MentorStudentFeedback_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MentorStudentFeedback" ADD CONSTRAINT "MentorStudentFeedback_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MentorStudentFeedback" ADD CONSTRAINT "MentorStudentFeedback_classId_fkey" FOREIGN KEY ("classId") REFERENCES "ClassConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParentCommunication" ADD CONSTRAINT "ParentCommunication_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParentCommunication" ADD CONSTRAINT "ParentCommunication_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParentCommunication" ADD CONSTRAINT "ParentCommunication_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ParentCommunication" ADD CONSTRAINT "ParentCommunication_sentByUserId_fkey" FOREIGN KEY ("sentByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICallRequest" ADD CONSTRAINT "AICallRequest_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICallRequest" ADD CONSTRAINT "AICallRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICallRequest" ADD CONSTRAINT "AICallRequest_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "Teacher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICallRequest" ADD CONSTRAINT "AICallRequest_initiatedBy_fkey" FOREIGN KEY ("initiatedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICallRequest" ADD CONSTRAINT "AICallRequest_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICallAttempt" ADD CONSTRAINT "AICallAttempt_callRequestId_fkey" FOREIGN KEY ("callRequestId") REFERENCES "AICallRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
