const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { redactSecrets } = require("./config");

const PG_CUSTOM_MAGIC = Buffer.from("PGDMP", "ascii");

function findBinary(configuredPath, binaryName) {
  if (configuredPath && configuredPath.trim()) {
    return configuredPath.trim();
  }

  // On Windows, look for PG 17+ installations first if PATH holds an older binary
  if (process.platform === "win32") {
    const pgRoots = ["C:\\Program Files\\PostgreSQL", "C:\\Program Files (x86)\\PostgreSQL"];
    for (const root of pgRoots) {
      if (!fs.existsSync(root)) continue;
      const versions = fs
        .readdirSync(root)
        .filter((v) => /^\d+$/.test(v))
        .sort((a, b) => Number(b) - Number(a));
      for (const ver of versions) {
        const candidate = path.join(root, ver, "bin", `${binaryName}.exe`);
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  return binaryName;
}

function getBinaryVersion(binPath) {
  const res = spawnSync(binPath, ["--version"], { encoding: "utf8", shell: false });
  if (res.error) {
    throw new Error(`Unable to execute ${binPath}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`Failed to query ${binPath} --version: ${redactSecrets(res.stderr || "")}`);
  }
  const match = (res.stdout || "").match(/(\d+)(?:\.(\d+))?/);
  return {
    raw: (res.stdout || "").trim(),
    major: match ? Number(match[1]) : null,
  };
}

function runProcess(bin, args, { env = process.env, timeoutMs = 15 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      if (stdout.length < 32768) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < 32768) stderr += d.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to start ${bin}: ${redactSecrets(err.message)}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`${bin} timed out after ${timeoutMs}ms`));
        return;
      }
      if (code !== 0) {
        reject(new Error(`${bin} exited with code ${code}: ${redactSecrets(stderr.trim() || stdout.trim())}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function createCustomDump({ databaseUrl, outputPath, pgDumpBin, timeoutMs }) {
  const bin = findBinary(pgDumpBin || process.env.PG_DUMP_BIN, "pg_dump");
  const versionInfo = getBinaryVersion(bin);

  await runProcess(
    bin,
    [
      `--dbname=${databaseUrl}`,
      "--format=custom",
      "--compress=6",
      "--no-owner",
      "--no-acl",
      `--file=${outputPath}`,
    ],
    {
      env: { ...process.env, PGCONNECT_TIMEOUT: "15" },
      timeoutMs,
    }
  );

  const stat = fs.statSync(outputPath);
  if (stat.size < 16) {
    throw new Error("pg_dump produced an unexpectedly empty backup file.");
  }

  return {
    pgDumpVersion: versionInfo.raw,
    dumpSizeBytes: stat.size,
    outputPath,
  };
}

async function verifyCustomDumpIntegrity({ dumpPath, pgRestoreBin, timeoutMs = 5 * 60 * 1000 }) {
  if (!fs.existsSync(dumpPath)) {
    throw new Error("Dump file does not exist for integrity verification.");
  }
  const stat = fs.statSync(dumpPath);
  if (stat.size < PG_CUSTOM_MAGIC.length) {
    throw new Error("Dump file is too small to be a valid PostgreSQL custom archive.");
  }

  const fd = fs.openSync(dumpPath, "r");
  try {
    const magic = Buffer.alloc(PG_CUSTOM_MAGIC.length);
    fs.readSync(fd, magic, 0, PG_CUSTOM_MAGIC.length, 0);
    if (!magic.equals(PG_CUSTOM_MAGIC)) {
      throw new Error("Backup file failed PGDMP custom format header check.");
    }
  } finally {
    fs.closeSync(fd);
  }

  const bin = findBinary(pgRestoreBin || process.env.PG_RESTORE_BIN, "pg_restore");
  const { stdout } = await runProcess(bin, ["--list", dumpPath], { timeoutMs });
  const tocLines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith(";"));

  if (tocLines.length === 0) {
    throw new Error("pg_restore --list returned zero archive entries; dump may be incomplete.");
  }

  return {
    verified: true,
    tocEntries: tocLines.length,
    dumpSizeBytes: stat.size,
  };
}

module.exports = {
  findBinary,
  getBinaryVersion,
  createCustomDump,
  verifyCustomDumpIntegrity,
};
