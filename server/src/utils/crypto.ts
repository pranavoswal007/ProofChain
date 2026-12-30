import crypto from 'crypto';
import { env, getLedgerSecretForKeyId } from '../config/env';

/**
 * Produces deterministic JSON with recursively sorted keys so hashing
 * remains identical regardless of MongoDB key ordering or JS object creation order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = sortedKeys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(',')}}`;
}

export function sha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hmacSha256(input: string | Buffer, secret: string = env.LEDGER_SECRET): string {
  return crypto.createHmac('sha256', secret).update(input).digest('hex');
}

export function generateOpaqueToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

/**
 * Constant-time comparison of two SHA-256 hex strings.
 */
export function constantTimeHexEquals(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) {
    return false;
  }
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export const GENESIS_PREV_HASH = '0'.repeat(64);

/**
 * Computes the keyed HMAC-SHA256 ProofChain event hash covering keyId, chainId, seq,
 * type, shipmentId (null-safe), prevHash, canonicalized payload, ISO-8601 ms-precision
 * timestamp, and actor.
 */
export function computeEventHash(params: {
  keyId: string;
  chainId: string;
  seq: number;
  type: string;
  shipmentId?: string | null;
  prevHash: string;
  payload: Record<string, unknown>;
  timestamp: string;
  actor: string;
  secret?: string;
}): string {
  const canonicalShipmentId = params.shipmentId ? String(params.shipmentId) : 'null';
  const canonicalTimestamp = new Date(params.timestamp).toISOString();
  const serializedPayload = canonicalJson(params.payload);
  const signingSecret = params.secret ?? getLedgerSecretForKeyId(params.keyId) ?? env.LEDGER_SECRET;
  return hmacSha256(
    `${params.keyId}:${params.chainId}:${params.seq}:${params.type}:${canonicalShipmentId}:${params.prevHash}:${serializedPayload}:${canonicalTimestamp}:${params.actor}`,
    signingSecret,
  );
}
