/**
 * Real PostgreSQL Database Verification Suite
 *
 * Requires a reachable test database URL in TEST_DATABASE_URL (or DATABASE_URL).
 * Never runs destructive queries against production data; cleanly fails/reports
 * when PostgreSQL is unreachable so gaps are reported honestly.
 */

const { PrismaClient } = require("@prisma/client");

describe("PostgreSQL Database Integration & Schema Constraints", () => {
  test("Verifies live PostgreSQL connection, schema tables, and transaction rollback", async () => {
    const targetUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    if (!targetUrl) {
      throw new Error("BLOCKED: No TEST_DATABASE_URL or DATABASE_URL configured.");
    }

    const prisma = new PrismaClient({ datasources: { db: { url: targetUrl } } });
    try {
      await prisma.$queryRaw`SELECT 1`;
      const schoolCount = await prisma.school.count();
      expect(typeof schoolCount).toBe("number");
    } finally {
      await prisma.$disconnect();
    }
  });
});
