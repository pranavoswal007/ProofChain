import crypto from 'crypto';
import mongoose from 'mongoose';
import { env } from '../config/env';
import {
  Dispute,
  Event,
  EVENT_VISIBILITY_MAP,
  Evidence,
  MagicLinkToken,
  MutableNote,
  Organization,
  SupplierAccessLog,
  SupplierSession,
} from '../models';
import { emitDisputeEvent } from '../sockets';
import type { AuthPrincipal } from '../types/express';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized,
} from '../utils/AppError';
import { constantTimeHexEquals, generateOpaqueToken, sha256 } from '../utils/crypto';
import { SUPPLIER_MAX_TTL_MS, SUPPLIER_SLIDING_TTL_MS } from '../middleware/auth';
import {
  recomputePaymentHold,
  resolveEventVisibility,
  sweepPendingDisputeIntents,
} from './dispute.service';
import { invalidateOrgAnalyticsCache } from './analyticsCache.service';
import { enqueueEncryptedOutboxEmail } from './emailOutbox.service';
import { attachEvidence } from './evidence.service';
import { appendEvent, verifyChain } from './ledger.service';
import { createStructuredNotification } from './notification.service';
import { createExternalParty, createMutableNote } from './party.service';
import { formatReasonCodeLabel, summarizeLedgerEvent } from './timeline.service';

// Exported allowlist key contracts used by snapshot tests to guarantee zero internal field leaks
export const SUPPLIER_DISPUTE_ALLOWED_KEYS = [
  '_id',
  'status',
  'reason',
  'poNumber',
  'deliveryNo',
  'supplierName',
  'currency',
  'slaDeadline',
  'serverNow',
  'financialSummary',
  'discrepancies',
  'proposedResolution',
  'resolution',
  'supplierResponse',
  'acknowledgedAt',
  'stepUpRequired',
  'stepUpVerified',
  'evidence',
] as const;

export const SUPPLIER_LINE_ALLOWED_KEYS = [
  'sku',
  'name',
  'orderedQty',
  'receivedQty',
  'damagedQty',
  'goodQty',
  'discrepancyQty',
  'classification',
  'unitPrice',
  'financialImpact',
  'taxRateBps',
  'taxAmount',
  'totalInclTax',
] as const;

export const SUPPLIER_EVIDENCE_ALLOWED_KEYS = [
  '_id',
  'type',
  'sku',
  'filename',
  'mimeType',
  'url',
  'previewUrl',
  'sha256',
  'takenAt',
  'uploadedByLabel',
  'signatureRole',
  'signatureStatus',
  'signatureRefused',
  'refusalReason',
  'createdAt',
] as const;

export const SUPPLIER_TIMELINE_ALLOWED_KEYS = [
  '_id',
  'displayIndex',
  'type',
  'timestamp',
  'summary',
  'actorLabel',
  'shortHash',
  'body',
] as const;

export const SUPPLIER_VERIFY_ALLOWED_KEYS = ['valid', 'checkedAt'] as const;

export function truncateIpAddress(rawIp?: string): string {
  const ip = (rawIp ?? '').replace(/^::ffff:/, '').trim();
  if (!ip) return 'unknown';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
    }
  }
  if (ip.includes(':')) {
    const segs = ip.split(':').filter(Boolean);
    return `${segs.slice(0, 4).join(':')}::/64`;
  }
  return 'unknown';
}

