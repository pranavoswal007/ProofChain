import type mongoose from 'mongoose';
import {
  PurchaseOrder,
  SecurityEvent,
  type ISecurityEvent,
  type SecurityEventType,
  type UserRole,
} from '../models';
import { emitSecurityIntegrityAlert } from '../sockets';
import { AppError, badRequest, notFound } from '../utils/AppError';
import { constantTimeHexEquals, GENESIS_PREV_HASH, sha256 } from '../utils/crypto';
import { verifyChain, type VerifyChainResult } from './ledger.service';
import { createStructuredNotification } from './notification.service';

export interface IntegrityStatusSummary {
  valid: boolean;
  brokenAtIndex: number | null;
  observedHeadHash?: string | null;
  reason?: string;
  acknowledged: boolean;
  acknowledgementReason?: string | null;
  acknowledgedAt?: string | null;
  acknowledgedBy?: string | null;
}

export interface VerifySecurityChainResult {
  valid: boolean;
  brokenAtIndex: number | null;
  totalEvents: number;
  reason?: string;
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

export function computeSecurityEventHash(params: {
  orgId: string;
  seq: number;
  eventType: SecurityEventType;
  poId: string;
  disputeId?: string | null;
  brokenAtIndex?: number | null;
  observedHeadHash?: string | null;
  reason: string;
  actorId?: string | null;
  acknowledgementReason?: string | null;
  timestampIso: string;
  prevHash: string;
}): string {
  const canonical = JSON.stringify({
    orgId: params.orgId,
    seq: params.seq,
    eventType: params.eventType,
    poId: params.poId,
    disputeId: params.disputeId ?? null,
    brokenAtIndex: params.brokenAtIndex ?? null,
    observedHeadHash: params.observedHeadHash ?? null,
    reason: params.reason,
    actorId: params.actorId ?? null,
    acknowledgementReason: params.acknowledgementReason ?? null,
    timestampIso: params.timestampIso,
    prevHash: params.prevHash,
  });
  return sha256(canonical);
}

/**
 * Appends an immutable, hash-linked record to `security_events` per organization.
 */
export async function appendSecurityEvent(params: {
  orgId: mongoose.Types.ObjectId | string;
  poId: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
  eventType: SecurityEventType;
  brokenAtIndex?: number | null;
  observedHeadHash?: string | null;
  reason: string;
  actorId?: string;
  acknowledgementReason?: string;
}): Promise<ISecurityEvent> {
  await SecurityEvent.init();
  const orgStr = params.orgId.toString();
  const poStr = params.poId.toString();
  const disputeStr = params.disputeId ? params.disputeId.toString() : null;

  for (let attempt = 0; attempt < 25; attempt += 1) {
    const last = await SecurityEvent.findOne({ orgId: params.orgId }).sort({ seq: -1 }).lean();
    const seq = last ? last.seq + 1 : 0;
    const prevHash = last ? last.hash : GENESIS_PREV_HASH;
    const timestampIso = new Date().toISOString();
    const observedHeadHash = params.observedHeadHash ?? null;

    const hash = computeSecurityEventHash({
      orgId: orgStr,
      seq,
      eventType: params.eventType,
      poId: poStr,
      disputeId: disputeStr,
      brokenAtIndex: params.brokenAtIndex ?? null,
      observedHeadHash,
      reason: params.reason.trim(),
      actorId: params.actorId ?? null,
      acknowledgementReason: params.acknowledgementReason?.trim() ?? null,
      timestampIso,
      prevHash,
    });

    try {
      return await SecurityEvent.create({
        orgId: params.orgId,
        poId: params.poId,
        ...(params.disputeId ? { disputeId: params.disputeId } : {}),
        eventType: params.eventType,
        brokenAtIndex: params.brokenAtIndex ?? null,
        observedHeadHash,
        reason: params.reason.trim(),
        ...(params.actorId ? { actorId: params.actorId } : {}),
        ...(params.acknowledgementReason
          ? { acknowledgementReason: params.acknowledgementReason.trim() }
          : {}),
        seq,
        timestampIso,
        prevHash,
        hash,
      });
    } catch (err) {
      if (isDuplicateKeyError(err) && attempt < 24) {
        await new Promise((r) => setTimeout(r, 5 + Math.random() * 15));
        continue;
      }
      throw err;
    }
  }

  throw new Error('Failed to append security event after concurrency retries');
}

/**
 * Verifies the hash-linked append-only `security_events` chain for an organization.
 */
export async function verifySecurityEventsChain(
  orgId: mongoose.Types.ObjectId | string,
): Promise<VerifySecurityChainResult> {
  const events = await SecurityEvent.find({ orgId }).sort({ seq: 1 }).lean();
  if (events.length === 0) {
    return { valid: true, brokenAtIndex: null, totalEvents: 0 };
  }

  for (let i = 0; i < events.length; i += 1) {
    const evt = events[i]!;
    const expectedPrev = i === 0 ? GENESIS_PREV_HASH : events[i - 1]!.hash;

    if (evt.seq !== i) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        reason: `security_events sequence gap at index ${i}: expected seq ${i}, got ${evt.seq}`,
      };
    }

