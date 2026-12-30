import crypto from 'crypto';
import type mongoose from 'mongoose';
import { env } from '../config/env';
import {
  Dispute,
  Event,
  EVENT_VISIBILITY_MAP,
  MagicLinkToken,
  MutableNote,
  Organization,
  PurchaseOrder,
  Supplier,
  type AssignableFaultParty,
  type DisputeStatus,
  type EventType,
  type IDispute,
  type IDisputeDiscrepancy,
  type ResolutionType,
  type UserRole,
} from '../models';
import { emitDisputeEvent } from '../sockets';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/AppError';
import { generateOpaqueToken, sha256 } from '../utils/crypto';
import { buildPagination, formatPaginatedResponse } from '../utils/pagination';
import { invalidateOrgAnalyticsCache } from './analyticsCache.service';
import { enqueueEncryptedOutboxEmail } from './emailOutbox.service';
import { appendEvent } from './ledger.service';
import { createStructuredNotification } from './notification.service';
import { createMutableNote, ensureSupplierParty, ensureUserParty } from './party.service';
import { getIntegrityStatusForPO, requireIntegrityClearedOrAcked } from './security.service';

const DEFAULT_MAGIC_LINK_TTL_DAYS = 7;

export interface TransitionRule {
  from: DisputeStatus;
  to: DisputeStatus;
  allowedRoles: ReadonlySet<UserRole | 'system'>;
  eventType: EventType;
}

/**
 * Single source of truth for dispute lifecycle state transitions.
 * Any (from -> to) pair not present in this table returns 409 Conflict.
 */
export const DISPUTE_TRANSITIONS: readonly TransitionRule[] = [
  {
    from: 'Open',
    to: 'Supplier Notified',
    allowedRoles: new Set(['Admin', 'Manager', 'system']),
    eventType: 'DISPUTE_SUPPLIER_NOTIFIED',
  },
  {
    from: 'Open',
    to: 'Under Review',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_UNDER_REVIEW',
  },
  {
    from: 'Open',
    to: 'Escalated',
    allowedRoles: new Set(['Admin', 'Manager', 'system']),
    eventType: 'DISPUTE_ESCALATED',
  },
  {
    from: 'Open',
    to: 'Resolved',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_RESOLVED',
  },
  {
    from: 'Supplier Notified',
    to: 'Supplier Responded',
    allowedRoles: new Set(['Supplier', 'Admin', 'Manager']),
    eventType: 'SUPPLIER_RESPONDED',
  },
  {
    from: 'Supplier Notified',
    to: 'Under Review',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_UNDER_REVIEW',
  },
  {
    from: 'Supplier Notified',
    to: 'Escalated',
    allowedRoles: new Set(['Admin', 'Manager', 'system']),
    eventType: 'DISPUTE_ESCALATED',
  },
  {
    from: 'Supplier Notified',
    to: 'Resolved',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_RESOLVED',
  },
  {
    from: 'Supplier Responded',
    to: 'Under Review',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_UNDER_REVIEW',
  },
  {
    from: 'Supplier Responded',
    to: 'Escalated',
    allowedRoles: new Set(['Admin', 'Manager', 'system']),
    eventType: 'DISPUTE_ESCALATED',
  },
  {
    from: 'Supplier Responded',
    to: 'Resolved',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_RESOLVED',
  },
  {
    from: 'Under Review',
    to: 'Supplier Notified',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_SUPPLIER_NOTIFIED',
  },
  {
    from: 'Under Review',
    to: 'Escalated',
    allowedRoles: new Set(['Admin', 'Manager', 'system']),
    eventType: 'DISPUTE_ESCALATED',
  },
  {
    from: 'Under Review',
    to: 'Resolved',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_RESOLVED',
  },
  {
    from: 'Escalated',
    to: 'Supplier Responded',
    allowedRoles: new Set(['Supplier', 'Admin', 'Manager']),
    eventType: 'SUPPLIER_RESPONDED',
  },
  {
    from: 'Escalated',
    to: 'Under Review',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_UNDER_REVIEW',
  },
  {
    from: 'Escalated',
    to: 'Resolved',
    allowedRoles: new Set(['Admin', 'Manager']),
    eventType: 'DISPUTE_RESOLVED',
  },
  // Resolved is terminal EXCEPT explicit Admin Reopen with required reason
  {
    from: 'Resolved',
    to: 'Under Review',
    allowedRoles: new Set(['Admin']),
    eventType: 'DISPUTE_REOPENED',
  },
];

export function findTransitionRule(
  from: DisputeStatus,
  to: DisputeStatus,
): TransitionRule | undefined {
  return DISPUTE_TRANSITIONS.find((r) => r.from === from && r.to === to);
}

/**
 * Integer-only GST tax computation in minor currency units.
 * Rounding rule: half-up per line item -> floor((exTaxMinor * taxRateBps + 5000) / 10000).
 * No floating-point arithmetic is used.
 */
export function computeLineGstHalfUp(exTaxMinorUnits: number, taxRateBps: number): number {
  if (!Number.isInteger(exTaxMinorUnits) || exTaxMinorUnits < 0) {
    throw badRequest('exTaxMinorUnits must be a non-negative integer');
  }
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
    throw badRequest('taxRateBps must be an integer between 0 and 10000 basis points');
  }
  if (taxRateBps === 0 || exTaxMinorUnits === 0) return 0;
  return Math.floor((exTaxMinorUnits * taxRateBps + 5000) / 10000);
}

