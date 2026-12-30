import crypto from 'crypto';
import { decodeMailOutboxKey, env } from './env';

export interface ProdGuardConfig {
  nodeEnv: string;
  enforceProdGuards: boolean;
  cloudinaryCloudName: string;
  cloudinaryApiKey: string;
  cloudinaryApiSecret: string;
  smtpHost: string;
  demoMode: boolean;
  ledgerSecret: string;
  mailOutboxKey: string;
  jwtSecret: string;
  magicLinkSecret: string;
  internalTickSecret: string;
  anchorSigningKey: string;
  anchorKeyId: string;
  clientUrl: string;
  cookieSecure: boolean;
}

export class ProductionGuardError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ProductionGuardError';
    this.code = code;
  }
}

export function normalizePemNewlines(raw: string): string {
  return raw.includes('\\n') && !raw.includes('\n') ? raw.replace(/\\n/g, '\n') : raw;
}

/**
 * Enforces strict production readiness guards when `NODE_ENV=production` and
 * `ENFORCE_PROD_GUARDS` is enabled (default true).
 * Symmetric 32-byte length and distinctness checks apply strictly to symmetric secrets;
 * `ANCHOR_SIGNING_KEY` is validated as an asymmetric Ed25519 private key alongside `ANCHOR_KEY_ID`.
 */
