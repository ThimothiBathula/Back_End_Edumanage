// Safe isolated test environment variables (never uses or prints production secrets)
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
  ? process.env.JWT_SECRET
  : "test_jwt_secret_key_for_automated_testing_32chars_min";
process.env.CORS_ORIGIN = "http://localhost:5173";
process.env.SMS_PROVIDER = "mock";
delete process.env.BLAND_AI_API_KEY;

// Capture node-cron jobs instead of starting real background timers in Express app tests
global.__capturedCronJobs = [];
jest.mock("node-cron", () => ({
  schedule: jest.fn((expr, fn) => {
    global.__capturedCronJobs.push({ expr, fn });
    return { stop: jest.fn(), start: jest.fn() };
  })
}));