    if (!constantTimeHexEquals(evt.prevHash, expectedPrev)) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        reason: `security_events prevHash mismatch at index ${i}`,
      };
    }

    const expectedHash = computeSecurityEventHash({
      orgId: evt.orgId.toString(),
      seq: evt.seq,
      eventType: evt.eventType,
      poId: evt.poId.toString(),
      disputeId: evt.disputeId ? evt.disputeId.toString() : null,
      brokenAtIndex: evt.brokenAtIndex ?? null,
      observedHeadHash: evt.observedHeadHash ?? null,
      reason: evt.reason,
      actorId: evt.actorId ?? null,
      acknowledgementReason: evt.acknowledgementReason ?? null,
      timestampIso: evt.timestampIso,
      prevHash: evt.prevHash,
    });

    if (!constantTimeHexEquals(evt.hash, expectedHash)) {
      return {
        valid: false,
        brokenAtIndex: i,
        totalEvents: events.length,
        reason: `security_events hash mismatch at index ${i}`,
      };
    }
  }

  return { valid: true, brokenAtIndex: null, totalEvents: events.length };
}

/**
 * Computes current verifyChain() state for a PO alongside any Admin acknowledgement
 * scoped to exact `(chainId=poId, brokenAtIndex, observedHeadHash)` in `security_events`.
 */
export async function getIntegrityStatusForPO(
  poId: mongoose.Types.ObjectId | string,
  orgId: mongoose.Types.ObjectId | string,
  precomputedVerify?: VerifyChainResult,
): Promise<IntegrityStatusSummary> {
  const check = precomputedVerify ?? (await verifyChain(poId));
  if (check.valid) {
    return {
      valid: true,
      brokenAtIndex: null,
      observedHeadHash: check.observedHeadHash ?? null,
      acknowledged: false,
    };
  }

  const scopedHeadHash = check.observedHeadHash ?? check.headHash ?? GENESIS_PREV_HASH;

  const latestAck = await SecurityEvent.findOne({
    orgId,
    poId,
    eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    brokenAtIndex: check.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
  })
    .sort({ seq: -1 })
    .lean();

  const latestDetected = await SecurityEvent.findOne({
    orgId,
    poId,
    eventType: { $in: ['INTEGRITY_FAILURE_DETECTED', 'SCHEDULED_INTEGRITY_SWEEP_FAILED'] },
    brokenAtIndex: check.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
  })
    .sort({ seq: -1 })
    .lean();

  const ackIsCurrent = Boolean(
    latestAck && (!latestDetected || latestAck.seq >= latestDetected.seq),
  );

  return {
    valid: false,
    brokenAtIndex: check.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
    reason: check.reason,
    acknowledged: ackIsCurrent,
    acknowledgementReason: ackIsCurrent ? (latestAck?.acknowledgementReason ?? null) : null,
    acknowledgedAt: ackIsCurrent && latestAck ? latestAck.createdAt.toISOString() : null,
    acknowledgedBy: ackIsCurrent ? (latestAck?.actorId ?? null) : null,
  };
}

/**
 * Records an INTEGRITY_FAILURE_DETECTED (or SCHEDULED_INTEGRITY_SWEEP_FAILED) event in the
 * append-only `security_events` collection if not already logged for the same
 * `(poId, brokenAtIndex, observedHeadHash)` failure tuple, and notifies Admin users.
 */
