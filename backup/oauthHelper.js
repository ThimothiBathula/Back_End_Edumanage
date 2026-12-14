require("dotenv").config();

const { google } = require("googleapis");
const { generateEncryptionKey } = require("./crypto");
const { DRIVE_SCOPES } = require("./googleDrive");

function getOAuthClient() {
  const clientId = String(process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || "").trim();
  const redirectUri = String(
    process.env.GOOGLE_REDIRECT_URI || "https://developers.google.com/oauthplayground"
  ).trim();

  if (!clientId || !clientSecret) {
    throw new Error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET before running OAuth setup.");
  }

  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}

async function main() {
  const cmd = process.argv[2];

  if (cmd === "generate-key") {
    console.log(`BACKUP_ENCRYPTION_KEY="${generateEncryptionKey()}"`);
    return;
  }

  if (cmd === "auth-url") {
    const client = getOAuthClient();
    const url = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: DRIVE_SCOPES,
    });
    console.log("Open this URL in your browser and authorize Google Drive access:\n");
    console.log(url);
    return;
  }

  if (cmd === "exchange") {
    const codeArg = process.argv.find((a) => a.startsWith("--code="));
    const code = codeArg ? codeArg.slice("--code=".length).trim() : "";
    if (!code) {
      throw new Error("Provide authorization code via --code=YOUR_AUTH_CODE");
    }
    const client = getOAuthClient();
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) {
      throw new Error(
        "Google did not return a refresh_token. Revoke previous app consent or re-run auth-url with prompt=consent."
      );
    }
    console.log(`GOOGLE_REFRESH_TOKEN="${tokens.refresh_token}"`);
    return;
  }

  console.error("Usage:");
  console.error("  node backup/oauthHelper.js generate-key");
  console.error("  node backup/oauthHelper.js auth-url");
  console.error("  node backup/oauthHelper.js exchange --code=<AUTH_CODE>");
  process.exit(1);
}

main().catch((err) => {
  console.error(`[OAuth Helper Error] ${err.message}`);
  process.exit(1);
});
