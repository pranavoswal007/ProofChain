import type mongoose from 'mongoose';
import { PurchaseOrder, SecurityEvent, type UserRole } from '../models';
import { emitSecurityIntegrityAlert } from '../sockets';
import { AppError, badRequest, notFound } from '../utils/AppError';
import { verifyChain, type VerifyChainResult } from './ledger.service';
import { createStructuredNotification } from './notification.service';

export interface IntegrityStatusSummary {
  valid: boolean;
  brokenAtIndex: number | null;
  reason?: string;
  acknowledged: boolean;
  acknowledgementReason?: string | null;
  acknowledgedAt?: string | null;
  acknowledgedBy?: string | null;
}

/**
 * Computes current verifyChain() state for a PO alongside any Admin acknowledgement
 * recorded in the separate append-only `security_events` collection AFTER the most recent
 * integrity failure detection (or matching the current brokenAtIndex).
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
      acknowledged: false,
    };
  }

  const latestAck = await SecurityEvent.findOne({
    orgId,
    poId,
    eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    brokenAtIndex: check.brokenAtIndex,
  })
    .sort({ createdAt: -1 })
    .lean();

  const latestDetected = await SecurityEvent.findOne({
    orgId,
    poId,
    eventType: { $in: ['INTEGRITY_FAILURE_DETECTED', 'SCHEDULED_INTEGRITY_SWEEP_FAILED'] },
  })
    .sort({ createdAt: -1 })
    .lean();

  const ackIsCurrent = Boolean(
    latestAck &&
    (!latestDetected || latestAck.createdAt.getTime() >= latestDetected.createdAt.getTime()),
  );

  return {
    valid: false,
    brokenAtIndex: check.brokenAtIndex,
    reason: check.reason,
    acknowledged: ackIsCurrent,
    acknowledgementReason: ackIsCurrent ? (latestAck?.acknowledgementReason ?? null) : null,
    acknowledgedAt: ackIsCurrent && latestAck ? latestAck.createdAt.toISOString() : null,
    acknowledgedBy: ackIsCurrent ? (latestAck?.actorId ?? null) : null,
  };
}

/**
 * Records an INTEGRITY_FAILURE_DETECTED (or SCHEDULED_INTEGRITY_SWEEP_FAILED) event in the
 * append-only `security_events` collection if not already logged for the same broken index
 * within the current failure window, and notifies Admin users.
 */
export async function recordIntegrityFailureDetected(params: {
  orgId: mongoose.Types.ObjectId | string;
  poId: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
  brokenAtIndex: number | null;
  reason: string;
  eventType?: 'INTEGRITY_FAILURE_DETECTED' | 'SCHEDULED_INTEGRITY_SWEEP_FAILED';
}) {
  const evtType = params.eventType ?? 'INTEGRITY_FAILURE_DETECTED';
  const recent = await SecurityEvent.findOne({
    orgId: params.orgId,
    poId: params.poId,
    eventType: { $in: ['INTEGRITY_FAILURE_DETECTED', 'SCHEDULED_INTEGRITY_SWEEP_FAILED'] },
    brokenAtIndex: params.brokenAtIndex,
  })
    .sort({ createdAt: -1 })
    .lean();

  const recentAck = await SecurityEvent.findOne({
    orgId: params.orgId,
    poId: params.poId,
    eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    brokenAtIndex: params.brokenAtIndex,
  })
    .sort({ createdAt: -1 })
    .lean();

  // If already detected OR already acknowledged for the exact same brokenAtIndex, avoid re-emitting noise
  // that would overwrite a valid Admin acknowledgement.
  if (recentAck && (!recent || recentAck.createdAt >= recent.createdAt)) {
    return recentAck;
  }
  if (
    recent &&
    (!recentAck || recent.createdAt > recentAck.createdAt) &&
    evtType === recent.eventType
  ) {
    return recent;
  }

  const secEvent = await SecurityEvent.create({
    orgId: params.orgId,
    poId: params.poId,
    ...(params.disputeId ? { disputeId: params.disputeId } : {}),
    eventType: evtType,
    brokenAtIndex: params.brokenAtIndex,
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
 * Enforces integrity gate before high-trust actions (Resolving Dispute or generating Evidence Pack).
 * Throws 409 INTEGRITY_GATE_BLOCKED if ledger chain is broken and lacks an Admin acknowledgement.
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
    reason: status.reason ?? 'Hash chain verification failed',
  });

  throw new AppError(
    `Ledger integrity verification failed at seq #${status.brokenAtIndex ?? 0}. An Admin must acknowledge this integrity alert in security_events before proceeding.`,
    409,
    'INTEGRITY_GATE_BLOCKED',
    { brokenAtIndex: status.brokenAtIndex },
  );
}

/**
 * Admin-only acknowledgement written to `security_events` (NEVER into the broken Event chain).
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
  const secEvent = await SecurityEvent.create({
    orgId: po.orgId,
    poId: po._id,
    eventType: 'INTEGRITY_FAILURE_ACKNOWLEDGED',
    brokenAtIndex: check.brokenAtIndex,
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
