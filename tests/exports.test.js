const XLSX = require("xlsx");
const request = require("supertest");
const { createPrismaMock, resetPrismaMock, authCookie } = require("./helpers/testPrismaMock");

const mockPrisma = createPrismaMock();
jest.mock("../config/prisma", () => mockPrisma);

const app = require("../app");
const featureService = require("../modules/feature/feature.service");
const { sanitizeExcelCell } = require("../utils/excelHelper");

function parseBinaryResponse(res, cb) {
  res.setEncoding("binary");
  let data = "";
  res.on("data", (chunk) => {
    data += chunk;
  });
  res.on("end", () => cb(null, Buffer.from(data, "binary")));
}

describe("Phase 7: Principal & Mentor Excel Exports (Students, Fees, Marks)", () => {
  const principalToken = authCookie({ id: 10, role: "principal", schoolId: 1 });
  const mentorToken = authCookie({ id: 30, role: "teacher", schoolId: 1 });
  const nonMentorToken = authCookie({ id: 31, role: "teacher", schoolId: 1 });
  const studentToken = authCookie({ id: 20, role: "student", schoolId: 1 });

  beforeEach(() => {
    resetPrismaMock(mockPrisma);
    featureService.invalidateCache();
    mockPrisma.academicYear.findFirst.mockResolvedValue({ id: 9, schoolId: 1, name: "2026-2027", status: "ACTIVE" });
    mockPrisma.school.findUnique.mockResolvedValue({
      id: 1,
      name: "Sunrise Academy",
      activeServices: { attendance: true, fees: true, marks: true, calls: true }
    });
    mockPrisma.schoolFeature.findMany.mockResolvedValue([
      { featureKey: "CLASS_MENTOR", isEnabled: true },
      { featureKey: "MENTOR_EXPORT", isEnabled: true },
      { featureKey: "MENTOR_PARENT_CONTACT", isEnabled: true },
      { featureKey: "MENTOR_FEE_VISIBILITY", isEnabled: true }
    ]);
  });

  test("sanitizeExcelCell neutralizes formula injection prefixes without corrupting plain data", () => {
    expect(sanitizeExcelCell("=CMD('calc')")).toBe("'=CMD('calc')");
    expect(sanitizeExcelCell("+1+1")).toBe("'+1+1");
    expect(sanitizeExcelCell("-5+2")).toBe("'-5+2");
    expect(sanitizeExcelCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(sanitizeExcelCell("Aarav Sharma")).toBe("Aarav Sharma");
    expect(sanitizeExcelCell(45)).toBe(45);
  });

  test("Principal exports Students, Fees, and Marks with formula neutralization & zero leaked credentials", async () => {
    mockPrisma.student.findMany.mockResolvedValue([
      {
        id: 101,
        fatherName: "Rajesh",
        motherName: "Meena",
        phone: "9876543210",
        dob: new Date("2010-05-12T00:00:00.000Z"),
        gender: "MALE",
        status: "ACTIVE",
        user: { userCode: "STU-101", name: "=HYPERLINK(\"http://evil\",\"Aarav\")", email: "aarav@test.com", password: "secret_hash_should_never_leak" },
        class: { name: "10-A", academicYear: { name: "2026-2027" } }
      }
    ]);

    const stuRes = await request(app)
      .get("/api/principal/reports/students?academicYearId=9&section=A")
      .set("Cookie", principalToken)
      .buffer(true)
      .parse(parseBinaryResponse);

    expect(stuRes.status).toBe(200);
    expect(stuRes.headers["content-type"]).toContain("spreadsheetml.sheet");
    const stuWb = XLSX.read(stuRes.body, { type: "buffer" });
    const stuRows = XLSX.utils.sheet_to_json(stuWb.Sheets[stuWb.SheetNames[0]]);
    expect(stuRows).toHaveLength(1);
    expect(stuRows[0]["Student Name"]).toBe("'=HYPERLINK(\"http://evil\",\"Aarav\")");
    expect(JSON.stringify(stuRows[0])).not.toContain("secret_hash_should_never_leak");

    mockPrisma.fee.findMany.mockResolvedValue([
      {
        id: 501,
        studentName: "Aarav",
        feeType: "+Tuition",
        totalFee: 25000,
        paidAmount: 10000,
        pendingAmount: 15000,
        paymentStatus: "PARTIAL",
        dueDate: new Date("2026-08-01T00:00:00.000Z"),
        class: { name: "10-A", academicYear: { name: "2026-2027" } },
        student: { user: { userCode: "STU-101", name: "Aarav" } }
      }
    ]);

    const feeRes = await request(app)
      .get("/api/fees/export?status=PARTIAL&academicYearId=9")
      .set("Cookie", principalToken)
      .buffer(true)
      .parse(parseBinaryResponse);

    expect(feeRes.status).toBe(200);
    const feeWb = XLSX.read(feeRes.body, { type: "buffer" });
    const feeRows = XLSX.utils.sheet_to_json(feeWb.Sheets[feeWb.SheetNames[0]]);
    expect(feeRows).toHaveLength(1);
    expect(feeRows[0]["Fee Type"]).toBe("'+Tuition");
    expect(feeRows[0]["Pending Amount (INR)"]).toContain("15,000.00");
    expect(feeRows[0]["Due Date"]).toBe("2026-08-01");

    mockPrisma.marks.findMany.mockResolvedValue([
      {
        id: 701,
        examType: "MIDTERM",
        marks: 88,
        maxMarks: 100,
        passMarks: 40,
        date: new Date("2026-09-10T00:00:00.000Z"),
        subject: { name: "Mathematics" },
        academicYear: { name: "2026-2027" },
        student: { classId: 1, user: { name: "Aarav", userCode: "STU-101" }, class: { name: "10-A" } }
      }
    ]);

    const marksRes = await request(app)
      .get("/api/principal/reports/marks?academicYearId=9&examType=MIDTERM")
      .set("Cookie", principalToken)
      .buffer(true)
      .parse(parseBinaryResponse);

    expect(marksRes.status).toBe(200);
    const marksWb = XLSX.read(marksRes.body, { type: "buffer" });
    const marksRows = XLSX.utils.sheet_to_json(marksWb.Sheets[marksWb.SheetNames[0]]);
    expect(marksRows).toHaveLength(1);
    expect(marksRows[0].Subject).toBe("Mathematics");
    expect(marksRows[0].Percentage).toBe("88.0%");
    expect(marksRows[0].Result).toBe("PASS");
  });

  test("Mentor exports assigned class Students, Fees, Marks and is blocked from other classes (403) & non-mentors/students (403)", async () => {
    mockPrisma.teacher.findUnique.mockResolvedValue({ id: 5, userId: 30, schoolId: 1 });
    mockPrisma.classMentor.findMany.mockResolvedValue([{ classId: 1 }]);
    mockPrisma.classMentor.findFirst.mockImplementation(({ where }) =>
      where?.classId === 2 ? Promise.resolve(null) : Promise.resolve({ id: 1, classId: 1, teacherId: 5 })
    );
    mockPrisma.classConfig.findFirst.mockImplementation(({ where }) =>
      where?.id === 999 ? Promise.resolve(null) : Promise.resolve({ id: where?.id || 1, schoolId: 1, name: "10-A", status: "ACTIVE" })
    );

    mockPrisma.student.findMany.mockResolvedValue([
      {
        id: 101,
        fatherName: "Rajesh",
        motherName: "Meena",
        phone: "9876543210",
        status: "ACTIVE",
        user: { userCode: "STU-101", name: "Aarav", email: "aarav@test.com" },
        class: { name: "10-A", academicYear: { name: "2026-2027" } }
      }
    ]);

    const mStu = await request(app)
      .get("/api/mentor/exports/students")
      .set("Cookie", mentorToken)
      .buffer(true)
      .parse(parseBinaryResponse);
    expect(mStu.status).toBe(200);
    const mStuWb = XLSX.read(mStu.body, { type: "buffer" });
    expect(XLSX.utils.sheet_to_json(mStuWb.Sheets[mStuWb.SheetNames[0]])).toHaveLength(1);

    mockPrisma.fee.findMany.mockResolvedValue([]);
    const mFeeEmpty = await request(app)
      .get("/api/mentor/exports/fees")
      .set("Cookie", mentorToken)
      .buffer(true)
      .parse(parseBinaryResponse);
    expect(mFeeEmpty.status).toBe(200);
    const mFeeWb = XLSX.read(mFeeEmpty.body, { type: "buffer" });
    const headerRow = XLSX.utils.sheet_to_json(mFeeWb.Sheets[mFeeWb.SheetNames[0]], { header: 1 })[0];
    expect(headerRow).toContain("Pending Amount (INR)");

    mockPrisma.marks.findMany.mockResolvedValue([]);
    const mMarks = await request(app)
      .get("/api/mentor/exports/marks")
      .set("Cookie", mentorToken)
      .buffer(true)
      .parse(parseBinaryResponse);
    expect(mMarks.status).toBe(200);

    // Mentor cross-class access MUST be 403
    const crossClassErr = await request(app)
      .get("/api/mentor/exports/students?classId=2")
      .set("Cookie", mentorToken);
    expect(crossClassErr.status).toBe(403);

    const crossClassReportErr = await request(app)
      .get("/api/mentor/class/2/export?type=marks&format=xlsx")
      .set("Cookie", mentorToken);
    expect(crossClassReportErr.status).toBe(403);

    // Cross-school / non-existent class in school MUST be rejected
    const crossSchoolClassErr = await request(app)
      .get("/api/mentor/class/999/export?type=students&format=xlsx")
      .set("Cookie", mentorToken);
    expect([403, 404]).toContain(crossSchoolClassErr.status);

    // Student cannot export school or mentor reports (403)
    expect((await request(app).get("/api/principal/reports/students").set("Cookie", studentToken)).status).toBe(403);
    expect((await request(app).get("/api/mentor/exports/marks").set("Cookie", studentToken)).status).toBe(403);

    // Non-mentor teacher cannot use school-wide Principal endpoints (403)
    expect((await request(app).get("/api/principal/reports/marks").set("Cookie", nonMentorToken)).status).toBe(403);
    expect((await request(app).get("/api/fees/export").set("Cookie", mentorToken)).status).toBe(403);

    // Principal cannot accidentally grant bulk-upload privileges via export permission
    expect((await request(app).post("/api/bulk/superadmin/upload").set("Cookie", principalToken)).status).toBe(403);
  });

  test("Invalid filters return 400 and large export (250 rows) completes cleanly", async () => {
    mockPrisma.academicYear.findFirst.mockResolvedValueOnce(null);
    const badYear = await request(app)
      .get("/api/principal/reports/students?academicYearId=999")
      .set("Cookie", principalToken);
    expect(badYear.status).toBe(400);

    const badStatus = await request(app)
      .get("/api/fees/export?status=INVALID_STATUS")
      .set("Cookie", principalToken);
    expect(badStatus.status).toBe(400);

    const badClass = await request(app)
      .get("/api/principal/reports/marks?classId=not_a_number")
      .set("Cookie", principalToken);
    expect(badClass.status).toBe(400);

    // Large 250-row export
    const largeBatch = Array.from({ length: 250 }, (_, idx) => ({
      id: idx + 1,
      fatherName: `Parent ${idx}`,
      motherName: `Mother ${idx}`,
      phone: "9876543210",
      status: "ACTIVE",
      user: { userCode: `STU-${idx}`, name: `Student ${idx}`, email: `stu${idx}@test.com` },
      class: { name: "10-A", academicYear: { name: "2026-2027" } }
    }));
    mockPrisma.student.findMany.mockResolvedValueOnce(largeBatch);

    const largeRes = await request(app)
      .get("/api/principal/reports/students")
      .set("Cookie", principalToken)
      .buffer(true)
      .parse(parseBinaryResponse);

    expect(largeRes.status).toBe(200);
    const largeWb = XLSX.read(largeRes.body, { type: "buffer" });
    const parsedLarge = XLSX.utils.sheet_to_json(largeWb.Sheets[largeWb.SheetNames[0]]);
    expect(parsedLarge).toHaveLength(250);
  });
});