export async function exchangeMagicTokenForSession(params: {
  rawToken: string;
  ip?: string;
  userAgent?: string;
}) {
  const tokenHash = sha256(params.rawToken.trim());
  const now = new Date();
  const record = await MagicLinkToken.findOne({ tokenHash }).lean();

  // Generic error never reveals whether token exists, was revoked, or expired
  if (
    !record ||
    !constantTimeHexEquals(record.tokenHash, tokenHash) ||
    record.revokedAt ||
    record.expiresAt <= now
  ) {
    throw unauthorized('Invalid or expired supplier access link');
  }

  const ipTruncated = truncateIpAddress(params.ip);
  const userAgent = (params.userAgent ?? 'unknown').slice(0, 280);

  const rawSessionSecret = generateOpaqueToken(32);
  const csrfToken = crypto.randomBytes(16).toString('hex');
  const sessionExpires = new Date(now.getTime() + SUPPLIER_SLIDING_TTL_MS);
  const absoluteExpires = new Date(
    Math.min(now.getTime() + SUPPLIER_MAX_TTL_MS, record.expiresAt.getTime()),
  );

  await SupplierSession.create({
    orgId: record.orgId,
    tokenId: record._id,
    disputeId: record.disputeId,
    poId: record.poId,
    ...(record.shipmentId ? { shipmentId: record.shipmentId } : {}),
    supplierId: record.supplierId,
    supplierEmail: record.supplierEmail,
    supplierName: record.supplierName,
    sessionHash: sha256(rawSessionSecret),
    csrfToken,
    lastActivityAt: now,
    expiresAt: sessionExpires,
    absoluteExpiresAt: absoluteExpires,
  });

  // Log first view ONCE to ledger; repeat exchanges go strictly to SupplierAccessLog
  const firstClaim = await MagicLinkToken.findOneAndUpdate(
    { _id: record._id, firstViewedAt: { $exists: false } },
    { $set: { firstViewedAt: now, lastUsedAt: now } },
    { new: true },
  );

  if (firstClaim) {
    await appendEvent({
      orgId: record.orgId,
      chainId: record.poId,
      shipmentId: record.shipmentId ?? null,
      intentId: `portal-first-view-${record._id.toString()}`,
      type: 'SUPPLIER_PORTAL_VIEWED',
      actor: `supplier:${record.supplierId.toString()}`,
      payload: {
        disputeId: record.disputeId.toString(),
        tokenId: record._id.toString(),
        viewedAt: now.toISOString(),
      },
    });
    await SupplierAccessLog.create({
      orgId: record.orgId,
      disputeId: record.disputeId,
      tokenId: record._id,
      action: 'portal_first_view',
      ipTruncated,
      userAgent,
    });
  } else {
    await Promise.all([
      MagicLinkToken.updateOne({ _id: record._id }, { $set: { lastUsedAt: now } }),
      SupplierAccessLog.create({
        orgId: record.orgId,
        disputeId: record.disputeId,
        tokenId: record._id,
        action: 'session_exchange',
        ipTruncated,
        userAgent,
      }),
    ]);
  }

  return {
    rawSessionSecret,
    csrfToken,
    disputeId: record.disputeId.toString(),
    supplierName: record.supplierName,
    expiresAt: sessionExpires.toISOString(),
  };
}

