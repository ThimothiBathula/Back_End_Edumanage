<div align="center">

  # ⚙️ EduManage Pro: Backend Core API

  <p align="center">
    Multi-tenant SaaS School Management ERP Backend built with Node.js, Express 5, PostgreSQL, and Prisma ORM.
  </p>

  ![Node.js](https://img.shields.io/badge/Node.js-43853D?style=for-the-badge&logo=node.js&logoColor=white)
  ![Express.js](https://img.shields.io/badge/Express_5-404D59?style=for-the-badge)
  ![Prisma](https://img.shields.io/badge/Prisma_5.22-3982CE?style=for-the-badge&logo=Prisma&logoColor=white)
  ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-316192?style=for-the-badge&logo=postgresql&logoColor=white)
  ![Security](https://img.shields.io/badge/Security-JWT%20%7C%20RBAC%20%7C%20BOLA_Safe-blueViolet?style=for-the-badge)

</div>

---

## 📖 Overview

**EduManage Pro Backend API** powers a multi-school SaaS School Management ERP with strict tenant-level isolation (`schoolId` injected exclusively from verified JWT sessions). It supports five core user personas—**SuperAdmin**, **Principal** (plus optional delegated **Accountant** / **Fee Auditor** roles), **Class Mentor**, **Subject Teacher**, and **Student**—alongside configurable per-school feature toggles, academic year workflows, fee management, student behaviour tracking, staff/mentor evaluations, parent messaging, and AI-powered voice calling with a database-backed 3-attempt retry & locking scheduler.

---

## 📑 Table of Contents
- [✨ Core Capabilities](#-core-capabilities)
- [🛠️ Tech Stack](#️-tech-stack)
- [📂 Folder Structure](#-folder-structure)
- [🗄️ Database Models Overview](#️-database-models-overview)
- [🚀 Quick Start & Installation](#-quick-start--installation)
- [🔑 Environment Variables](#-environment-variables)
- [🌐 API Route Modules](#-api-route-modules)
- [📞 AI Calling Retry & Locking Architecture](#-ai-calling-retry--locking-architecture)
- [🛡️ Security & Tenant Isolation](#️-security--tenant-isolation)
- [⏱️ Background Cron Jobs](#️-background-cron-jobs)

---

## ✨ Core Capabilities

| Module | Description |
| :--- | :--- |
| 🔐 **Auth & RBAC** | Stateless JWT in HttpOnly cookies + role middleware (`superadmin`, `principal`, `teacher`, `student`, `auditor`, `accountant`) and per-school `featureGuard`. |
| 🏫 **Multi-Tenant SaaS** | SuperAdmin manages schools, academic year permissions, attendance modes (`ONCE_DAILY`, `TWICE_DAILY`, `PERIOD_WISE`), feature toggles, and recovery/audit logs. |
| 👨‍🏫 **Class Mentors & Teachers** | Academic-year-aware `ClassMentor` assignments with historical preservation; teachers can hold mentor, subject teacher, and accountant responsibilities independently. |
| 📅 **Attendance & Schedules** | Multi-mode attendance (`ONCE_DAILY`, `TWICE_DAILY`, `PERIOD_WISE`), holiday checks, class/student/report endpoints, and absentee call queue triggers. |
| 📚 **Academics, Marks & Syllabus** | Exam configs, marks matrix, correction requests, syllabus weekly tracking, student promotion across academic years, and bulk XLSX imports. |
| 💰 **Fee Management & Audit** | Class Mentor fee assignment, full/partial payment recording (`ONLINE` with UTR / `OFFLINE`), due-date management, overdue detection, `FeeUpdateRequest` audit approval workflow, and Principal monitoring reports. |
| 💬 **Parent Communication** | Verified parent contact messaging (`IN_APP`, `SMS` via MSG91, `EMAIL` via Nodemailer) with DB-verified templates across 7 categories (`ABSENCE`, `FEE_REMINDER`, `ATTENDANCE`, `BEHAVIOUR`, `ACADEMIC`, `GENERAL`, `CUSTOM`) and delivery tracking. |
| 📞 **AI Voice Calling & Retries** | Verified-context AI parent calls (Bland AI / verified adapter) with preview-before-dial, strictly capped 3-attempt automatic retry scheduler, permanent request locking (`MAX_ATTEMPTS_REACHED`), and school/platform analytics. |
| 📝 **Behaviour & Feedback** | Class Mentor `StudentBehaviour` observations, `MentorStudentFeedback`, campaign-based student→teacher ratings (`TeacherFeedback`), and Principal→Mentor/Teacher evaluations (`StaffFeedback`). |

---

## 🛠️ Tech Stack

- **Runtime & Framework:** Node.js, Express `^5.2.1`
- **Database & ORM:** PostgreSQL, Prisma Client & CLI `^5.22.0`
- **Authentication & Validation:** `jsonwebtoken`, `bcrypt` / `bcryptjs`, `cookie-parser`, `joi`
- **Security & Middleware:** `helmet`, `express-rate-limit`, `cors`, custom input sanitizer (`middlewares/sanitize.js`)
- **File & Spreadsheet Processing:** `multer`, `cloudinary`, `multer-storage-cloudinary`, `xlsx`
- **Communications & Background Jobs:** `nodemailer`, `axios` (MSG91 & Bland AI integrations), `node-cron`

---

## 📂 Folder Structure

```text
Backend Service/
├── app.js                         # Express app setup, security middleware, route mounts & cron registration
├── server.js                      # HTTP server entrypoint
├── prisma/
│   ├── schema.prisma              # Full multi-tenant PostgreSQL schema & enums
│   └── migrations/                # Prisma migration history
├── config/                        # Prisma client & Cloudinary configuration
├── constants/
│   └── features.js                # Centralized SchoolFeature keys, defaults & dependencies
├── middlewares/
│   ├── auth.js                    # JWT extraction & session verification
│   ├── role.js                    # Role-based access guard
│   ├── featureGuard.js            # Per-school feature toggle enforcement
│   └── sanitize.js                # Input sanitization
├── modules/
│   ├── academicYear/              # Academic year lifecycle (DRAFT / ACTIVE / COMPLETED)
│   ├── attendance/                # Attendance marking, class/student history, reports & call queue
│   ├── audit/                     # Audit logs, soft-delete recovery & fee corrections
│   ├── auth/                      # Staff, Student & SuperAdmin authentication + OTP reset
│   ├── behaviour/                 # StudentBehaviour observations & history
│   ├── bulk/                      # XLSX bulk student/teacher uploads
│   ├── calling/                   # AI parent calls, preview, 3-attempt retry & analytics
│   ├── class/                     # Class & section configuration
│   ├── communication/             # ParentCommunication templates, verified contacts & message history
│   ├── correction/                # Marks/attendance correction requests
│   ├── cron/                      # otpCleanup, callQueueCleanup, callRetryScheduler
│   ├── feature/                   # Per-school feature toggles API
│   ├── feeAudit/                  # FeeUpdateRequest mentor→auditor approval workflow
│   ├── fees/                      # Fees, partial payments, receipts, mentor management & monitoring
│   ├── holiday/                   # School holiday calendar
│   ├── marks/                     # Student marks & exam performance
│   ├── mentor/                    # ClassMentor assignment, overview & MentorStudentFeedback
│   ├── notification/              # Broadcast & targeted notifications
│   ├── principal/                 # Principal KPIs, teachers, students, exam config & accountant setup
│   ├── promotion/                 # Academic year student promotion
│   ├── reports/                   # Class & school analytical reports
│   ├── schedule/                  # Class timetable & break configuration
│   ├── staffFeedback/             # Principal → Mentor / Subject Teacher evaluations
│   ├── student/                   # Student self-service dashboard & feedback
│   ├── superadmin/                # Platform-wide school management & feature settings
│   ├── syllabus/                  # Weekly syllabus plans & teacher progress updates
│   └── teacher/                   # Teacher students, schedule, marks, dashboard & school info
├── utils/                         # Audit logger, error handler, holiday helper, email, SMS & template helpers
├── .env.example                   # Sample environment variables
└── package.json
```

---

## 🗄️ Database Models Overview

Defined in [prisma/schema.prisma](prisma/schema.prisma):

- **Core Tenancy & Users:** `School`, `User`, `Principal`, `Teacher`, `Student`, `ClassConfig`, `Subject`, `TeacherSubject`, `AcademicYear`, `SchoolFeature`, `AccountantAssignment`
- **Academics & Operations:** `AttendanceSession`, `Attendance`, `Schedule`, `ScheduleBreak`, `Marks`, `ExamConfig`, `SyllabusPlan`, `SyllabusWeek`, `SyllabusTopic`, `TeacherSyllabusUpdate`, `SyllabusRemark`, `Holiday`, `StudentPromotion`
- **Mentorship, Behaviour & Feedback:** `ClassMentor`, `StudentBehaviour`, `MentorStudentFeedback`, `StaffFeedback`, `TeacherFeedback`, `FeedbackCampaign`, `CorrectionRequest`
- **Finance & Audit:** `Fee`, `PaymentHistory`, `FeeUpdateRequest`, `FeeCorrectionRequest`, `AuditLog`
- **Communication & AI Calling:** `ParentCommunication`, `AICallRequest`, `AICallAttempt`, `CallRecord`, `DailyAbsenteeCallQueue`, `Notification`, `Otp`

---

## 🚀 Quick Start & Installation

**Prerequisites:** Node.js `v18+`, PostgreSQL database

1. **Navigate to Backend Directory**
   ```powershell
   cd "Backend Service"
   ```

2. **Install Dependencies**
   ```powershell
   npm install
   ```

3. **Configure Environment**
   Copy `.env.example` to `.env` and fill in your credentials.

4. **Validate Schema, Generate Client & Run Migrations**
   ```powershell
   npx prisma validate
   npx prisma generate
   npx prisma migrate dev
   ```

5. **Start the Server**
   ```powershell
   npx nodemon server.js
   # or for production:
   node server.js
   ```

---

## 🔑 Environment Variables

```env
# Database & Auth
DATABASE_URL="postgresql://user:password@localhost:5432/school_DB"
JWT_SECRET="your_production_secure_jwt_secret"

# Application & CORS
PORT=5000
NODE_ENV="development"
CORS_ORIGIN="http://localhost:5173"

# Email (Nodemailer)
EMAIL_USER="admin@schoolapp.com"
EMAIL_PASS="your_app_password"

# Cloudinary
CLOUDINARY_CLOUD_NAME="your_cloud_name"
CLOUDINARY_API_KEY="your_api_key"
CLOUDINARY_API_SECRET="your_api_secret"

# SMS (MSG91)
SMS_PROVIDER="msg91" # or 'mock'
MSG91_API_KEY="your_msg91_api_key"
MSG91_FLOW_ID="your_flow_id"

# AI Voice Calling (Optional external provider & retry scheduler tuning)
BLAND_AI_API_KEY=""               # Leave empty for built-in verified-context adapter
ENFORCE_CALLING_HOURS="false"     # Set 'true' to restrict calls to 09:00-18:00
CALL_RETRY_DELAY_MINUTES="15"     # Delay between automatic retry attempts
```

---

## 🌐 API Route Modules

All routes are mounted in [app.js](app.js):

| Base Path | Module Scope |
| :--- | :--- |
| `/api/auth` | Login (Staff, Student, SuperAdmin), logout, session `/me`, OTP password reset |
| `/api/superadmin` | School creation/status, school feature toggles, platform oversight |
| `/api/principal` | Teachers, students, exam configs, accountant assignment, KPIs |
| `/api/academic-years` | Academic session creation and activation |
| `/api/class` | Class and section configuration |
| `/api/mentor` | Mentor assignments, class overview, attendance/marks/fees summaries, `MentorStudentFeedback` |
| `/api/teacher` | Teacher portal students, marks, schedule, syllabus updates |
| `/api/student` | Student portal profile, feedback, attendance, marks |
| `/api/attendance` | `POST /mark`, `GET /today`, `GET /class/:classId`, `GET /student/:studentId`, `GET /reports`, call queue |
| `/api/marks` | Marks entry & retrieval |
| `/api/fees` | School/class/student fee assignment, payments, receipts, `/mentor/*` fee management, `/principal/monitoring` |
| `/api/fee-audit` | Mentor `FeeUpdateRequest` submission & Fee Auditor approval workflow |
| `/api/behaviour` | Class Mentor student behaviour observations (`POST /`, `GET /class/:classId`, `GET /student/:studentId`, `PUT/DELETE /:id`) |
| `/api/staff-feedback` | Principal evaluations for Mentors and Subject Teachers |
| `/api/communication` | Verified parent contacts, DB-backed templates, `POST /message`, class/student/school message history |
| `/api/calling` | Call preview (`POST /preview`), `AICallRequest` lifecycle (`/request/*`), batch triggers, webhooks & analytics |
| `/api/schedule`, `/api/syllabus`, `/api/holidays`, `/api/notifications`, `/api/bulk`, `/api/correction`, `/api/promotions`, `/api/reports`, `/api/audit`, `/api/features` | Supporting academic, operational, and audit endpoints |

---

## 📞 AI Calling Retry & Locking Architecture

1. **Verified Context Only:** Before creating or dialing a call, `callRequest.service.js` queries real database tables (`Attendance`, `Fee`, `StudentBehaviour`, `Marks`) so the AI agent never invents balances, due dates, incidents, or marks. Mentors can inspect the exact script via `POST /api/calling/preview`.
2. **Strict 3-Attempt Cap:**
   - **Attempt 1** runs on creation (`POST /api/calling/request`).
   - Unsuccessful attempts (`NO_ANSWER`, `BUSY`, `FAILED`, `TIMEOUT`, `PROVIDER_ERROR`, `DROPPED`) schedule **Attempt 2** and **Attempt 3** (`requestStatus = SCHEDULED`, `nextRetryAt` persisted in PostgreSQL).
   - Connected calls (`COMPLETED` / `CONNECTED`) are distinguished from unsuccessful connections and stop further retries.
   - After the **3rd** unsuccessful attempt, `requestStatus` becomes `MAX_ATTEMPTS_REACHED`, `isLocked = true`, `lockedAt` is set, and all automatic/manual retries on that request are permanently blocked.
3. **Creating Follow-up Requests:** When locked, mentors can explicitly create a new `AICallRequest` with its own ID and fresh 3-attempt history without altering the locked record.
4. **Multi-Instance Safe Claiming:** `callRetryScheduler.js` claims due rows atomically using `processingToken` + `processingStartedAt` in PostgreSQL.

---

## 🛡️ Security & Tenant Isolation

- **Tenant Isolation:** Every database query derives `schoolId` from `req.user` (verified JWT cookie), never trusting client-supplied `schoolId`.
- **Mentor Scoping:** Teacher routes for fees, behaviour, student feedback, parent messages, and AI calls verify active membership in `ClassMentor` for the student's `classId`.
- **Rate Limiting & Headers:** Configured in `app.js` with `helmet` CSP/HSTS, strict CORS origin whitelist, global rate limiting (`200 req/min`), login brute-force protection (`10 req/15min`), and input sanitization.

---

## ⏱️ Background Cron Jobs

Registered at startup in `app.js`:
- `modules/cron/otpCleanup.js` — cleans expired OTP records.
- `modules/cron/callQueueCleanup.js` — daily 2:00 AM cleanup of `DailyAbsenteeCallQueue` entries older than 30 days.
- `modules/cron/callRetryScheduler.js` — minute-level DB-backed scheduler executing eligible `AICallRequest` retries (`isLocked = false`, `attemptCount < 3`, `nextRetryAt <= now`).
