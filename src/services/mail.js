// Outgoing email. Works only when SMTP_URL is set (for example
// smtps://user:pass@smtp.example.com:465); otherwise send() reports that no
// email was sent and the caller shows the link to copy instead.
const nodemailer = require('nodemailer');

let transport = null;
const configured = () => Boolean(process.env.SMTP_URL);

async function send({ to, subject, text, html }) {
  if (!configured() || !to) return false;
  transport ||= nodemailer.createTransport(process.env.SMTP_URL);
  await transport.sendMail({ from: process.env.MAIL_FROM || 'WorkDesk <no-reply@localhost>', to, subject, text, html });
  return true;
}

// Absolute base URL for links in emails and copied links.
function baseUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return `http://localhost:${process.env.PORT || 3000}`;
}

module.exports = { send, configured, baseUrl };
