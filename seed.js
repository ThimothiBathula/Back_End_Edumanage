// 🔐 LOW-02: Never run seed in production
if (process.env.NODE_ENV === "production") {
  console.error("[FATAL] Seed script must not run in production.");
  process.exit(1);
}

const prisma = require("./config/prisma");
const bcrypt = require("bcryptjs");

async function main() {
  const password = await bcrypt.hash("Admin Password", 10);

  await prisma.user.create({
    data: {
      name: "Thimothi Admin",
      email: "Admin Email",
      password,
      role: "superadmin",
      userCode: "SYS-ADMIN",
      schoolId: null
    }
  });

  console.log("Super Admin created");
}

main();
