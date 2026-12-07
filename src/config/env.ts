import "dotenv/config";
import os from "node:os";
import path from "node:path";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

/** CLOUDINARY_URL=cloudinary://<key>:<secret>@<cloud> or the three parts. */
function cloudinaryConfig() {
  let cloudName = process.env.CLOUDINARY_CLOUD_NAME ?? "";
  let apiKey = process.env.CLOUDINARY_API_KEY ?? "";
  let apiSecret = process.env.CLOUDINARY_API_SECRET ?? "";
  const url = process.env.CLOUDINARY_URL;
  if (url) {
    try {
      const u = new URL(url);
      cloudName ||= u.hostname;
      apiKey ||= decodeURIComponent(u.username);
      apiSecret ||= decodeURIComponent(u.password);
    } catch {
      /* ignore a malformed URL; the parts above still apply */
    }
  }
  return {
    cloudName,
    apiKey,
    apiSecret,
    folder: process.env.CLOUDINARY_FOLDER ?? "veterinary-khata/animals",
  };
}

const nodeEnv = process.env.NODE_ENV ?? "development";
const isProduction = nodeEnv === "production";

const isVercel = Boolean(process.env.VERCEL);

const jwtSecret =
  process.env.JWT_SECRET ?? (isProduction ? "" : "dev-only-change-me");
/**
 * Set-up problems are reported on each request (and by /api/healthz) rather
 * than thrown here: a throw at import time takes the whole serverless
 * function down with a bare 500.
 */
const configError =
  isProduction && jwtSecret.length < 32
    ? "JWT_SECRET must be set to at least 32 characters in production"
    : "";

export const env = {
  nodeEnv,
  isProduction,
  isVercel,
  configError,
  port: Number(process.env.PORT) || 5000,
  mongoUri: required("MONGODB_URI", "mongodb://127.0.0.1:27017/vet"),
  clientOrigins: (process.env.CLIENT_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  appUrl: process.env.APP_URL ?? "http://localhost:3000",

  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "7d",
  cookieName: process.env.AUTH_COOKIE_NAME ?? "vet_token",
  cookieSecure: process.env.COOKIE_SECURE
    ? process.env.COOKIE_SECURE === "true"
    : isProduction,

  adminEmail: (process.env.ADMIN_EMAIL ?? "admin@gmail.com").toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD ?? "admin@123",
  adminName: process.env.ADMIN_NAME ?? "Farm Owner",

  // Vercel's disk is read-only except /tmp (and /tmp is not kept between runs).
  uploadDir:
    process.env.UPLOAD_DIR ??
    (isVercel ? path.join(os.tmpdir(), "uploads") : "uploads"),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB) || 5,

  smtp: {
    host: process.env.SMTP_HOST ?? "",
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === "true",
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
    from: process.env.MAIL_FROM ?? process.env.SMTP_USER ?? "",
  },

  vapid: {
    publicKey: process.env.VAPID_PUBLIC_KEY ?? "",
    privateKey: process.env.VAPID_PRIVATE_KEY ?? "",
    subject: process.env.VAPID_SUBJECT ?? "mailto:admin@example.com",
  },

  // Meta WhatsApp Business Cloud API (optional channel)
  whatsapp: {
    // "linked": a WhatsApp number linked like WhatsApp Web (Baileys, unofficial).
    // "cloud": Meta's WhatsApp Business Cloud API (official, needs templates).
    provider: (process.env.WHATSAPP_PROVIDER ??
      (process.env.WHATSAPP_TOKEN ? "cloud" : "linked")) as "linked" | "cloud",
    sessionDir: process.env.WHATSAPP_SESSION_DIR ?? ".wa_session",
    token: process.env.WHATSAPP_TOKEN ?? "",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    apiVersion: process.env.WHATSAPP_API_VERSION ?? "v22.0",
    template: process.env.WHATSAPP_TEMPLATE ?? "farm_reminder",
    templateLanguage: process.env.WHATSAPP_TEMPLATE_LANG ?? "en",
  },

  // Photo storage. Set these (or CLOUDINARY_URL) to keep photos on Cloudinary;
  // otherwise they are saved to UPLOAD_DIR on the server's disk.
  cloudinary: cloudinaryConfig(),

  /** Vercel Cron sends it as "Authorization: Bearer <secret>". */
  cronSecret: process.env.CRON_SECRET ?? "",

  schedulerIntervalMinutes:
    Number(process.env.SCHEDULER_INTERVAL_MINUTES) || 15,
  // Vercel is serverless — interval jobs do not stay running between requests.
  schedulerEnabled:
    process.env.SCHEDULER_ENABLED === "true"
      ? true
      : process.env.SCHEDULER_ENABLED === "false" || isVercel
        ? false
        : true,
};