export function assertProductionBootGuards(cfg: ProdGuardConfig): void {
  if (cfg.nodeEnv !== 'production' || !cfg.enforceProdGuards) {
    return;
  }

  if (
    !cfg.cloudinaryCloudName?.trim() ||
    !cfg.cloudinaryApiKey?.trim() ||
    !cfg.cloudinaryApiSecret?.trim()
  ) {
    throw new ProductionGuardError(
      'PROD_GUARD_STORAGE_LOCAL',
      'Refusing production boot: local upload fallback is disallowed; configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.',
    );
  }

  if (!cfg.smtpHost?.trim()) {
    throw new ProductionGuardError(
      'PROD_GUARD_SMTP_MISSING',
      'Refusing production boot: SMTP_HOST must be configured in production.',
    );
  }

  if (cfg.demoMode) {
    throw new ProductionGuardError(
      'PROD_GUARD_DEMO_MODE',
      'Refusing production boot: DEMO_MODE must be false in production.',
    );
  }

  const symmetricSecrets: Array<{ name: string; raw: string; bytes: Buffer }> = [];

  const requiredStringSecrets: Array<[string, string]> = [
    ['LEDGER_SECRET', cfg.ledgerSecret],
    ['JWT_SECRET', cfg.jwtSecret],
    ['MAGIC_LINK_SECRET', cfg.magicLinkSecret],
    ['INTERNAL_TICK_SECRET', cfg.internalTickSecret],
  ];

  for (const [name, value] of requiredStringSecrets) {
    const trimmed = value?.trim() ?? '';
    const buf = Buffer.from(trimmed, 'utf8');
    if (buf.length < 32) {
      throw new ProductionGuardError(
        `PROD_GUARD_SECRET_SHORT_${name}`,
        `Refusing production boot: symmetric secret ${name} must be at least 32 bytes.`,
      );
    }
    symmetricSecrets.push({ name, raw: trimmed, bytes: buf });
  }

  let outboxBytes: Buffer;
  try {
    outboxBytes = decodeMailOutboxKey(cfg.mailOutboxKey?.trim() ?? '');
  } catch {
    throw new ProductionGuardError(
      'PROD_GUARD_SECRET_SHORT_MAIL_OUTBOX_KEY',
      'Refusing production boot: MAIL_OUTBOX_KEY must decode to 32 bytes.',
    );
  }
  if (outboxBytes.length !== 32) {
    throw new ProductionGuardError(
      'PROD_GUARD_SECRET_SHORT_MAIL_OUTBOX_KEY',
      'Refusing production boot: MAIL_OUTBOX_KEY must decode to 32 bytes.',
    );
  }
  symmetricSecrets.push({
    name: 'MAIL_OUTBOX_KEY',
    raw: cfg.mailOutboxKey.trim(),
    bytes: outboxBytes,
  });

  // Verify mutual distinctness across symmetric secrets only
  for (let i = 0; i < symmetricSecrets.length; i += 1) {
    for (let j = i + 1; j < symmetricSecrets.length; j += 1) {
      const a = symmetricSecrets[i]!;
      const b = symmetricSecrets[j]!;
      const hashA = crypto.createHash('sha256').update(a.bytes).digest();
      const hashB = crypto.createHash('sha256').update(b.bytes).digest();
      if (a.raw === b.raw || crypto.timingSafeEqual(hashA, hashB)) {
        throw new ProductionGuardError(
          'PROD_GUARD_SECRETS_NOT_DISTINCT',
          `Refusing production boot: ${a.name} and ${b.name} must be distinct symmetric secrets.`,
        );
      }
    }
  }

  // Validate Ed25519 anchoring private key and keyId separately from symmetric secrets
  if (!cfg.anchorKeyId?.trim()) {
    throw new ProductionGuardError(
      'PROD_GUARD_ANCHOR_KEY_ID_MISSING',
      'Refusing production boot: ANCHOR_KEY_ID must be configured.',
    );
  }

  const rawAnchorPem = normalizePemNewlines(cfg.anchorSigningKey?.trim() ?? '');
  if (!rawAnchorPem) {
    throw new ProductionGuardError(
      'PROD_GUARD_ANCHOR_KEY_INVALID',
      'Refusing production boot: ANCHOR_SIGNING_KEY (Ed25519 private key PEM) is required.',
    );
  }
  try {
    const keyObj = crypto.createPrivateKey(rawAnchorPem);
    if (keyObj.asymmetricKeyType !== 'ed25519') {
      throw new ProductionGuardError(
        'PROD_GUARD_ANCHOR_KEY_INVALID',
        `Refusing production boot: ANCHOR_SIGNING_KEY must be an Ed25519 key (got ${keyObj.asymmetricKeyType ?? 'unknown'}).`,
      );
    }
  } catch (err) {
    if (err instanceof ProductionGuardError) throw err;
    throw new ProductionGuardError(
      'PROD_GUARD_ANCHOR_KEY_INVALID',
      'Refusing production boot: ANCHOR_SIGNING_KEY could not be parsed as a valid Ed25519 private key.',
    );
  }

  const originStr = cfg.clientUrl?.trim() ?? '';
  if (!originStr || originStr === '*') {
    throw new ProductionGuardError(
      'PROD_GUARD_CORS_NOT_EXPLICIT',
      'Refusing production boot: CLIENT_URL CORS origin must be explicitly configured (wildcards disallowed).',
    );
  }
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originStr);
  } catch {
    throw new ProductionGuardError(
      'PROD_GUARD_CORS_NOT_EXPLICIT',
      'Refusing production boot: CLIENT_URL must be a valid URL origin.',
    );
  }
  if (
    parsedOrigin.hostname === 'localhost' ||
    parsedOrigin.hostname === '127.0.0.1' ||
    parsedOrigin.protocol !== 'https:'
  ) {
    throw new ProductionGuardError(
      'PROD_GUARD_CORS_NOT_EXPLICIT',
      'Refusing production boot: CLIENT_URL must be a non-localhost HTTPS origin.',
    );
  }

  if (!cfg.cookieSecure) {
    throw new ProductionGuardError(
      'PROD_GUARD_COOKIES_INSECURE',
      'Refusing production boot: cookies must be marked Secure in production.',
    );
  }
}

export function validateProductionBootGuards(): void {
  assertProductionBootGuards({
    nodeEnv: env.NODE_ENV,
    enforceProdGuards: env.ENFORCE_PROD_GUARDS,
    cloudinaryCloudName: env.CLOUDINARY_CLOUD_NAME,
    cloudinaryApiKey: env.CLOUDINARY_API_KEY,
    cloudinaryApiSecret: env.CLOUDINARY_API_SECRET,
    smtpHost: env.SMTP_HOST,
    demoMode: env.DEMO_MODE,
    ledgerSecret: env.LEDGER_SECRET,
    mailOutboxKey: env.MAIL_OUTBOX_KEY,
    jwtSecret: env.JWT_SECRET,
    magicLinkSecret: env.MAGIC_LINK_SECRET,
    internalTickSecret: env.INTERNAL_TICK_SECRET,
    anchorSigningKey: env.ANCHOR_SIGNING_KEY,
    anchorKeyId: env.ANCHOR_KEY_ID,
    clientUrl: env.CLIENT_URL,
    cookieSecure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
  });
}
