// Central configuration. Everything sensitive comes from environment variables;
// nothing secret is committed to the repo (the old build shipped a VAPID private key).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const list = (v, fallback) =>
  (v ?? fallback)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const isProd = process.env.NODE_ENV === 'production';

export const config = {
  isProd,
  port: Number(process.env.PORT || 4000),
  rootDir: path.resolve(here, '..'),

  // Role rules (BRD business rules): fixed admin allow-list, added by an Admin -> Sourcing (FR-43), everyone else -> Supplier.
  adminEmails: list(process.env.ADMIN_EMAILS, 'om.mahindroo@pluckk.co.in,admin@pluckk.co.in'),
  // D-020: emails here must be that domain's Google Workspace accounts; the domain alone gives no role.
  staffDomains: list(process.env.STAFF_DOMAINS, 'pluckk.in,pluckk.co.in'),
  // D-005: named non-Pluckk emails that get Sourcing (e.g. a personal Gmail used for testing).
  sourcingEmails: list(process.env.SOURCING_EMAILS, ''),
  // D-006 / FR-31: one-tap demo accounts, no passcode (owner's call, 2026-12-07). Empty = off.
  demoLogins: list(process.env.DEMO_LOGINS, ''),

  // Storage: MongoDB when MONGODB_URI is set (mandatory in production), else a local JSON file.
  mongoUri: process.env.MONGODB_URI || '',
  mongoDb: process.env.MONGODB_DB || 'pluckk_procurement',
  dataFile: process.env.DATA_FILE || path.resolve(here, '..', 'data', 'db.json'),

  // Auth
  jwtSecret: process.env.JWT_SECRET || '', // generated + persisted on first boot when empty
  sessionHours: Number(process.env.SESSION_HOURS || 720), // FR-46 (D-011): 30 days, renewed on each app open
  otpTtlMinutes: 10,
  otpMaxAttempts: 5,
  otpResendSeconds: 30,
  otpIpLimit: Number(process.env.OTP_IP_LIMIT || 10), // FR-30: per IP per window, per route
  otpIpWindowMs: 10 * 60_000,
  trustProxy: Number(process.env.TRUST_PROXY || 0), // proxy hops in front of the app; 0 = direct
  // In dev the OTP is returned in the API response so you can test without an SMTP server.
  // Never enable this in production.
  otpDevEcho: process.env.OTP_DEV_ECHO === 'true', // T-032: opt-in only; a deploy without NODE_ENV must not show login codes

  // Sign in with Google (D-004): OAuth client ID from Google Cloud Console; not a secret.
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  // D-008 / FR-34: company vendor onboarding form (Zoho); finance approves it. Empty = no form step.
  vendorFormUrl: process.env.VENDOR_FORM_URL ?? 'https://forms.zohopublic.in/haurdikagarwalplu1/form/vendorregistrationpdf1/formperma/4gG49KLvb8y04UH3-VJvr0Y1I2qorLl9qoKtb1y1nUc',

  smtp: {
    url: process.env.SMTP_URL || '', // e.g. smtps://user:pass@smtp.gmail.com:465
    from: process.env.SMTP_FROM || 'Pluckk Procurement <no-reply@pluckk.in>',
  },

  // Web Push (VAPID). Generated + persisted on first boot when empty.
  vapidPublic: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivate: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || 'mailto:procurement@pluckk.in',

  // Admin-only "reset demo data" button.
  demoMode: process.env.DEMO_MODE ? process.env.DEMO_MODE === 'true' : !isProd,

  // How often the scheduler checks whether the bidding window must close.
  schedulerMs: Number(process.env.SCHEDULER_MS || 10_000),
};