export async function getSupplierPortalDispute(principal: AuthPrincipal) {
  if (!principal.magicLinkDisputeId) {
    throw forbidden('Scoped supplier portal session required');
  }

  // Strictly read-only: NO writes to MagicLinkToken, Dispute, or Event on GET
  const dispute = await Dispute.findOne({
    _id: principal.magicLinkDisputeId,
    orgId: principal.orgId,
  })
    .populate('poId', 'poNumber')
    .populate('shipmentId', 'deliveryNo')
    .populate('supplierId', 'name')
    .lean();
  if (!dispute) throw notFound('Dispute');

  const org = await Organization.findById(principal.orgId)
    .select('settings.currency settings.requireSupplierStepUp')
    .lean();

  const poObj = dispute.poId as { _id?: mongoose.Types.ObjectId; poNumber?: string } | null;
  const shipObj = dispute.shipmentId as {
    _id?: mongoose.Types.ObjectId;
    deliveryNo?: string;
  } | null;
  const supObj = dispute.supplierId as { _id?: mongoose.Types.ObjectId; name?: string } | null;

  const shipmentIdsForEv: mongoose.Types.ObjectId[] = [];
  if (shipObj?._id) shipmentIdsForEv.push(shipObj._id);

  const rawEvidence =
    shipmentIdsForEv.length > 0
      ? await Evidence.find({
          orgId: principal.orgId,
          shipmentId: { $in: shipmentIdsForEv },
          voidedAt: { $exists: false },
          shareWithSupplier: { $ne: false },
        })
          .sort({ createdAt: -1 })
          .lean()
      : [];

  const allowlistedEvidence = rawEvidence.map((ev) => {
    const isDriverSystemStatus =
      ev.type === 'signature' &&
      ev.signatureRole === 'driver' &&
      (Boolean(ev.signatureRefused) || ev.mimeType === 'application/json');
    const safeFilename = isDriverSystemStatus
      ? 'Driver signature status'
      : ev.type === 'signature'
        ? ev.signatureRole === 'driver'
          ? 'Driver signature'
          : 'Receiver signature'
        : ev.filename;
    const safeStatusLabel = isDriverSystemStatus
      ? ev.signatureStatus === 'absent'
        ? 'Driver unavailable at delivery'
        : 'Driver declined signature at delivery'
      : undefined;

    return {
      _id: ev._id.toString(),
      type: ev.type,
      ...(ev.sku ? { sku: ev.sku } : {}),
      filename: safeFilename,
      mimeType: ev.mimeType,
      url: `/api/v1/supplier/dispute/evidence/${ev._id.toString()}/file`,
      ...(ev.previewUrl
        ? {
            previewUrl: `/api/v1/supplier/dispute/evidence/${ev._id.toString()}/file?variant=preview`,
          }
        : {}),
      sha256: ev.sha256,
      ...(ev.exif?.takenAt ? { takenAt: ev.exif.takenAt.toISOString() } : {}),
      uploadedByLabel: ev.uploadedByRole === 'Supplier' ? 'Supplier' : 'Receiving team',
      ...(ev.signatureRole ? { signatureRole: ev.signatureRole } : {}),
      ...(ev.signatureStatus ? { signatureStatus: ev.signatureStatus } : {}),
      ...(ev.signatureRefused ? { signatureRefused: ev.signatureRefused } : {}),
      // Built strictly from status code template — never leak raw internal employee free text
      ...(safeStatusLabel ? { refusalReason: safeStatusLabel } : {}),
      createdAt: ev.createdAt.toISOString(),
    };
  });

  const discrepancies = (dispute.discrepancies ?? []).map((d) => ({
    sku: d.sku,
    name: d.name,
    orderedQty: d.orderedQty,
    receivedQty: d.receivedQty,
    damagedQty: d.damagedQty,
    goodQty: d.goodQty,
    discrepancyQty: d.discrepancyQty,
    classification: d.classification,
    unitPrice: d.unitPrice,
    financialImpact: d.financialImpact,
    taxRateBps: d.taxRateBps ?? 0,
    taxAmount: d.taxAmount ?? 0,
    totalInclTax: d.totalInclTax ?? d.financialImpact,
  }));

  const stepUpRequired = Boolean(
    org?.settings?.requireSupplierStepUp || env.ENABLE_SUPPLIER_STEP_UP,
  );

  // Server-side code template summary (never echoes raw internal employee notes)
  const templateReason =
    discrepancies.length > 0
      ? `Delivery discrepancy reported on ${poObj?.poNumber ?? 'PO'}: ${discrepancies
          .map(
            (d) =>
              `${d.sku} (${d.classification}: ordered ${d.orderedQty}, good ${d.goodQty}, damaged ${d.damagedQty})`,
          )
          .join('; ')}`
      : `Delivery verification dispute opened on ${poObj?.poNumber ?? 'PO'}`;

  const dto = {
    _id: dispute._id.toString(),
    status: dispute.status,
    reason: templateReason,
    poNumber: poObj?.poNumber ?? 'PO',
    deliveryNo: shipObj?.deliveryNo ?? null,
    supplierName: supObj?.name ?? principal.name,
    currency: org?.settings?.currency ?? 'INR',
    slaDeadline: dispute.slaDeadline.toISOString(),
    serverNow: new Date().toISOString(),
    financialSummary: {
      exTax: dispute.financialImpact,
      taxTotal: dispute.taxTotal ?? 0,
      inclTax:
        dispute.financialImpactInclTax > 0
          ? dispute.financialImpactInclTax
          : dispute.financialImpact,
    },
    discrepancies,
    proposedResolution: dispute.proposedResolution
      ? {
          type: dispute.proposedResolution.type,
          amount: dispute.proposedResolution.amount,
          amountExTax: dispute.proposedResolution.amountExTax ?? 0,
          taxAmount: dispute.proposedResolution.taxAmount ?? 0,
          ...(dispute.proposedResolution.replacementQty
            ? { replacementQty: dispute.proposedResolution.replacementQty }
            : {}),
          ...(dispute.proposedResolution.promisedDate
            ? { promisedDate: dispute.proposedResolution.promisedDate.toISOString() }
            : {}),
          ...(dispute.proposedResolution.notes ? { notes: dispute.proposedResolution.notes } : {}),
          proposedAt: dispute.proposedResolution.proposedAt.toISOString(),
        }
      : null,
    resolution: dispute.resolution
      ? {
          type: dispute.resolution.type,
          amount: dispute.resolution.amount,
          supplierAgreed: Boolean(dispute.resolution.supplierAgreed),
          ...(dispute.resolution.replacementQty
            ? { replacementQty: dispute.resolution.replacementQty }
            : {}),
          ...(dispute.resolution.promisedDate
            ? { promisedDate: dispute.resolution.promisedDate.toISOString() }
            : {}),
          ...(dispute.resolution.closingNote
            ? { closingNote: dispute.resolution.closingNote }
            : {}),
          ...(dispute.resolution.resolvedAt
            ? { resolvedAt: dispute.resolution.resolvedAt.toISOString() }
            : {}),
        }
      : null,
    supplierResponse: dispute.supplierResponse
      ? {
          action: dispute.supplierResponse.action,
          ...(dispute.supplierResponse.contestReasonCode
            ? { contestReasonCode: dispute.supplierResponse.contestReasonCode }
            : {}),
          ...(dispute.supplierResponse.responderName
            ? { responderName: dispute.supplierResponse.responderName }
            : {}),
          message: dispute.supplierResponse.contestReasonCode
            ? formatReasonCodeLabel(dispute.supplierResponse.contestReasonCode)
            : dispute.supplierResponse.action.replace(/_/g, ' '),
          respondedAt: dispute.supplierResponse.respondedAt.toISOString(),
        }
      : null,
    acknowledgedAt: dispute.acknowledgedAt ? dispute.acknowledgedAt.toISOString() : null,
    stepUpRequired,
    stepUpVerified: Boolean(principal.supplierStepUpVerified),
    evidence: allowlistedEvidence,
  };

  return dto;
}