export function computeTaxBreakdownForLines(
  discrepancies: Array<
    Pick<IDisputeDiscrepancy, 'sku' | 'financialImpact'> & { taxRateBps?: number }
  >,
  overrideTaxRates?: Array<{ sku: string; taxRateBps: number }>,
  uniformTaxRateBps?: number,
): {
  lines: Array<{
    sku: string;
    exTax: number;
    taxRateBps: number;
    taxAmount: number;
    inclTax: number;
  }>;
  totalExTax: number;
  taxTotal: number;
  totalInclTax: number;
} {
  const rateMap = new Map<string, number>();
  for (const r of overrideTaxRates ?? []) {
    rateMap.set(r.sku.toUpperCase(), r.taxRateBps);
  }

  let totalExTax = 0;
  let taxTotal = 0;
  const lines = discrepancies.map((d) => {
    const bps = rateMap.get(d.sku.toUpperCase()) ?? uniformTaxRateBps ?? d.taxRateBps ?? 0;
    const taxAmount = computeLineGstHalfUp(d.financialImpact, bps);
    const inclTax = d.financialImpact + taxAmount;
    totalExTax += d.financialImpact;
    taxTotal += taxAmount;
    return {
      sku: d.sku.toUpperCase(),
      exTax: d.financialImpact,
      taxRateBps: bps,
      taxAmount,
      inclTax,
    };
  });

  return {
    lines,
    totalExTax,
    taxTotal,
    totalInclTax: totalExTax + taxTotal,
  };
}

/**
 * Idempotently recomputes PO.paymentHold from all unresolved disputes on the PO.
 * Logs PAYMENT_HOLD_SET or PAYMENT_HOLD_CLEARED when the hold state or heldAmount changes.
 */
export async function recomputePaymentHold(
  poId: mongoose.Types.ObjectId | string,
  actorId = 'system:payment-hold',
): Promise<{ active: boolean; heldAmount: number; disputeIds: string[] }> {
  const po = await PurchaseOrder.findById(poId);
  if (!po) {
    return { active: false, heldAmount: 0, disputeIds: [] };
  }

  const unresolved = await Dispute.find({
    orgId: po.orgId,
    poId: po._id,
    status: { $ne: 'Resolved' },
  })
    .select('_id financialImpact financialImpactInclTax')
    .sort({ createdAt: 1 })
    .lean();

  const heldAmount = unresolved.reduce(
    (sum, d) => sum + (d.financialImpactInclTax > 0 ? d.financialImpactInclTax : d.financialImpact),
    0,
  );
  const disputeIds = unresolved.map((d) => d._id);
  const active = heldAmount > 0 && disputeIds.length > 0;
  const reason = active
    ? `${disputeIds.length} unresolved dispute(s) holding disputed amount (${heldAmount} minor units incl. tax)`
    : '';

  const prevActive = Boolean(po.paymentHold?.active);
  const prevAmount = po.paymentHold?.heldAmount ?? 0;
  const prevIds = (po.paymentHold?.disputeIds ?? []).map((id) => id.toString()).join(',');
  const nextIds = disputeIds.map((id) => id.toString()).join(',');

  if (prevActive !== active || prevAmount !== heldAmount || prevIds !== nextIds) {
    await PurchaseOrder.updateOne(
      { _id: po._id },
      {
        $set: {
          paymentHold: {
            active,
            heldAmount,
            reason,
            disputeIds,
            updatedAt: new Date(),
          },
        },
      },
    );

    if (active) {
      await appendEvent({
        orgId: po.orgId,
        chainId: po._id,
        type: 'PAYMENT_HOLD_SET',
        actor: actorId,
        payload: {
          poId: po._id.toString(),
          heldAmount,
          disputeIds: disputeIds.map((id) => id.toString()),
          disputeCount: disputeIds.length,
        },
      });
    } else if (prevActive) {
      await appendEvent({
        orgId: po.orgId,
        chainId: po._id,
        type: 'PAYMENT_HOLD_CLEARED',
        actor: actorId,
        payload: {
          poId: po._id.toString(),
          previousHeldAmount: prevAmount,
        },
      });
    }
  }

  return {
    active,
    heldAmount,
    disputeIds: disputeIds.map((id) => id.toString()),
  };
}

/**
 * Recovers any Dispute documents left with a pending `ledgerIntent` after a crash between
 * conditional Dispute update and ledger event append (or between append and intent clear).
 * Uses sparse unique index `(chainId, intentId)` so repeated recovery is an exact no-op.
 */
export async function sweepPendingDisputeIntents(
  filter: { orgId?: string; poId?: string; disputeId?: string } = {},
): Promise<number> {
  const query: Record<string, unknown> = { 'ledgerIntent.intentId': { $exists: true } };
  if (filter.orgId) query.orgId = filter.orgId;
  if (filter.poId) query.poId = filter.poId;
  if (filter.disputeId) query._id = filter.disputeId;

  const pending = await Dispute.find(query).lean();
  let swept = 0;

  for (const dispute of pending) {
    const intent = dispute.ledgerIntent;
    if (!intent?.intentId) continue;

    await appendEvent({
      orgId: dispute.orgId,
      chainId: dispute.poId,
      shipmentId: intent.shipmentId ?? dispute.shipmentId ?? null,
      intentId: intent.intentId,
      type: intent.type,
      actor: 'system:intent-sweeper',
      payload: {
        ...intent.payload,
        intendedBy: intent.actor,
      },
    });

    await Dispute.updateOne(
      { _id: dispute._id, 'ledgerIntent.intentId': intent.intentId },
      { $unset: { ledgerIntent: 1 } },
    );

    await recomputePaymentHold(dispute.poId, 'system:intent-sweeper');
    swept += 1;
  }

  return swept;
}