export async function recordIntegrityFailureDetected(params: {
  orgId: mongoose.Types.ObjectId | string;
  poId: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
  brokenAtIndex: number | null;
  observedHeadHash?: string | null;
  reason: string;
  eventType?: 'INTEGRITY_FAILURE_DETECTED' | 'SCHEDULED_INTEGRITY_SWEEP_FAILED';
}) {
  const evtType = params.eventType ?? 'INTEGRITY_FAILURE_DETECTED';
  const scopedHeadHash = params.observedHeadHash ?? GENESIS_PREV_HASH;

  const recent = await SecurityEvent.findOne({
    orgId: params.orgId,
    poId: params.poId,
    eventType: { $in: ['INTEGRITY_FAILURE_DETECTED', 'SCHEDULED_INTEGRITY_SWEEP_FAILED'] },
    brokenAtIndex: params.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
  })
    .sort({ seq: -1 })
    .lean();

  const recentAck = await SecurityEvent.findOne({
    orgId: params.orgId,
    poId: params.poId,
    eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    brokenAtIndex: params.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
  })
    .sort({ seq: -1 })
    .lean();

  // If already detected OR already acknowledged for exact (brokenAtIndex, observedHeadHash), avoid duplicate noise
  if (recentAck && (!recent || recentAck.seq >= recent.seq)) {
    return recentAck;
  }
  if (recent && (!recentAck || recent.seq > recentAck.seq) && evtType === recent.eventType) {
    return recent;
  }

  const secEvent = await appendSecurityEvent({
    orgId: params.orgId,
    poId: params.poId,
    disputeId: params.disputeId,
    eventType: evtType,
    brokenAtIndex: params.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
    reason: params.reason,
  });

  await createStructuredNotification({
    orgId: params.orgId,
    type: 'INTEGRITY_FAILURE_DETECTED',
    targetRoles: ['Admin'],
    poId: params.poId,
    ...(params.disputeId ? { disputeId: params.disputeId } : {}),
    securityEventId: secEvent._id,
  });

  emitSecurityIntegrityAlert({
    orgId: params.orgId.toString(),
    poId: params.poId.toString(),
    brokenAtIndex: params.brokenAtIndex,
    reason: params.reason,
  });

  return secEvent;
}

/**
 * Records a non-blocking integrity sweep timeout in `security_events` so operators see
 * which PO stalled without halting the batch cursor.
 */
export async function recordIntegritySweepTimeout(params: {
  orgId: mongoose.Types.ObjectId | string;
  poId: mongoose.Types.ObjectId | string;
  timeoutMs: number;
}) {
  return appendSecurityEvent({
    orgId: params.orgId,
    poId: params.poId,
    eventType: 'INTEGRITY_SWEEP_TIMEOUT',
    brokenAtIndex: null,
    observedHeadHash: null,
    reason: `Integrity sweep timed out after ${params.timeoutMs}ms; cursor advanced past PO`,
  });
}

/**
 * Enforces integrity gate before high-trust actions (Resolving Dispute or generating Evidence Pack).
 * Throws 409 INTEGRITY_GATE_BLOCKED if ledger chain is broken and lacks an Admin acknowledgement
 * matching the current `(brokenAtIndex, observedHeadHash)`.
 */
export async function requireIntegrityClearedOrAcked(params: {
  orgId: mongoose.Types.ObjectId | string;
  poId: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
}): Promise<IntegrityStatusSummary> {
  const status = await getIntegrityStatusForPO(params.poId, params.orgId);
  if (status.valid || status.acknowledged) {
    return status;
  }

  await recordIntegrityFailureDetected({
    orgId: params.orgId,
    poId: params.poId,
    disputeId: params.disputeId,
    brokenAtIndex: status.brokenAtIndex,
    observedHeadHash: status.observedHeadHash,
    reason: status.reason ?? 'Hash chain verification failed',
  });

  throw new AppError(
    `Ledger integrity verification failed at seq #${status.brokenAtIndex ?? 0}. An Admin must acknowledge this integrity alert in security_events before proceeding.`,
    409,
    'INTEGRITY_GATE_BLOCKED',
    {
      brokenAtIndex: status.brokenAtIndex,
      observedHeadHash: status.observedHeadHash,
    },
  );
}

/**
 * Admin-only acknowledgement written to `security_events` (NEVER into the broken Event chain),
 * scoped strictly to `(chainId=poId, brokenAtIndex, observedHeadHash)`.
 */
export async function acknowledgePoIntegrityFailure(params: {
  orgId: string;
  poId: string;
  actorId: string;
  actorRole: UserRole;
  reason: string;
}) {
  const po = await PurchaseOrder.findOne({ _id: params.poId, orgId: params.orgId }).lean();
  if (!po) throw notFound('PurchaseOrder');

  const check = await verifyChain(po._id);
  if (check.valid) {
    throw badRequest('Ledger chain is currently valid; no integrity failure to acknowledge');
  }

  const trimmed = params.reason.trim();
  const scopedHeadHash = check.observedHeadHash ?? check.headHash ?? GENESIS_PREV_HASH;
  const secEvent = await appendSecurityEvent({
    orgId: po.orgId,
    poId: po._id,
    eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    brokenAtIndex: check.brokenAtIndex,
    observedHeadHash: scopedHeadHash,
    reason: check.reason ?? 'Chain verification mismatch acknowledged by Admin',
    actorId: params.actorId,
    acknowledgementReason: trimmed,
  });

  await createStructuredNotification({
    orgId: po.orgId,
    type: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    targetRoles: ['Admin', 'Manager'],
    poId: po._id,
    securityEventId: secEvent._id,
  });

  return getIntegrityStatusForPO(po._id, po.orgId, check);
}