export async function getSupplierPortalTimeline(principal: AuthPrincipal) {
  if (!principal.magicLinkDisputeId || !principal.magicLinkPoId) {
    throw forbidden('Scoped supplier portal session required');
  }

  const poId = principal.magicLinkPoId;
  const disputeId = principal.magicLinkDisputeId;
  const rawDocs = await Event.collection
    .find({ chainId: new mongoose.Types.ObjectId(poId) })
    .sort({ seq: 1 })
    .toArray();

  const evIds = rawDocs
    .map((d) => (d.payload as Record<string, unknown> | undefined)?.evidenceId)
    .filter((id): id is string => typeof id === 'string' && mongoose.isValidObjectId(id));
  const sharedNoteIds = rawDocs
    .map((d) => (d.payload as Record<string, unknown> | undefined)?.noteId)
    .filter((id): id is string => typeof id === 'string' && mongoose.isValidObjectId(id));
  const [evDocs, sharedNoteDocs] = await Promise.all([
    evIds.length > 0
      ? Evidence.find({ _id: { $in: evIds }, orgId: principal.orgId }).lean()
      : Promise.resolve([]),
    sharedNoteIds.length > 0
      ? MutableNote.find({
          _id: { $in: sharedNoteIds },
          orgId: principal.orgId,
          visibility: 'shared',
        }).lean()
      : Promise.resolve([]),
  ]);
  const evMap = new Map(evDocs.map((e) => [e._id.toString(), e]));
  const sharedNoteMap = new Map(sharedNoteDocs.map((n) => [n._id.toString(), n]));

  const items: Array<{
    _id: string;
    displayIndex: number;
    type: string;
    timestamp: string;
    summary: string;
    actorLabel: string;
    shortHash: string;
    body?: string;
  }> = [];

  let displayIndex = 1;
  for (const evt of rawDocs) {
    const payload = (evt.payload ?? {}) as Record<string, unknown>;
    const type = String(evt.type);

    // Filter out dispute-specific events belonging to any OTHER dispute on this PO
    if (typeof payload.disputeId === 'string' && payload.disputeId !== disputeId) {
      continue;
    }

    // Strict allowlist & read-time visibility: unknown/future events default to 'internal' -> hidden!
    const evDoc =
      typeof payload.evidenceId === 'string' ? evMap.get(payload.evidenceId) : undefined;
    if (!(type in EVENT_VISIBILITY_MAP)) {
      continue;
    }

    const vis = resolveEventVisibility({
      type,
      payload,
      evidenceShareWithSupplier: evDoc?.shareWithSupplier,
    });
    if (vis !== 'shared') continue;

    // Never expose internal employee names or IPs or GPS
    const actorStr = String(evt.actor ?? '');
    const actorLabel = actorStr.startsWith('supplier:')
      ? 'Supplier'
      : actorStr.startsWith('system')
        ? 'ProofChain System'
        : 'Receiving team';

    const noteId = typeof payload.noteId === 'string' ? payload.noteId : undefined;
    const sharedNote = noteId ? sharedNoteMap.get(noteId) : undefined;
    const sharedBody =
      type === 'COMMENT_ADDED' || type === 'COMMENT_SHARED'
        ? (sharedNote?.body ?? (typeof payload.body === 'string' ? payload.body : undefined))
        : undefined;

    items.push({
      _id: evt._id.toString(),
      displayIndex: displayIndex++,
      type,
      timestamp: String(evt.timestamp),
      summary: summarizeLedgerEvent({ type, payload }, 'Supplier', sharedBody),
      actorLabel,
      shortHash: String(evt.hash).slice(0, 12),
      ...(sharedBody ? { body: sharedBody } : {}),
    });
  }

  return {
    items,
    serverNow: new Date().toISOString(),
  };
}

