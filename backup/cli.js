require("dotenv").config();

const { runBackupJob } = require("./backupService");
const { redactSecrets } = require("./config");

function parseArgs(argv) {
  const opts = { tier: "auto", skipRetention: false };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith("--tier=")) {
      opts.tier = arg.split("=")[1].trim();
    } else if (arg === "--skip-retention") {
      opts.skipRetention = true;
    }
  }
  return opts;
}

async function main() {
  const args = parseArgs(process.argv);
  try {
    const summary = await runBackupJob(args);
    console.log(
      JSON.stringify({
        status: "ok",
        runId: summary.runId,
        tiers: summary.tiers,
        uploads: summary.uploads.map((u) => ({
          tier: u.tier,
          fileId: u.fileId,
          name: u.name,
          size: u.size,
          sha256: u.sha256Checksum,
        })),
        retention: summary.retentionResults.map((r) => ({
          tier: r.tier,
          deletedCount: r.deletedCount,
          latestVerifiedProtectedId: r.latestVerifiedProtectedId,
        })),
      })
    );
    process.exit(0);
  } catch (err) {
    console.error(`[Backup Failed] ${redactSecrets(err.message || String(err))}`);
    process.exit(1);
  }
}

main();
