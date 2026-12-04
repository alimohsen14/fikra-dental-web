// Central place to read secrets/settings. Fails fast at startup instead of at the first login.
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not set. Check apps/api/.env');
  }
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && (secret.length < 32 || secret.startsWith('change-me'))) {
    throw new Error('JWT_SECRET is too weak for production (need 32+ random chars).');
  }
  return secret;
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

// Comma-separated list of allowed web origins, e.g. "https://app.example.com".
export function getCorsOrigins(): string[] {
  return (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

// 32 random bytes (base64) used to encrypt two-factor secrets in the database.
// Generate one with: openssl rand -base64 32
export function getTotpKey(): Buffer {
  const raw = process.env.TOTP_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error('TOTP_ENCRYPTION_KEY is not set. Check apps/api/.env');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('TOTP_ENCRYPTION_KEY must be 32 random bytes in base64 (openssl rand -base64 32)');
  }
  return key;
}

// Where uploaded files (clinic logos) are stored. Must be a persistent disk/volume in production.
export function getUploadDir(): string {
  return process.env.UPLOAD_DIR ?? './uploads';
}

// How long before an appointment the WhatsApp confirmation goes out. An appointment booked with LESS than this
// left is confirmed straight away; one booked earlier waits as PENDING until the message is sent and answered.
// 0 turns the whole rule off (used by tests).
export function getConfirmWindowHours(): number {
  const raw = process.env.AUTO_CONFIRM_WINDOW_HOURS;
  if (raw === undefined || raw.trim() === '') return 24;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error('AUTO_CONFIRM_WINDOW_HOURS must be a number of hours (0 turns it off)');
  return n;
}

// TEST ONLY: send the confirmation of every waiting appointment at once (within a minute) instead of waiting for the window.
export function isSendImmediately(): boolean {
  return process.env.WHATSAPP_SEND_IMMEDIATELY === '1';
}

// "dummy" records messages without sending anything. "meta" (WhatsApp Cloud API) comes with the real connection.
export function getWhatsappProvider(): string {
  return process.env.WHATSAPP_PROVIDER ?? 'dummy';
}

// The background sender runs once a minute. Tests switch it off and call it directly.
export function isMessageSchedulerOn(): boolean {
  return (process.env.MESSAGE_SCHEDULER ?? 'on') !== 'off';
}

// The owner must accept the terms before using the system. Tests switch this off (and test it directly).
export function isTermsEnforced(): boolean {
  return (process.env.TERMS_ENFORCED ?? 'true') !== 'false';
}

/** Where the booking page lives; the WhatsApp reply links to it. */
export function getPublicWebUrl(): string {
  return (process.env.PUBLIC_WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

// ------------------------------------------------------------------ server and database

/** 1 only behind a reverse proxy, so the real client IP is used (rate limits). */
export function isTrustProxy(): boolean {
  return process.env.TRUST_PROXY === '1';
}

export function getPort(): number | string {
  return process.env.PORT ?? 3000;
}

/** Network address the API listens on. Production: 127.0.0.1, so only the reverse proxy (Caddy) can reach it. */
export function getHost(): string | undefined {
  return process.env.LISTEN_HOST?.trim() || undefined;
}

/** vitest sets NODE_ENV=test; the request limits are off there (tests log in many times from one IP). */
export function isTest(): boolean {
  return process.env.NODE_ENV === 'test';
}

/** Owner role: migrations, login, tokens, platform admin. */
export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Check apps/api/.env');
  return url;
}

/** Restricted role used for all clinic data (Row Level Security applies). */
export function getTenantDatabaseUrl(): string {
  const url = process.env.TENANT_DATABASE_URL;
  if (!url) throw new Error('TENANT_DATABASE_URL is not set. Check apps/api/.env');
  return url;
}

// ------------------------------------------------------------------ WhatsApp Cloud API (Meta)

export function getMetaWhatsappConfig() {
  return {
    token: process.env.META_WA_TOKEN,
    phoneNumberId: process.env.META_WA_PHONE_NUMBER_ID,
    version: process.env.META_WA_API_VERSION ?? 'v21.0',
    // "text": normal text (works only after the patient wrote to the number in the last 24h - fine for tests).
    // "template": an approved template with ONE variable that holds the message text (what production uses).
    mode: process.env.META_WA_CONFIRM_MODE ?? 'text',
    template: process.env.META_WA_TEMPLATE_NAME ?? '',
    lang: process.env.META_WA_TEMPLATE_LANG ?? 'ar',
    templateButtons: process.env.META_WA_TEMPLATE_BUTTONS === '1',
  };
}

/** Webhook: the verify token typed in the Meta dashboard, and the app secret that signs each call. */
export function getMetaWebhookConfig(): { verifyToken: string | undefined; appSecret: string | undefined } {
  return { verifyToken: process.env.META_WA_VERIFY_TOKEN, appSecret: process.env.META_WA_APP_SECRET };
}

/** Clinic that receives messages from an unknown number (when it cannot be matched to one clinic). */
export function getMetaDefaultClinicId(): string | null {
  return process.env.META_WA_DEFAULT_CLINIC_ID ?? null;
}