export async function verifySupplierPortalChain(principal: AuthPrincipal) {
  if (!principal.magicLinkPoId) {
    throw forbidden('Scoped supplier portal session required');
  }
  const result = await verifyChain(principal.magicLinkPoId);
  return {
    valid: result.valid,
    checkedAt: new Date().toISOString(),
  };
}

export async function requestSupplierStepUpCode(params: {
  principal: AuthPrincipal;
  ip?: string;
  userAgent?: string;
}) {
  if (!params.principal.magicLinkTokenId || !params.principal.magicLinkDisputeId) {
    throw forbidden('Supplier portal session required');
  }

  const token = await MagicLinkToken.findById(params.principal.magicLinkTokenId)
    .select('stepUpRequestedAt')
    .lean();
  const now = new Date();
  if (token?.stepUpRequestedAt) {
    const elapsedMs = now.getTime() - token.stepUpRequestedAt.getTime();
    if (elapsedMs < 60_000) {
      const retryAfterSeconds = Math.max(1, Math.ceil((60_000 - elapsedMs) / 1000));
      throw new AppError(
        `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
        429,
        'STEP_UP_COOLDOWN',
        { retryAfterSeconds },
      );
    }
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = sha256(code);
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

  await MagicLinkToken.updateOne(
    { _id: params.principal.magicLinkTokenId },
    {
      $set: {
        stepUpCodeHash: codeHash,
        stepUpExpiresAt: expiresAt,
        stepUpAttempts: 0,
        stepUpRequestedAt: now,
      },
    },
  );

  await enqueueEncryptedOutboxEmail({
    orgId: params.principal.orgId,
    disputeId: params.principal.magicLinkDisputeId,
    poId: params.principal.magicLinkPoId,
    to: params.principal.email,
    template: 'step_up_code',
    payload: {
      subject: 'ProofChain Supplier Verification Code',
      stepUpCode: code,
    },
    sendImmediately: true,
  });

  await SupplierAccessLog.create({
    orgId: params.principal.orgId,
    disputeId: params.principal.magicLinkDisputeId,
    tokenId: params.principal.magicLinkTokenId,
    action: 'step_up_requested',
    ipTruncated: truncateIpAddress(params.ip),
    userAgent: (params.userAgent ?? 'unknown').slice(0, 280),
  });

  return {
    sent: true,
    expiresAt: expiresAt.toISOString(),
    // Exposed strictly in test/development so automated tests & local dev work without external email delivery
    ...(env.NODE_ENV !== 'production' ? { devCode: code } : {}),
  };
}

export async function verifySupplierStepUpCode(params: {
  principal: AuthPrincipal;
  code: string;
  ip?: string;
  userAgent?: string;
}) {
  if (!params.principal.magicLinkTokenId || !params.principal.supplierSessionId) {
    throw forbidden('Supplier portal session required');
  }

  const token = await MagicLinkToken.findById(params.principal.magicLinkTokenId);
  if (!token || token.revokedAt || token.expiresAt <= new Date()) {
    throw unauthorized('Invalid or expired supplier access link');
  }

  if (token.stepUpAttempts >= 5) {
    throw new AppError(
      'Verification code burned after 5 failed attempts. Wait 60s before requesting a new code.',
      429,
      'STEP_UP_LOCKED',
    );
  }

  if (!token.stepUpCodeHash || !token.stepUpExpiresAt || token.stepUpExpiresAt <= new Date()) {
    throw badRequest('Step-up verification code has expired; request a new code');
  }

  const incomingHash = sha256(params.code.trim());
  if (!constantTimeHexEquals(token.stepUpCodeHash, incomingHash)) {
    const updated = await MagicLinkToken.findOneAndUpdate(
      { _id: token._id },
      { $inc: { stepUpAttempts: 1 } },
      { new: true },
    );
    if (updated && updated.stepUpAttempts >= 5) {
      // Burn active code on 5th failed attempt so even the previously issued code can never succeed
      await MagicLinkToken.updateOne(
        { _id: token._id },
        { $unset: { stepUpCodeHash: 1, stepUpExpiresAt: 1 } },
      );
      throw new AppError(
        'Verification code burned after 5 failed attempts. Wait 60s before requesting a new code.',
        429,
        'STEP_UP_LOCKED',
      );
    }
    throw unauthorized('Incorrect 6-digit verification code');
  }

  const now = new Date();
  await Promise.all([
    MagicLinkToken.updateOne(
      { _id: token._id },
      { $set: { stepUpVerifiedAt: now }, $unset: { stepUpCodeHash: 1, stepUpExpiresAt: 1 } },
    ),
    SupplierSession.updateOne(
      { _id: params.principal.supplierSessionId },
      { $set: { stepUpVerifiedAt: now } },
    ),
    SupplierAccessLog.create({
      orgId: params.principal.orgId,
      disputeId: params.principal.magicLinkDisputeId,
      tokenId: token._id,
      action: 'step_up_verified',
      ipTruncated: truncateIpAddress(params.ip),
      userAgent: (params.userAgent ?? 'unknown').slice(0, 280),
    }),
  ]);

  return { verified: true, verifiedAt: now.toISOString() };
}

export async function submitSupplierPortalAction(params: {
  principal: AuthPrincipal;
  ip?: string;
  userAgent?: string;
  input: {
    action:
      | 'acknowledge'
      | 'accept_liability'
      | 'contest'
      | 'propose_replacement'
      | 'propose_credit'
      | 'accept_resolution';
    responderName: string;
    attested: boolean;
    contestReasonCode?: string;
    message?: string;
    replacementQty?: number;
    promisedDate?: Date;
    proposedAmount?: number;
  };
}) {
  if (!params.principal.magicLinkDisputeId) {
    throw forbidden('Scoped supplier portal session required');
  }
  if (!params.input.attested) {
    throw badRequest('Supplier attestation confirmation checkbox is required');
  }

  await sweepPendingDisputeIntents({
    orgId: params.principal.orgId,
    disputeId: params.principal.magicLinkDisputeId,
  });

  const dispute = await Dispute.findOne({
    _id: params.principal.magicLinkDisputeId,
    orgId: params.principal.orgId,
  });
  if (!dispute) throw notFound('Dispute');
  if (dispute.status === 'Resolved') {
    throw conflict('Cannot modify an already resolved dispute');
  }

  const org = await Organization.findById(params.principal.orgId)
    .select('settings.requireSupplierStepUp')
    .lean();
  const stepUpRequired = Boolean(
    org?.settings?.requireSupplierStepUp || env.ENABLE_SUPPLIER_STEP_UP,
  );
  if (
    stepUpRequired &&
    (params.input.action === 'accept_liability' || params.input.action === 'accept_resolution') &&
    !params.principal.supplierStepUpVerified
  ) {
    throw new AppError(
      '6-digit step-up verification code is required before accepting liability or resolution',
      403,
      'STEP_UP_REQUIRED',
    );
  }

  const ipTruncated = truncateIpAddress(params.ip);
  const userAgent = (params.userAgent ?? 'unknown').slice(0, 280);
  const now = new Date();
  const actorId = params.principal.userId;

  let nextStatus: (typeof dispute)['status'] = dispute.status;
  let eventType:
    | 'SUPPLIER_ACKNOWLEDGED'
    | 'SUPPLIER_LIABILITY_ACCEPTED'
    | 'SUPPLIER_CONTESTED'
    | 'SUPPLIER_RESOLUTION_ACCEPTED'
    | 'SUPPLIER_RESPONDED' = 'SUPPLIER_RESPONDED';

  const setUpdates: Record<string, unknown> = {};

  switch (params.input.action) {
    case 'acknowledge':
      eventType = 'SUPPLIER_ACKNOWLEDGED';
      setUpdates.acknowledgedAt = now;
      setUpdates.acknowledgedBy = params.input.responderName;
      break;
    case 'accept_liability':
      eventType = 'SUPPLIER_LIABILITY_ACCEPTED';
      nextStatus = 'Supplier Responded';
      break;
    case 'contest':
      if (!params.input.contestReasonCode) {
        throw badRequest('contestReasonCode is required when contesting a dispute');
      }
      eventType = 'SUPPLIER_CONTESTED';
      nextStatus = 'Supplier Responded';
      break;
    case 'propose_replacement':
      if (!params.input.replacementQty || !params.input.promisedDate) {
        throw badRequest('replacementQty and promisedDate are required');
      }
      eventType = 'SUPPLIER_RESPONDED';
      nextStatus = 'Supplier Responded';
      setUpdates.proposedResolution = {
        type: 'replacement',
        amount: dispute.financialImpactInclTax || dispute.financialImpact,
        replacementQty: params.input.replacementQty,
        promisedDate: params.input.promisedDate,
        notes: params.input.message,
        proposedBy: params.input.responderName,
        proposedRole: 'Supplier',
        proposedAt: now,
      };
      break;
    case 'propose_credit':
      eventType = 'SUPPLIER_RESPONDED';
      nextStatus = 'Supplier Responded';
      setUpdates.proposedResolution = {
        type: 'credit_note',
        amount:
          params.input.proposedAmount ??
          (dispute.financialImpactInclTax || dispute.financialImpact),
        notes: params.input.message,
        proposedBy: params.input.responderName,
        proposedRole: 'Supplier',
        proposedAt: now,
      };
      break;
    case 'accept_resolution':
      if (!dispute.proposedResolution?.type) {
        throw badRequest('No manager resolution proposal is available to accept');
      }
      eventType = 'SUPPLIER_RESOLUTION_ACCEPTED';
      nextStatus = 'Resolved';
      setUpdates.resolution = {
        type: dispute.proposedResolution.type,
        faultParty: 'supplier',
        amount: dispute.proposedResolution.amount,
        amountExTax: dispute.proposedResolution.amountExTax,
        taxAmount: dispute.proposedResolution.taxAmount,
        taxRateBps: dispute.proposedResolution.taxRateBps,
        supplierAgreed: true,
        ...(dispute.proposedResolution.replacementQty
          ? { replacementQty: dispute.proposedResolution.replacementQty }
          : {}),
        ...(dispute.proposedResolution.promisedDate
          ? { promisedDate: dispute.proposedResolution.promisedDate }
          : {}),
        closingNote: params.input.message ?? 'Accepted by supplier via portal',
        resolvedAt: now,
      };
      break;
  }

  setUpdates.supplierResponse = {
    action: params.input.action,
    ...(params.input.contestReasonCode
      ? { contestReasonCode: params.input.contestReasonCode }
      : {}),
    responderName: params.input.responderName,
    attested: true,
    message: params.input.message ?? params.input.action,
    respondedAt: now,
    respondedByEmail: params.principal.email,
  };

  const responderParty = await createExternalParty({
    orgId: params.principal.orgId,
    kind: 'supplier',
    name: params.input.responderName,
    email: params.principal.email,
    supplierId: params.principal.supplierId,
  });

  const supNote = params.input.message?.trim()
    ? await createMutableNote({
        orgId: params.principal.orgId,
        poId: dispute.poId,
        disputeId: dispute._id,
        ...(dispute.shipmentId ? { shipmentId: dispute.shipmentId } : {}),
        partyId: responderParty._id,
        kind: 'supplier_message',
        visibility: 'shared',
        body: params.input.message,
      })
    : null;

  const intentId = `sup-act-${dispute._id.toString()}-${crypto.randomUUID()}`;
  const intentPayload: Record<string, unknown> = {
    disputeId: dispute._id.toString(),
    action: params.input.action,
    attested: true,
    ...(params.input.contestReasonCode
      ? { contestReasonCode: params.input.contestReasonCode }
      : {}),
    responderPartyId: responderParty._id.toString(),
    ...(supNote ? { noteId: supNote._id.toString(), contentSha256: supNote.contentSha256 } : {}),
    ipTruncated,
    userAgent,
  };

  const updated = await Dispute.findOneAndUpdate(
    {
      _id: dispute._id,
      orgId: params.principal.orgId,
      version: dispute.version ?? 0,
      status: dispute.status,
    },
    {
      $set: {
        status: nextStatus,
        ...setUpdates,
        ledgerIntent: {
          intentId,
          type: eventType,
          shipmentId: dispute.shipmentId ?? null,
          payload: intentPayload,
          actor: actorId,
          createdAt: now,
        },
      },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!updated) {
    throw new AppError('Dispute updated concurrently', 409, 'DISPUTE_VERSION_CONFLICT');
  }

  await Promise.all([
    appendEvent({
      orgId: params.principal.orgId,
      chainId: dispute.poId,
      shipmentId: dispute.shipmentId ?? null,
      intentId,
      type: eventType,
      actor: actorId,
      payload: intentPayload,
    }),
    params.principal.magicLinkTokenId
      ? SupplierAccessLog.create({
          orgId: params.principal.orgId,
          disputeId: dispute._id,
          tokenId: params.principal.magicLinkTokenId,
          action: `supplier_${params.input.action}`,
          ipTruncated,
          userAgent,
        })
      : Promise.resolve(),
  ]);

  await Dispute.updateOne(
    { _id: updated._id, 'ledgerIntent.intentId': intentId },
    { $unset: { ledgerIntent: 1 } },
  );

  await recomputePaymentHold(dispute.poId, actorId);

  await createStructuredNotification({
    orgId: params.principal.orgId,
    type: 'SUPPLIER_RESPONDED',
    targetRoles: ['Admin', 'Manager'],
    poId: dispute.poId,
    disputeId: updated._id,
  });

  emitDisputeEvent(params.principal.orgId, 'dispute:supplier_responded', {
    disputeId: updated._id.toString(),
    action: params.input.action,
    status: updated.status,
  });

  await invalidateOrgAnalyticsCache(params.principal.orgId);

  return getSupplierPortalDispute(params.principal);
}

export async function uploadSupplierCounterEvidence(params: {
  principal: AuthPrincipal;
  type: 'photo' | 'invoice' | 'document';
  sku?: string;
  file?: Express.Multer.File;
  externalUrl?: string;
}) {
  if (!params.principal.magicLinkDisputeId || !params.principal.magicLinkShipmentId) {
    throw forbidden('Supplier portal counter-evidence requires a shipment-linked dispute');
  }

  const dispute = await Dispute.findOne({
    _id: params.principal.magicLinkDisputeId,
    orgId: params.principal.orgId,
  })
    .select('status')
    .lean();
  if (!dispute) throw notFound('Dispute');
  if (dispute.status === 'Resolved') {
    throw conflict('Cannot upload counter-evidence after dispute is resolved');
  }

  const evidence = await attachEvidence(params.principal.orgId, params.principal.userId, {
    shipmentId: params.principal.magicLinkShipmentId,
    type: params.type,
    sku: params.sku,
    file: params.file,
    externalUrl: params.externalUrl,
    shareWithSupplier: true,
    uploadedByRole: 'Supplier',
  });

  await invalidateOrgAnalyticsCache(params.principal.orgId);

  return {
    _id: evidence._id.toString(),
    type: evidence.type,
    filename: evidence.filename,
    mimeType: evidence.mimeType,
    url: `/api/v1/supplier/dispute/evidence/${evidence._id.toString()}/file`,
    sha256: evidence.sha256,
    uploadedByLabel: 'Supplier',
  };
}
