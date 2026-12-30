import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

// Load root .env if present, then server/.env
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

const DEFAULT_OUTBOX_KEY_HEX = '9f4a2e8c1d7b6035a8e41c92d3b75e0a6c8f1d4e2a9b7c305e8a1d4f6b2c9e70';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_URL: z.string().default('http://localhost:5173'),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/proofchain'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default('dev-proofchain-jwt-secret-change-in-prod'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  MAGIC_LINK_SECRET: z
    .string()
    .min(16, 'MAGIC_LINK_SECRET must be at least 16 characters')
    .default('dev-proofchain-magic-link-secret-change-in-prod'),
  MAGIC_LINK_EXPIRES_IN: z.string().default('72h'),
  DEFAULT_MAGIC_LINK_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  LEDGER_SECRET: z
    .string()
    .min(16, 'LEDGER_SECRET must be at least 16 characters')
    .default('dev-proofchain-hmac-ledger-secret-change-in-prod'),
  LEDGER_KEY_ID: z.string().trim().min(1).max(32).default('v1'),
  MAIL_OUTBOX_KEY: z.string().trim().min(32).default(DEFAULT_OUTBOX_KEY_HEX),
  MAIL_OUTBOX_KEY_ID: z.string().trim().min(1).max(32).default('m1'),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  MAIL_FROM: z.string().trim().default('ProofChain Verification <noreply@proofchain.local>'),
  INTERNAL_TICK_SECRET: z.string().optional().default(''),
  DEMO_MODE: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true'),
  ENABLE_SUPPLIER_STEP_UP: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true'),
  CLOUDINARY_CLOUD_NAME: z.string().optional().default(''),
  CLOUDINARY_API_KEY: z.string().optional().default(''),
  CLOUDINARY_API_SECRET: z.string().optional().default(''),
  DEFAULT_DISPUTE_SLA_DAYS: z.coerce.number().int().positive().default(5),
  ENABLE_AI_ASSIST: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true'),
  AI_VISION_API_KEY: z.string().optional().default(''),
  ENFORCE_PROD_GUARDS: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v.toLowerCase() !== 'false'),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v.toLowerCase() === 'true')),
  LEDGER_KEYRING_JSON: z.string().optional().default(''),
  ANCHOR_SIGNING_KEY: z.string().optional().default(''),
  ANCHOR_KEY_ID: z.string().trim().min(1).max(64).default('anchor-v1'),
  ANCHOR_KEYRING_JSON: z.string().optional().default(''),
  ANCHOR_PROVIDER: z.enum(['rfc3161', 'local_file']).optional(),
  TSA_URL: z.string().optional().default('https://freetsa.org/tsr'),
  TSA_TRUST_ROOTS_PEM: z.string().optional().default(''),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  ERROR_TRACKING_ENABLED: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v.toLowerCase() === 'true'),
  ERROR_TRACKING_DSN: z.string().optional().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment configuration');
}

export function decodeMailOutboxKey(rawKey: string): Buffer {
  if (/^[a-f0-9]{64}$/i.test(rawKey)) {
    return Buffer.from(rawKey, 'hex');
  }
  const b64 = Buffer.from(rawKey, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  const utf8 = Buffer.from(rawKey, 'utf8');
  if (utf8.length === 32) {
    return utf8;
  }
  throw new Error(
    'MAIL_OUTBOX_KEY must decode to exactly 32 bytes (64 hex chars, base64-encoded 32 bytes, or 32-byte UTF-8 string)',
  );
}

const resolvedOutboxKey = decodeMailOutboxKey(parsed.data.MAIL_OUTBOX_KEY);

// Enforce cryptographic key separation at boot: MAIL_OUTBOX_KEY must never reuse LEDGER_SECRET or JWT secrets
const forbiddenSecrets = [
  parsed.data.LEDGER_SECRET,
  parsed.data.JWT_SECRET,
  parsed.data.MAGIC_LINK_SECRET,
];
for (const secret of forbiddenSecrets) {
  const secretHash = crypto.createHash('sha256').update(secret).digest();
  const outboxHash = crypto.createHash('sha256').update(resolvedOutboxKey).digest();
  if (parsed.data.MAIL_OUTBOX_KEY === secret || crypto.timingSafeEqual(secretHash, outboxHash)) {
    throw new Error(
      'MAIL_OUTBOX_KEY must be distinct from LEDGER_SECRET, JWT_SECRET, and MAGIC_LINK_SECRET',
    );
  }
}

export const env = {
  ...parsed.data,
  MAIL_OUTBOX_KEY_BUFFER: resolvedOutboxKey,
};

let testKeyringOverrides: Record<string, string> | null = null;
let testActiveLedgerKey: { keyId: string; secret: string } | null = null;

export function setTestLedgerKeyringOverrides(
  keyring: Record<string, string> | null,
  active?: { keyId: string; secret: string } | null,
): void {
  testKeyringOverrides = keyring;
  testActiveLedgerKey = active ?? null;
}

export function getActiveLedgerSigningKey(): { keyId: string; secret: string } {
  if (testActiveLedgerKey) {
    return testActiveLedgerKey;
  }
  return {
    keyId: env.LEDGER_KEY_ID,
    secret: env.LEDGER_SECRET,
  };
}

export function getLedgerSecretForKeyId(keyId: string): string | null {
  if (testKeyringOverrides) {
    return Object.prototype.hasOwnProperty.call(testKeyringOverrides, keyId)
      ? (testKeyringOverrides[keyId] ?? null)
      : null;
  }
  if (testActiveLedgerKey && testActiveLedgerKey.keyId === keyId) {
    return testActiveLedgerKey.secret;
  }
  if (env.LEDGER_KEYRING_JSON) {
    try {
      const parsedRing = JSON.parse(env.LEDGER_KEYRING_JSON) as Record<string, unknown>;
      if (typeof parsedRing[keyId] === 'string' && parsedRing[keyId].length > 0) {
        return parsedRing[keyId] as string;
      }
    } catch {
      // Ignore malformed optional override JSON here; prod guards validate separately if enabled
    }
  }
  if (keyId === env.LEDGER_KEY_ID) {
    return env.LEDGER_SECRET;
  }
  return null;
}
