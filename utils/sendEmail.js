const nodemailer = require("nodemailer");

function buildTransporter() {
  const user = (process.env.EMAIL_USER || "").trim();
  const rawPass = (process.env.EMAIL_PASS || "").trim();
  const host = (process.env.EMAIL_HOST || "").trim();

  if (host) {
    const port = Number(process.env.EMAIL_PORT || 587);
    const secure = process.env.EMAIL_SECURE === "true" || port === 465;
    return nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user && rawPass ? { user, pass: rawPass } : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  }

  // Gmail App Passwords are often copied with spaces (16 chars in 4-char groups); strip whitespace safely.
  const pass = rawPass.replace(/\s+/g, "");
  return nodemailer.createTransport({
    service: "gmail",
    auth: {
      user,
      pass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
}

const transporter = buildTransporter();

/**
 * sendEmail — sends a branded HTML email from EduManage
 * @param {string} to      recipient email
 * @param {string} subject email subject line
 * @param {string} text    plain-text fallback
 * @param {string} html    optional HTML body (if omitted, text is wrapped in basic HTML)
 */
exports.sendEmail = async (to, subject, text, html) => {
  const fromUser = (process.env.EMAIL_USER || "").trim() || "noreply@edumanage.local";
  const htmlBody = html || `
    <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:520px;margin:0 auto;background:#f8fafc;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
      <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:28px 32px;">
        <h1 style="color:#fff;margin:0;font-size:22px;letter-spacing:-0.5px;">🎓 EduManage</h1>
        <p style="color:#c7d2fe;margin:4px 0 0;font-size:13px;">School Management System</p>
      </div>
      <div style="padding:32px;">
        <p style="color:#1e293b;font-size:15px;margin:0 0 24px;">${text}</p>
        <p style="color:#64748b;font-size:12px;margin:24px 0 0;border-top:1px solid #e2e8f0;padding-top:16px;">
          This is an automated message from EduManage. Do not reply to this email.
        </p>
      </div>
    </div>`;

  await transporter.sendMail({
    from: `"EduManage" <${fromUser}>`,
    to,
    subject,
    text,
    html: htmlBody,
  });
};