export async function listDisputes(
  orgId: string,
  query: {
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    search?: string;
    status?: DisputeStatus;
    supplierId?: string;
    poId?: string;
    shipmentId?: string;
    overdueOnly?: boolean;
  },
) {
  await sweepPendingDisputeIntents({ orgId });

  const pagination = buildPagination(
    query,
    ['createdAt', 'slaDeadline', 'financialImpact', 'status'],
    'createdAt',
  );

  const filter: Record<string, unknown> = { orgId };
  if (query.supplierId) filter.supplierId = query.supplierId;
  if (query.status) filter.status = query.status;
  if (query.poId) filter.poId = query.poId;
  if (query.shipmentId) filter.shipmentId = query.shipmentId;
  if (query.overdueOnly) {
    filter.slaDeadline = { $lt: new Date() };
    filter.status = { $nin: ['Resolved'] };
  }
  if (query.search) {
    filter.$or = [
      { reason: { $regex: query.search, $options: 'i' } },
      { 'discrepancies.sku': { $regex: query.search, $options: 'i' } },
    ];
  }

  const [items, total] = await Promise.all([
    Dispute.find(filter)
      .populate('poId', 'poNumber totalValue expectedDeliveryDate paymentHold')
      .populate('shipmentId', 'deliveryNo receivedAt status')
      .populate('supplierId', 'name email ratingMetrics')
      .sort({ [pagination.sortBy]: pagination.sortOrder })
      .skip(pagination.skip)
      .limit(pagination.limit)
      .lean(),
    Dispute.countDocuments(filter),
  ]);

  const result = formatPaginatedResponse<Record<string, unknown>>(
    items as unknown as Array<Record<string, unknown>>,
    total,
    pagination,
  );
  return {
    ...result,
    serverNow: new Date().toISOString(),
  };
}

export async function getDisputeById(orgId: string, disputeId: string) {
  await sweepPendingDisputeIntents({ orgId, disputeId });

  const dispute = await Dispute.findOne({ _id: disputeId, orgId })
    .populate(
      'poId',
      'poNumber lineItems totalValue expectedDeliveryDate blindReceiving paymentHold isDemo',
    )
    .populate('shipmentId', 'deliveryNo receivedAt lineItems status')
    .populate('supplierId', 'name email contact ratingMetrics')
    .lean();

  if (!dispute) throw notFound('Dispute');

  const poIdObj =
    dispute.poId && typeof dispute.poId === 'object' && '_id' in dispute.poId
      ? (dispute.poId as { _id: mongoose.Types.ObjectId })._id
      : (dispute.poId as mongoose.Types.ObjectId);

  const [integrityStatus, acceptEvt] = await Promise.all([
    getIntegrityStatusForPO(poIdObj, orgId),
    Event.exists({
      chainId: poIdObj,
      type: { $in: ['SUPPLIER_RESOLUTION_ACCEPTED', 'SUPPLIER_LIABILITY_ACCEPTED'] },
      'payload.disputeId': dispute._id.toString(),
    }),
  ]);

  return {
    ...dispute,
    integrityStatus,
    supplierAcceptedInLedger: Boolean(acceptEvt),
    serverNow: new Date().toISOString(),
  };
}

export async function transitionDispute(params: {
  orgId: string;
  disputeId: string;
  actorId: string;
  actorRole: UserRole | 'system';
  to: DisputeStatus;
  expectedVersion?: number;
  reasonCode?: string;
  notes?: string;
  extraSet?: Record<string, unknown>;
  extraPayload?: Record<string, unknown>;
  eventTypeOverride?: EventType;
}): Promise<IDispute> {
  await sweepPendingDisputeIntents({ orgId: params.orgId, disputeId: params.disputeId });

  const current = await Dispute.findOne({ _id: params.disputeId, orgId: params.orgId }).lean();
  if (!current) throw notFound('Dispute');

  const rule = findTransitionRule(current.status, params.to);
  if (!rule) {
    throw conflict(`Illegal dispute transition from '${current.status}' to '${params.to}'`);
  }
  if (!rule.allowedRoles.has(params.actorRole)) {
    throw forbidden(
      `Role '${params.actorRole}' is not authorized to transition dispute from '${current.status}' to '${params.to}'`,
    );
  }
  if (
    current.status === 'Open' &&
    params.to === 'Under Review' &&
    (!params.reasonCode || params.reasonCode.trim().length < 2)
  ) {
    throw badRequest(
      'reasonCode is required when transitioning a dispute from Open to Under Review',
    );
  }

  if (params.expectedVersion !== undefined && current.version !== params.expectedVersion) {
    throw new AppError(
      'Dispute was updated by another user. Refresh and try again.',
      409,
      'DISPUTE_VERSION_CONFLICT',
    );
  }

  const versionToMatch = params.expectedVersion ?? current.version ?? 0;
  const intentId = `disp-${params.disputeId}-${crypto.randomUUID()}`;
  const eventType = params.eventTypeOverride ?? rule.eventType;
  let transitionNoteId: string | undefined;
  let transitionNoteHash: string | undefined;
  if (params.notes?.trim()) {
    const actorParty = await ensureUserParty({
      orgId: params.orgId,
      userId: params.actorId,
      name: params.actorRole === 'system' ? 'ProofChain System' : 'Staff Member',
    });
    const noteDoc = await createMutableNote({
      orgId: params.orgId,
      poId: current.poId,
      disputeId: current._id,
      ...(current.shipmentId ? { shipmentId: current.shipmentId } : {}),
      partyId: actorParty._id,
      kind: 'transition_note',
      visibility: 'internal',
      body: params.notes,
    });
    transitionNoteId = noteDoc._id.toString();
    transitionNoteHash = noteDoc.contentSha256;
  }

  const intentPayload: Record<string, unknown> = {
    disputeId: current._id.toString(),
    previousStatus: current.status,
    newStatus: params.to,
    ...(params.reasonCode ? { reasonCode: params.reasonCode.trim() } : {}),
    ...(transitionNoteId ? { noteId: transitionNoteId, contentSha256: transitionNoteHash } : {}),
    ...(params.extraPayload ?? {}),
  };

  // ONE atomic conditional update carrying version check + version increment + ledgerIntent
  const updated = await Dispute.findOneAndUpdate(
    {
      _id: current._id,
      orgId: params.orgId,
      status: current.status,
      version: versionToMatch,
    },
    {
      $set: {
        status: params.to,
        ...(params.to === 'Supplier Notified' && !current.notifiedAt
          ? { notifiedAt: new Date() }
          : {}),
        ...(params.extraSet ?? {}),
        ledgerIntent: {
          intentId,
          type: eventType,
          shipmentId: current.shipmentId ?? null,
          payload: intentPayload,
          actor: params.actorId,
          createdAt: new Date(),
        },
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) {
    throw new AppError(
      'Dispute state changed concurrently. Refresh and try again.',
      409,
      'DISPUTE_VERSION_CONFLICT',
    );
  }

  await appendEvent({
    orgId: params.orgId,
    chainId: current.poId,
    shipmentId: current.shipmentId ?? null,
    intentId,
    type: eventType,
    actor: params.actorId,
    payload: intentPayload,
  });

  await Dispute.updateOne(
    { _id: updated._id, 'ledgerIntent.intentId': intentId },
    { $unset: { ledgerIntent: 1 } },
  );
  updated.set('ledgerIntent', undefined);

  await recomputePaymentHold(current.poId, params.actorId);

  if (updated.status === 'Escalated') {
    await createStructuredNotification({
      orgId: params.orgId,
      type: 'DISPUTE_ESCALATED',
      targetRoles: ['Admin', 'Manager'],
      poId: current.poId,
      disputeId: updated._id,
    });
  } else if (updated.status === 'Resolved') {
    await createStructuredNotification({
      orgId: params.orgId,
      type: 'DISPUTE_RESOLVED',
      targetRoles: ['Admin', 'Manager'],
      poId: current.poId,
      disputeId: updated._id,
    });
  }

  emitDisputeEvent(params.orgId, 'dispute:updated', {
    disputeId: updated._id.toString(),
    status: updated.status,
    version: updated.version,
  });

  await invalidateOrgAnalyticsCache(params.orgId);

  return updated;
}

function assertResolutionBusinessRules(params: {
  dispute: Pick<IDispute, 'financialImpact' | 'financialImpactInclTax' | 'discrepancies'>;
  actorRole: UserRole;
  type: ResolutionType;
  amount: number;
  lineTaxRates?: Array<{ sku: string; taxRateBps: number }>;
  taxRateBps?: number;
  replacementQty?: number;
  promisedDate?: Date;
  overrideReason?: string;
}) {
  if (params.type === 'replacement') {
    if (!params.replacementQty || params.replacementQty < 1 || !params.promisedDate) {
      throw badRequest('Replacement resolution requires replacementQty (>= 1) and promisedDate');
    }
  }

  const taxInfo = computeTaxBreakdownForLines(
    params.dispute.discrepancies,
    params.lineTaxRates,
    params.taxRateBps,
  );
  const maxDisputedInclTax =
    taxInfo.totalInclTax > 0
      ? taxInfo.totalInclTax
      : params.dispute.financialImpactInclTax > 0
        ? params.dispute.financialImpactInclTax
        : params.dispute.financialImpact;

  if (params.amount > maxDisputedInclTax) {
    if (params.actorRole !== 'Admin') {
      throw forbidden(
        `Resolution amount (${params.amount}) exceeds disputed value incl. tax (${maxDisputedInclTax}); only an Admin with an overrideReason may exceed it`,
      );
    }
    if (!params.overrideReason || params.overrideReason.trim().length < 5) {
      throw badRequest(
        'Admin overrideReason (>= 5 characters) is required to exceed disputed value',
      );
    }
  }

  return taxInfo;
}

export async function proposeDisputeResolution(params: {
  orgId: string;
  disputeId: string;
  actorId: string;
  actorRole: UserRole;
  expectedVersion?: number;
  input: {
    type: ResolutionType;
    amount?: number;
    taxRateBps?: number;
    lineTaxRates?: Array<{ sku: string; taxRateBps: number }>;
    replacementQty?: number;
    promisedDate?: Date;
    overrideReason?: string;
    notes?: string;
  };
}) {
  await sweepPendingDisputeIntents({ orgId: params.orgId, disputeId: params.disputeId });
  const current = await Dispute.findOne({ _id: params.disputeId, orgId: params.orgId }).lean();
  if (!current) throw notFound('Dispute');
  if (current.status === 'Resolved') {
    throw conflict('Cannot propose resolution on an already resolved dispute');
  }

  const taxInfo = computeTaxBreakdownForLines(
    current.discrepancies,
    params.input.lineTaxRates,
    params.input.taxRateBps,
  );
  // Credit note / refund default to incl-tax disputed total when amount omitted
  const targetAmount =
    params.input.amount ??
    (params.input.type === 'rejected' ? 0 : taxInfo.totalInclTax || current.financialImpact);

  assertResolutionBusinessRules({
    dispute: current,
    actorRole: params.actorRole,
    type: params.input.type,
    amount: targetAmount,
    lineTaxRates: params.input.lineTaxRates,
    taxRateBps: params.input.taxRateBps,
    replacementQty: params.input.replacementQty,
    promisedDate: params.input.promisedDate,
    overrideReason: params.input.overrideReason,
  });

  if (params.expectedVersion !== undefined && current.version !== params.expectedVersion) {
    throw new AppError('Dispute version mismatch', 409, 'DISPUTE_VERSION_CONFLICT');
  }

  const updatedDiscrepancies = current.discrepancies.map((d) => {
    const matchedLine = taxInfo.lines.find((l) => l.sku === d.sku);
    return matchedLine
      ? {
          ...d,
          taxRateBps: matchedLine.taxRateBps,
          taxAmount: matchedLine.taxAmount,
          totalInclTax: matchedLine.inclTax,
        }
      : d;
  });

  const versionToMatch = params.expectedVersion ?? current.version ?? 0;
  const intentId = `prop-${params.disputeId}-${crypto.randomUUID()}`;
  const actorParty = await ensureUserParty({
    orgId: params.orgId,
    userId: params.actorId,
    name: 'Staff Member',
  });
  const propNote = params.input.notes?.trim()
    ? await createMutableNote({
        orgId: params.orgId,
        poId: current.poId,
        disputeId: current._id,
        partyId: actorParty._id,
        kind: 'resolution_note',
        visibility: 'internal',
        body: params.input.notes,
      })
    : null;
  const propOverrideNote = params.input.overrideReason?.trim()
    ? await createMutableNote({
        orgId: params.orgId,
        poId: current.poId,
        disputeId: current._id,
        partyId: actorParty._id,
        kind: 'override_reason',
        visibility: 'internal',
        body: params.input.overrideReason,
      })
    : null;

  const proposal = {
    type: params.input.type,
    amount: targetAmount,
    amountExTax: taxInfo.totalExTax,
    taxAmount: taxInfo.taxTotal,
    taxRateBps: params.input.taxRateBps,
    ...(params.input.replacementQty ? { replacementQty: params.input.replacementQty } : {}),
    ...(params.input.promisedDate ? { promisedDate: params.input.promisedDate } : {}),
    ...(params.input.overrideReason ? { overrideReason: params.input.overrideReason } : {}),
    ...(params.input.notes ? { notes: params.input.notes } : {}),
    proposedBy: params.actorId,
    proposedRole: params.actorRole,
    proposedAt: new Date(),
  };

  const payload: Record<string, unknown> = {
    disputeId: current._id.toString(),
    ...(current.status === 'Open' ? { reasonCode: 'resolution_proposal_review' } : {}),
    proposal: {
      type: proposal.type,
      amount: proposal.amount,
      amountExTax: proposal.amountExTax,
      taxAmount: proposal.taxAmount,
      ...(proposal.taxRateBps !== undefined ? { taxRateBps: proposal.taxRateBps } : {}),
      ...(proposal.replacementQty ? { replacementQty: proposal.replacementQty } : {}),
      ...(proposal.promisedDate ? { promisedDate: proposal.promisedDate.toISOString() } : {}),
      proposedByPartyId: actorParty._id.toString(),
      proposedRole: proposal.proposedRole,
      proposedAt: proposal.proposedAt.toISOString(),
      ...(propNote
        ? { noteId: propNote._id.toString(), contentSha256: propNote.contentSha256 }
        : {}),
      ...(propOverrideNote ? { overrideNoteId: propOverrideNote._id.toString() } : {}),
    },
    taxBreakdown: {
      exTax: taxInfo.totalExTax,
      taxTotal: taxInfo.taxTotal,
      inclTax: taxInfo.totalInclTax,
    },
  };

  const nextStatus: DisputeStatus = current.status === 'Open' ? 'Under Review' : current.status;

  const updated = await Dispute.findOneAndUpdate(
    { _id: current._id, orgId: params.orgId, status: current.status, version: versionToMatch },
    {
      $set: {
        status: nextStatus,
        discrepancies: updatedDiscrepancies,
        taxTotal: taxInfo.taxTotal,
        financialImpactInclTax: taxInfo.totalInclTax,
        proposedResolution: proposal,
        ledgerIntent: {
          intentId,
          type: 'DISPUTE_RESOLUTION_PROPOSED',
          shipmentId: current.shipmentId ?? null,
          payload,
          actor: params.actorId,
          createdAt: new Date(),
        },
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) {
    throw new AppError('Dispute updated concurrently', 409, 'DISPUTE_VERSION_CONFLICT');
  }

  await appendEvent({
    orgId: params.orgId,
    chainId: current.poId,
    shipmentId: current.shipmentId ?? null,
    intentId,
    type: 'DISPUTE_RESOLUTION_PROPOSED',
    actor: params.actorId,
    payload,
  });

  await Dispute.updateOne(
    { _id: updated._id, 'ledgerIntent.intentId': intentId },
    { $unset: { ledgerIntent: 1 } },
  );
  await recomputePaymentHold(current.poId, params.actorId);
  await invalidateOrgAnalyticsCache(params.orgId);
  return updated;
}

export async function resolveDispute(
  orgId: string,
  disputeId: string,
  actorId: string,
  actorRole: UserRole,
  resolution: {
    type: ResolutionType;
    faultParty: AssignableFaultParty;
    amount?: number;
    taxRateBps?: number;
    lineTaxRates?: Array<{ sku: string; taxRateBps: number }>;
    supplierAgreed?: boolean;
    managerAttested?: boolean;
    managerAttestationReason?: string;
    replacementQty?: number;
    promisedDate?: Date;
    overrideReason?: string;
    closingNote?: string;
    notes?: string;
    expectedVersion?: number;
  },
) {
  await sweepPendingDisputeIntents({ orgId, disputeId });
  const current = await Dispute.findOne({ _id: disputeId, orgId }).lean();
  if (!current) throw notFound('Dispute');

  // Integrity gate: block Resolve until Admin acknowledges any ledger tamper in security_events
  await requireIntegrityClearedOrAcked({
    orgId,
    poId: current.poId,
    disputeId: current._id,
  });

  if (
    resolution.managerAttested &&
    (!resolution.managerAttestationReason || resolution.managerAttestationReason.trim().length < 5)
  ) {
    throw badRequest(
      'managerAttestationReason (min 5 characters) is required when managerAttested is true',
    );
  }

  // Derive supplierAgreed strictly from ledger accept events (never trust client checkbox)
  const acceptEventExists = await Event.exists({
    chainId: current.poId,
    type: { $in: ['SUPPLIER_RESOLUTION_ACCEPTED', 'SUPPLIER_LIABILITY_ACCEPTED'] },
    'payload.disputeId': current._id.toString(),
  });
  const derivedSupplierAgreed = Boolean(acceptEventExists);

  const taxInfo = computeTaxBreakdownForLines(
    current.discrepancies,
    resolution.lineTaxRates,
    resolution.taxRateBps,
  );
  const resolvedAmount =
    resolution.amount ??
    (resolution.type === 'rejected' ? 0 : taxInfo.totalInclTax || current.financialImpact);

  assertResolutionBusinessRules({
    dispute: current,
    actorRole,
    type: resolution.type,
    amount: resolvedAmount,
    lineTaxRates: resolution.lineTaxRates,
    taxRateBps: resolution.taxRateBps,
    replacementQty: resolution.replacementQty,
    promisedDate: resolution.promisedDate,
    overrideReason: resolution.overrideReason,
  });

  const actorParty = await ensureUserParty({ orgId, userId: actorId, name: 'Manager' });
  const closingNote = resolution.closingNote ?? resolution.notes;

  const [closingNoteDoc, overrideNoteDoc, attestationNoteDoc] = await Promise.all([
    closingNote?.trim()
      ? createMutableNote({
          orgId,
          poId: current.poId,
          disputeId: current._id,
          partyId: actorParty._id,
          kind: 'resolution_note',
          visibility: 'internal',
          body: closingNote,
        })
      : Promise.resolve(null),
    resolution.overrideReason?.trim()
      ? createMutableNote({
          orgId,
          poId: current.poId,
          disputeId: current._id,
          partyId: actorParty._id,
          kind: 'override_reason',
          visibility: 'internal',
          body: resolution.overrideReason,
        })
      : Promise.resolve(null),
    resolution.managerAttested && resolution.managerAttestationReason?.trim()
      ? createMutableNote({
          orgId,
          poId: current.poId,
          disputeId: current._id,
          partyId: actorParty._id,
          kind: 'resolution_note',
          visibility: 'internal',
          body: resolution.managerAttestationReason,
        })
      : Promise.resolve(null),
  ]);

  if (resolution.managerAttested && attestationNoteDoc) {
    await appendEvent({
      orgId,
      chainId: current.poId,
      shipmentId: current.shipmentId ?? null,
      type: 'MANAGER_ATTESTED_SUPPLIER_AGREEMENT',
      actor: actorId,
      payload: {
        disputeId: current._id.toString(),
        reasonCode: 'MANAGER_ATTESTED_OFFLINE_AGREEMENT',
        noteId: attestationNoteDoc._id.toString(),
        contentSha256: attestationNoteDoc.contentSha256,
        actorPartyId: actorParty._id.toString(),
      },
    });
  }

  const resolvedObj = {
    type: resolution.type,
    faultParty: resolution.faultParty,
    amount: resolvedAmount,
    amountExTax: taxInfo.totalExTax,
    taxAmount: taxInfo.taxTotal,
    ...(resolution.taxRateBps !== undefined ? { taxRateBps: resolution.taxRateBps } : {}),
    supplierAgreed: derivedSupplierAgreed,
    managerAttested: Boolean(resolution.managerAttested),
    ...(resolution.managerAttested && resolution.managerAttestationReason
      ? { managerAttestationReason: resolution.managerAttestationReason.trim() }
      : {}),
    ...(resolution.replacementQty ? { replacementQty: resolution.replacementQty } : {}),
    ...(resolution.promisedDate ? { promisedDate: resolution.promisedDate } : {}),
    ...(resolution.overrideReason ? { overrideReason: resolution.overrideReason } : {}),
    ...(closingNote ? { closingNote, notes: closingNote } : {}),
    resolvedBy: actorId as unknown as typeof current.createdBy,
    resolvedAt: new Date(),
  };

  const updatedDiscrepancies = current.discrepancies.map((d) => {
    const matched = taxInfo.lines.find((l) => l.sku === d.sku);
    return matched
      ? {
          ...d,
          taxRateBps: matched.taxRateBps,
          taxAmount: matched.taxAmount,
          totalInclTax: matched.inclTax,
        }
      : d;
  });

  const transitioned = await transitionDispute({
    orgId,
    disputeId,
    actorId,
    actorRole,
    to: 'Resolved',
    expectedVersion: resolution.expectedVersion,
    extraSet: {
      resolution: resolvedObj,
      discrepancies: updatedDiscrepancies,
      taxTotal: taxInfo.taxTotal,
      financialImpactInclTax: taxInfo.totalInclTax,
    },
    extraPayload: {
      resolutionType: resolution.type,
      faultParty: resolution.faultParty,
      amount: resolvedAmount,
      amountExTax: taxInfo.totalExTax,
      taxAmount: taxInfo.taxTotal,
      supplierAgreed: derivedSupplierAgreed,
      managerAttested: Boolean(resolution.managerAttested),
      ...(resolution.replacementQty ? { replacementQty: resolution.replacementQty } : {}),
      ...(resolution.promisedDate ? { promisedDate: resolution.promisedDate.toISOString() } : {}),
      ...(closingNoteDoc
        ? {
            closingNoteId: closingNoteDoc._id.toString(),
            closingNoteSha256: closingNoteDoc.contentSha256,
          }
        : {}),
      ...(overrideNoteDoc ? { overrideNoteId: overrideNoteDoc._id.toString() } : {}),
      ...(attestationNoteDoc ? { attestationNoteId: attestationNoteDoc._id.toString() } : {}),
    },
  });

  const [sup, poDoc] = await Promise.all([
    Supplier.findById(current.supplierId).select('email').lean(),
    PurchaseOrder.findById(current.poId).select('poNumber').lean(),
  ]);
  if (sup?.email) {
    void enqueueEncryptedOutboxEmail({
      orgId,
      disputeId: current._id,
      poId: current.poId,
      to: sup.email,
      template: 'dispute_resolved',
      payload: {
        subject: `Dispute Resolved (${poDoc?.poNumber ?? 'PO'})`,
        poNumber: poDoc?.poNumber,
        summaryText: `Dispute closed via ${resolution.type.replace('_', ' ')} resolution.`,
      },
      sendImmediately: true,
    }).catch(() => undefined);
  }

  return transitioned;
}

export async function reopenDispute(params: {
  orgId: string;
  disputeId: string;
  actorId: string;
  actorRole: UserRole;
  reason: string;
  expectedVersion?: number;
}) {
  const actorParty = await ensureUserParty({
    orgId: params.orgId,
    userId: params.actorId,
    name: 'Admin',
  });
  const dispute = await Dispute.findOne({ _id: params.disputeId, orgId: params.orgId })
    .select('poId')
    .lean();
  if (!dispute) throw notFound('Dispute');

  const reopenNote = await createMutableNote({
    orgId: params.orgId,
    poId: dispute.poId,
    disputeId: params.disputeId,
    partyId: actorParty._id,
    kind: 'reopen_reason',
    visibility: 'internal',
    body: params.reason,
  });

  return transitionDispute({
    orgId: params.orgId,
    disputeId: params.disputeId,
    actorId: params.actorId,
    actorRole: params.actorRole,
    to: 'Under Review',
    expectedVersion: params.expectedVersion,
    extraPayload: {
      reasonCode: 'ADMIN_REOPENED',
      reopenNoteId: reopenNote._id.toString(),
      contentSha256: reopenNote.contentSha256,
      actorPartyId: actorParty._id.toString(),
    },
  });
}

export async function addDisputeComment(params: {
  orgId: string;
  disputeId: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  body: string;
  visibility: 'internal' | 'shared';
}) {
  const dispute = await Dispute.findOne({ _id: params.disputeId, orgId: params.orgId }).lean();
  if (!dispute) throw notFound('Dispute');

  const authorParty = await ensureUserParty({
    orgId: params.orgId,
    userId: params.actorId,
    name: params.actorName,
  });
  const noteDoc = await createMutableNote({
    orgId: params.orgId,
    poId: dispute.poId,
    disputeId: dispute._id,
    ...(dispute.shipmentId ? { shipmentId: dispute.shipmentId } : {}),
    partyId: authorParty._id,
    kind: 'comment',
    visibility: params.visibility,
    body: params.body,
  });

  const commentId = noteDoc._id.toString();
  const evt = await appendEvent({
    orgId: params.orgId,
    chainId: dispute.poId,
    shipmentId: dispute.shipmentId ?? null,
    intentId: `comment-${commentId}`,
    type: 'COMMENT_ADDED',
    actor: params.actorId,
    payload: {
      disputeId: dispute._id.toString(),
      commentId,
      noteId: commentId,
      contentSha256: noteDoc.contentSha256,
      visibility: params.visibility,
      authorPartyId: authorParty._id.toString(),
      authorRole: params.actorRole,
    },
  });

  return {
    commentId,
    noteId: commentId,
    eventId: evt._id.toString(),
    seq: evt.seq,
    visibility: params.visibility,
    body: noteDoc.body,
    timestamp: evt.timestamp,
  };
}

export async function shareDisputeComment(params: {
  orgId: string;
  disputeId: string;
  noteId: string;
  actorId: string;
  actorName: string;
}) {
  const [dispute, noteDoc] = await Promise.all([
    Dispute.findOne({ _id: params.disputeId, orgId: params.orgId }).lean(),
    MutableNote.findOne({ _id: params.noteId, disputeId: params.disputeId, orgId: params.orgId }),
  ]);
  if (!dispute || !noteDoc) throw notFound('DisputeComment');

  if (noteDoc.visibility !== 'shared') {
    noteDoc.visibility = 'shared';
    await noteDoc.save();
  }

  const actorParty = await ensureUserParty({
    orgId: params.orgId,
    userId: params.actorId,
    name: params.actorName,
  });

  const evt = await appendEvent({
    orgId: params.orgId,
    chainId: dispute.poId,
    shipmentId: dispute.shipmentId ?? null,
    intentId: `comment-share-${noteDoc._id.toString()}`,
    type: 'COMMENT_SHARED',
    actor: params.actorId,
    payload: {
      disputeId: dispute._id.toString(),
      noteId: noteDoc._id.toString(),
      contentSha256: noteDoc.contentSha256,
      visibility: 'shared',
      sharedByPartyId: actorParty._id.toString(),
    },
  });

  return {
    noteId: noteDoc._id.toString(),
    visibility: 'shared',
    seq: evt.seq,
    timestamp: evt.timestamp,
  };
}

export async function updateDisputeStatus(
  orgId: string,
  disputeId: string,
  actorId: string,
  status: DisputeStatus,
  notes?: string,
  actorRole: UserRole = 'Manager',
  expectedVersion?: number,
) {
  return transitionDispute({
    orgId,
    disputeId,
    actorId,
    actorRole,
    to: status,
    expectedVersion,
    notes,
  });
}

export async function issueSupplierMagicLink(
  orgId: string,
  disputeId: string,
  actorId: string,
  ttlHoursOverride?: number,
  actorRole: UserRole = 'Manager',
) {
  const dispute = await Dispute.findOne({ _id: disputeId, orgId });
  if (!dispute) throw notFound('Dispute');

  const [supplier, org, poDoc] = await Promise.all([
    Supplier.findOne({ _id: dispute.supplierId, orgId }).lean(),
    Organization.findById(orgId).select('settings.magicLinkTtlDays').lean(),
    PurchaseOrder.findById(dispute.poId).select('poNumber').lean(),
  ]);
  if (!supplier) throw notFound('Supplier');

  const supplierParty = await ensureSupplierParty({
    orgId,
    supplierId: supplier._id,
    name: supplier.name,
    email: supplier.email,
  });

  // Resending / re-issuing revokes prior active tokens on the same dispute
  const priorActive = await MagicLinkToken.find({
    orgId,
    disputeId: dispute._id,
    revokedAt: { $exists: false },
  }).lean();
  if (priorActive.length > 0) {
    const nowRevoke = new Date();
    await MagicLinkToken.updateMany(
      { _id: { $in: priorActive.map((t) => t._id) } },
      { $set: { revokedAt: nowRevoke, revokedBy: actorId } },
    );
    await appendEvent({
      orgId,
      chainId: dispute.poId,
      shipmentId: dispute.shipmentId ?? null,
      type: 'MAGIC_LINK_REVOKED',
      actor: actorId,
      payload: {
        disputeId: dispute._id.toString(),
        revokedTokenIds: priorActive.map((t) => t._id.toString()),
        revokedAt: nowRevoke.toISOString(),
        reasonCode: 'SUPERSEDED_BY_REISSUE',
      },
    });
  }

  const ttlHours =
    ttlHoursOverride ?? (org?.settings?.magicLinkTtlDays ?? DEFAULT_MAGIC_LINK_TTL_DAYS) * 24;

  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256(rawToken);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

  const record = await MagicLinkToken.create({
    orgId,
    disputeId: dispute._id,
    poId: dispute.poId,
    ...(dispute.shipmentId ? { shipmentId: dispute.shipmentId } : {}),
    supplierId: supplier._id,
    supplierEmail: supplier.email,
    supplierName: supplier.name,
    tokenHash,
    expiresAt,
    createdBy: actorId,
  });

  await appendEvent({
    orgId,
    chainId: dispute.poId,
    shipmentId: dispute.shipmentId ?? null,
    type: 'MAGIC_LINK_ISSUED',
    actor: actorId,
    payload: {
      tokenId: record._id.toString(),
      disputeId: dispute._id.toString(),
      supplierId: supplier._id.toString(),
      recipientPartyId: supplierParty._id.toString(),
      expiresAt: expiresAt.toISOString(),
    },
  });

  if (dispute.status === 'Open') {
    await transitionDispute({
      orgId,
      disputeId: dispute._id.toString(),
      actorId,
      actorRole,
      to: 'Supplier Notified',
      expectedVersion: dispute.version,
      reasonCode: 'SUPPLIER_PORTAL_INVITE_SENT',
    });
  }

  const portalPath = `/portal/dispute#token=${rawToken}`;
  const portalFullUrl = `${env.CLIENT_URL.replace(/\/$/, '')}${portalPath}`;

  // Encrypt magic link inside EmailOutbox via AES-256-GCM; never persist raw token elsewhere
  const outboxRow = await enqueueEncryptedOutboxEmail({
    orgId,
    disputeId: dispute._id,
    poId: dispute.poId,
    to: supplier.email,
    template: 'supplier_request',
    payload: {
      subject: `Delivery Dispute Notice (${poDoc?.poNumber ?? 'Purchase Order'})`,
      poNumber: poDoc?.poNumber,
      portalUrl: portalFullUrl,
      summaryText:
        'Please review the discrepancy evidence and submit your response via the secure portal.',
    },
    sendImmediately: true,
  });

  return {
    token: rawToken,
    tokenId: record._id.toString(),
    outboxId: outboxRow._id.toString(),
    outboxStatus: outboxRow.status,
    expiresAt: expiresAt.toISOString(),
    disputeId: dispute._id.toString(),
    supplierEmail: supplier.email,
    // Fragment-based portal URL so tokens never enter GET query strings or server access logs
    portalPath,
  };
}

export async function resendDisputeOutboxEmail(params: {
  orgId: string;
  disputeId: string;
  actorId: string;
  actorRole: UserRole;
}) {
  const issued = await issueSupplierMagicLink(
    params.orgId,
    params.disputeId,
    params.actorId,
    undefined,
    params.actorRole,
  );
  const dispute = await Dispute.findOne({ _id: params.disputeId, orgId: params.orgId })
    .select('poId shipmentId')
    .lean();
  if (dispute) {
    await appendEvent({
      orgId: params.orgId,
      chainId: dispute.poId,
      shipmentId: dispute.shipmentId ?? null,
      type: 'OUTBOX_EMAIL_RESENT',
      actor: params.actorId,
      payload: {
        disputeId: dispute._id.toString(),
        newTokenId: issued.tokenId,
        outboxId: issued.outboxId,
      },
    });
  }
  return issued;
}

export async function revokeSupplierMagicLink(
  orgId: string,
  disputeId: string,
  actorId: string,
  tokenId?: string,
) {
  const dispute = await Dispute.findOne({ _id: disputeId, orgId });
  if (!dispute) throw notFound('Dispute');

  const now = new Date();
  const filter: Record<string, unknown> = {
    orgId,
    disputeId: dispute._id,
    revokedAt: { $exists: false },
  };
  if (tokenId) {
    filter._id = tokenId;
  }

  const tokensToRevoke = await MagicLinkToken.find(filter);
  if (tokenId && tokensToRevoke.length === 0) {
    throw notFound('MagicLinkToken');
  }

  await MagicLinkToken.updateMany(filter, {
    $set: { revokedAt: now, revokedBy: actorId },
  });

  await appendEvent({
    orgId,
    chainId: dispute.poId,
    shipmentId: dispute.shipmentId ?? null,
    type: 'MAGIC_LINK_REVOKED',
    actor: actorId,
    payload: {
      disputeId: dispute._id.toString(),
      revokedTokenIds: tokensToRevoke.map((t) => t._id.toString()),
      revokedAt: now.toISOString(),
    },
  });

  return {
    disputeId: dispute._id.toString(),
    revokedCount: tokensToRevoke.length,
  };
}

export function resolveEventVisibility(event: {
  type: string;
  payload?: Record<string, unknown>;
  evidenceShareWithSupplier?: boolean;
}): 'internal' | 'shared' {
  if (event.type === 'COMMENT_ADDED') {
    return event.payload?.visibility === 'shared' ? 'shared' : 'internal';
  }
  if (event.type === 'EVIDENCE_UPLOADED') {
    if (event.evidenceShareWithSupplier === false) return 'internal';
    return 'shared';
  }
  return EVENT_VISIBILITY_MAP[event.type] ?? 'internal';
}
