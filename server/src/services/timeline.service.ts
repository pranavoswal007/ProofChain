import mongoose from 'mongoose';
import {
  Dispute,
  Event,
  Evidence,
  MutableNote,
  Party,
  PurchaseOrder,
  User,
  WAREHOUSE_ALLOWED_EVENT_TYPES,
  type IEvent,
} from '../models';
import { forbidden, notFound } from '../utils/AppError';
import { resolveEventVisibility, sweepPendingDisputeIntents } from './dispute.service';
import { isBlindReceivingForPO } from './po.service';

export interface TimelineItemDTO {
  _id: string;
  seq: number;
  type: string;
  timestamp: string;
  visibility: 'internal' | 'shared';
  summary: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  shortHash: string;
  hash: string;
  shipmentId: string | null;
  payload: Record<string, unknown>;
  evidenceRefs: Array<{
    _id: string;
    type: string;
    filename: string;
    mimeType: string;
    url: string;
    previewUrl?: string;
    sha256: string;
    shareWithSupplier: boolean;
    suspiciousFlags?: Array<{ code: string; message: string; severity: string }>;
    severity?: string;
    signatureRole?: string;
    signatureStatus?: string;
    signatureRefused?: boolean;
    refusalReason?: string;
    exif?: {
      takenAt?: string;
      tzKnown?: boolean;
      gps?: { lat: number; lng: number };
      device?: string;
    };
  }>;
}

const WAREHOUSE_PRICE_KEYS = new Set([
  'unitPrice',
  'totalValue',
  'financialImpact',
  'taxAmount',
  'totalInclTax',
  'taxTotal',
  'financialImpactInclTax',
  'heldAmount',
  'amount',
  'amountExTax',
]);

function scrubPricesDeep(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(scrubPricesDeep);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (WAREHOUSE_PRICE_KEYS.has(k)) continue;
      out[k] = scrubPricesDeep(v);
    }
    return out;
  }
  return val;
}

const REASON_CODE_LABELS: Record<string, string> = {
  initial_triage: 'Initial discrepancy triage',
  evidence_audit: 'Audit photos & metadata',
  warehouse_recount: 'Verify warehouse physical recount',
  finance_hold_review: 'Review AP payment hold impact',
  supplier_follow_up: 'Follow up with supplier claims team',
  resolution_proposal_review: 'Moved under review with resolution proposal',
  ADMIN_REOPENED: 'Reopened by Admin',
  SUPPLIER_PORTAL_INVITE_SENT: 'Supplier portal notification sent',
  SUPERSEDED_BY_REISSUE: 'Previous access link superseded',
  CUMULATIVE_MATCHED_PENDING_REVIEW: 'Cumulative counts matched; awaiting human review',
  MANAGER_ATTESTED_OFFLINE_AGREEMENT: 'Manager attested offline supplier agreement',
  FEWER_PHOTOS_THAN_POLICY: 'Submitted with fewer than policy photos (reason recorded)',
  DRIVER_UNAVAILABLE: 'Driver unavailable at delivery',
  DRIVER_REFUSED: 'Driver declined signature at delivery',
  count_verified_at_dispatch: 'Count verified at dispatch',
  carrier_transit_damage: 'Damage occurred in third-party transit',
  packing_list_mismatch: 'Packing slip / SKU mismatch',
  quality_within_tolerance: 'Quality within contract tolerance',
  other: 'Other documented reason',
};

export function formatReasonCodeLabel(code?: unknown, fallback = 'Updated'): string {
  if (typeof code !== 'string' || !code.trim()) return fallback;
  return REASON_CODE_LABELS[code] ?? 'Documented reason recorded';
}

export function summarizeLedgerEvent(
  evt: Pick<IEvent, 'type' | 'payload'> | { type: string; payload?: Record<string, unknown> },
  viewerRole: 'Admin' | 'Manager' | 'Warehouse' | 'Supplier' = 'Manager',
  resolvedNoteBody?: string,
): string {
  const p = (evt.payload ?? {}) as Record<string, unknown>;
  switch (evt.type) {
    case 'PO_CREATED':
      return `Purchase Order ${String(p.poNumber ?? '')} created`.trim();
    case 'PO_RECEIVING_CLOSED':
      return `Receiving closed on ${String(p.poNumber ?? 'PO')}`;
    case 'SHIPMENT_RECORDED':
    case 'SHIPMENT_RECEIVED_SUBMITTED':
      return `Delivery ${String(p.deliveryNo ?? '')} recorded`.trim();
    case 'RECONCILIATION_COMPLETED':
      return `Reconciliation completed (${String(p.overallStatus ?? 'verified')})`;
    case 'EVIDENCE_UPLOADED': {
      const evType = String(p.type ?? 'file');
      if (evType === 'signature') {
        const sigRole = p.signatureRole === 'driver' ? 'Driver' : 'Receiver';
        return `${sigRole} signature captured`;
      }
      return `${evType === 'photo' ? 'Delivery photo' : evType === 'invoice' ? 'Invoice' : 'Supporting document'} uploaded`;
    }
    case 'EVIDENCE_REVALIDATED':
      return `Evidence metadata re-evaluated (${String(p.severity ?? 'info')})`;
    case 'EVIDENCE_VOIDED':
      return viewerRole === 'Supplier' ? 'Record updated' : 'Draft evidence voided';
    case 'DRIVER_SIGNATURE_REFUSED':
      return formatReasonCodeLabel(
        p.refusalReasonCode,
        p.driverStatus === 'absent'
          ? 'Driver unavailable at delivery'
          : 'Driver declined signature at delivery',
      );
    case 'LOW_PHOTO_COUNT_EXPLAINED':
      return `Submitted with ${String(p.actualPhotos ?? 0)} of ${String(p.requiredPhotos ?? 1)} policy photo(s) with recorded reason`;
    case 'DISPUTE_OPENED':
      return `Dispute opened for ${String(p.poNumber ?? 'PO')}`;
    case 'DISPUTE_UPDATED':
      return `Dispute figures or status updated${p.newStatus ? ` to ${String(p.newStatus)}` : ''}`;
    case 'DISPUTE_SUPPLIER_NOTIFIED':
      return 'Supplier notified of dispute';
    case 'DISPUTE_UNDER_REVIEW':
      return `Dispute moved to Under Review (${formatReasonCodeLabel(p.reasonCode, 'Review started')})`;
    case 'DISPUTE_REOPENED':
      return 'Dispute reopened by Administrator';
    case 'DISPUTE_RESOLUTION_PROPOSED':
      return 'Resolution proposal submitted';
    case 'MANAGER_ATTESTED_SUPPLIER_AGREEMENT':
      return 'Manager attested offline supplier agreement';
    case 'DISPUTE_RESOLVED':
      return `Dispute resolved (${String(p.resolutionType ?? 'closed').replace('_', ' ')})`;
    case 'DISPUTE_ESCALATED':
      return 'Dispute escalated for priority review';
    case 'SLA_WARNING_SENT':
      return '24-hour SLA deadline warning triggered';
    case 'DELIVERY_WINDOW_PASSED_NOTICE':
      return 'Expected delivery window elapsed';
    case 'PAYMENT_HOLD_SET':
      return 'Payment hold placed on disputed value';
    case 'PAYMENT_HOLD_CLEARED':
      return 'Payment hold cleared';
    case 'MAGIC_LINK_ISSUED':
    case 'SUPPLIER_MAGIC_LINK_ISSUED':
      return 'Supplier portal access link issued';
    case 'MAGIC_LINK_REVOKED':
      return 'Supplier portal access link revoked';
    case 'OUTBOX_EMAIL_RESENT':
      return 'Supplier portal notification email re-sent';
    case 'SUPPLIER_PORTAL_VIEWED':
      return 'Supplier viewed dispute portal';
    case 'SUPPLIER_ACKNOWLEDGED':
      return 'Supplier acknowledged dispute';
    case 'SUPPLIER_LIABILITY_ACCEPTED':
      return 'Supplier accepted liability';
    case 'SUPPLIER_CONTESTED':
      return `Supplier contested claim (${formatReasonCodeLabel(p.contestReasonCode, 'Contested')})`;
    case 'SUPPLIER_RESOLUTION_ACCEPTED':
      return 'Supplier accepted proposed resolution';
    case 'SUPPLIER_RESPONDED':
      return `Supplier submitted response (${String(p.action ?? 'update').replace('_', ' ')})`;
    case 'COMMENT_ADDED': {
      const prefix = p.visibility === 'shared' ? 'Shared note' : 'Internal note';
      if (viewerRole === 'Supplier') {
        return resolvedNoteBody
          ? `Shared note: ${resolvedNoteBody}`
          : 'Shared note posted by buyer';
      }
      const preview = resolvedNoteBody ?? (typeof p.body === 'string' ? p.body : '');
      return preview ? `${prefix}: ${preview}` : `${prefix} recorded`;
    }
    case 'COMMENT_SHARED':
      return resolvedNoteBody
        ? `Note shared with supplier: ${resolvedNoteBody}`
        : 'Note shared with supplier';
    case 'PACK_GENERATED':
      return 'Evidence Pack PDF generated';
    case 'PACK_ANCHOR_REFRESHED':
      return 'Evidence Pack external anchor proof refreshed';
    case 'EVIDENCE_ERASED':
      return 'Evidence file erased under privacy/PII policy (tombstone retained)';
    case 'DEMO_TAMPER_APPLIED':
      return 'Demo tamper simulation activated';
    case 'DEMO_TAMPER_RESTORED':
      return 'Demo tampered event restored';
    default:
      // Never expose raw internal event type strings
      return viewerRole === 'Supplier' ? 'Record updated' : 'System event recorded';
  }
}

export async function getPurchaseOrderTimeline(
  orgId: string,
  poId: string,
  principal: {
    userId: string;
    role: string;
  },
  query: { cursor?: number; limit?: number; sortOrder?: 'asc' | 'desc' } = {},
) {
  if (principal.role === 'Supplier') {
    throw forbidden('Supplier accounts must use the magic-link portal timeline');
  }

  const po = await PurchaseOrder.findOne({ _id: poId, orgId }).lean();
  if (!po) throw notFound('PurchaseOrder');

  const isBlind = await isBlindReceivingForPO(orgId, po.blindReceiving);
  if (principal.role === 'Warehouse' && isBlind) {
    throw forbidden('Timeline is restricted for Warehouse in blind receiving mode');
  }

  // Lazy intent recovery on read
  await sweepPendingDisputeIntents({ orgId, poId });

  const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
  const sortDir = query.sortOrder === 'desc' ? -1 : 1;

  // Query raw collection / Event model so even newly added/unlisted event types are safely seen & filtered
  const eventFilter: Record<string, unknown> = {
    chainId: new mongoose.Types.ObjectId(poId),
  };
  if (query.cursor !== undefined && !Number.isNaN(query.cursor)) {
    eventFilter.seq = sortDir === 1 ? { $gt: query.cursor } : { $lt: query.cursor };
  }

  // Fetch all matching events sorted by seq and filter by strict read-time visibility / role allowlist
  const rawDocs = await Event.collection.find(eventFilter).sort({ seq: sortDir }).toArray();

  // Verify org boundary on PO-owned events or allow system/test events keyed to this verified org's PO
  const typedDocs = rawDocs as unknown as Array<{
    _id: mongoose.Types.ObjectId;
    seq: number;
    type: string;
    actor: string;
    timestamp: string;
    hash: string;
    shipmentId?: mongoose.Types.ObjectId;
    payload?: Record<string, unknown>;
  }>;

  const evidenceIds = typedDocs
    .map((d) => d.payload?.evidenceId)
    .filter((id): id is string => typeof id === 'string' && mongoose.isValidObjectId(id));
  const noteIds = typedDocs
    .flatMap((d) => [d.payload?.noteId, d.payload?.closingNoteId, d.payload?.reopenNoteId])
    .filter((id): id is string => typeof id === 'string' && mongoose.isValidObjectId(id));
  const partyIds = typedDocs
    .flatMap((d) => [d.payload?.authorPartyId, d.payload?.signerPartyId, d.payload?.actorPartyId])
    .filter((id): id is string => typeof id === 'string' && mongoose.isValidObjectId(id));

  const [evidences, disputes, notes, parties] = await Promise.all([
    evidenceIds.length > 0
      ? Evidence.find({ _id: { $in: evidenceIds }, orgId }).lean()
      : Promise.resolve([]),
    Dispute.find({ orgId, poId }).select('slaDeadline').lean(),
    noteIds.length > 0
      ? MutableNote.find({ _id: { $in: noteIds }, orgId }).lean()
      : Promise.resolve([]),
    partyIds.length > 0
      ? Party.find({ _id: { $in: partyIds }, orgId })
          .select('name kind')
          .lean()
      : Promise.resolve([]),
  ]);

  const evidenceMap = new Map(evidences.map((ev) => [ev._id.toString(), ev]));
  const noteMap = new Map(notes.map((n) => [n._id.toString(), n]));
  const partyMap = new Map(parties.map((pt) => [pt._id.toString(), pt]));

  // Resolve actor metadata for Admin / Manager
  const actorUserIds = typedDocs.map((d) => d.actor).filter((a) => mongoose.isValidObjectId(a));
  const users =
    actorUserIds.length > 0
      ? await User.find({ _id: { $in: actorUserIds } })
          .select('name role')
          .lean()
      : [];
  const userMap = new Map(users.map((u) => [u._id.toString(), u]));

  const visibleItems: TimelineItemDTO[] = [];
  for (const evt of typedDocs) {
    const payload = (evt.payload ?? {}) as Record<string, unknown>;
    const evId = typeof payload.evidenceId === 'string' ? payload.evidenceId : undefined;
    const evDoc = evId ? evidenceMap.get(evId) : undefined;

    if (principal.role === 'Warehouse') {
      // Strict allowlist: unknown/future or dispute/comment/internal events are hidden by default
      if (!WAREHOUSE_ALLOWED_EVENT_TYPES.has(evt.type)) {
        continue;
      }
    }

    const visibility = resolveEventVisibility({
      type: evt.type,
      payload,
      evidenceShareWithSupplier: evDoc?.shareWithSupplier,
    });

    const userInfo = userMap.get(evt.actor);
    const partyInfo =
      typeof payload.authorPartyId === 'string' ? partyMap.get(payload.authorPartyId) : undefined;
    const actorName = evt.actor.startsWith('system')
      ? 'ProofChain System'
      : evt.actor.startsWith('supplier:')
        ? 'Supplier'
        : (userInfo?.name ?? partyInfo?.name ?? 'Staff');
    const actorRole = evt.actor.startsWith('system')
      ? 'system'
      : evt.actor.startsWith('supplier:')
        ? 'Supplier'
        : (userInfo?.role ?? 'User');

    const safePayload =
      principal.role === 'Warehouse'
        ? (scrubPricesDeep(payload) as Record<string, unknown>)
        : payload;

    const primaryNoteId =
      typeof payload.noteId === 'string'
        ? payload.noteId
        : typeof payload.closingNoteId === 'string'
          ? payload.closingNoteId
          : typeof payload.reopenNoteId === 'string'
            ? payload.reopenNoteId
            : undefined;
    const resolvedNote = primaryNoteId ? noteMap.get(primaryNoteId) : undefined;
    const resolvedBody =
      resolvedNote && (principal.role !== 'Warehouse' || resolvedNote.visibility === 'shared')
        ? resolvedNote.body
        : typeof safePayload.body === 'string'
          ? safePayload.body
          : undefined;

    const evidenceRefs = evDoc
      ? [
          {
            _id: evDoc._id.toString(),
            type: evDoc.type,
            filename: evDoc.filename,
            mimeType: evDoc.mimeType,
            url: evDoc.url,
            ...(evDoc.previewUrl ? { previewUrl: evDoc.previewUrl } : {}),
            sha256: evDoc.sha256,
            shareWithSupplier: evDoc.shareWithSupplier ?? true,
            ...(evDoc.signatureRole ? { signatureRole: evDoc.signatureRole } : {}),
            ...(evDoc.signatureStatus ? { signatureStatus: evDoc.signatureStatus } : {}),
            ...(evDoc.signatureRefused ? { signatureRefused: evDoc.signatureRefused } : {}),
            ...(evDoc.refusalReason ? { refusalReason: evDoc.refusalReason } : {}),
            // Flags & EXIF GPS/device strictly Manager/Admin only
            ...(principal.role === 'Admin' || principal.role === 'Manager'
              ? {
                  suspiciousFlags: evDoc.suspiciousFlags,
                  severity: evDoc.severity,
                  ...(evDoc.exif
                    ? {
                        exif: {
                          ...(evDoc.exif.takenAt
                            ? { takenAt: evDoc.exif.takenAt.toISOString() }
                            : {}),
                          ...(evDoc.exif.tzKnown !== undefined
                            ? { tzKnown: evDoc.exif.tzKnown }
                            : {}),
                          ...(evDoc.exif.gps ? { gps: evDoc.exif.gps } : {}),
                          ...(evDoc.exif.device ? { device: evDoc.exif.device } : {}),
                        },
                      }
                    : {}),
                }
              : evDoc.exif?.takenAt
                ? {
                    exif: {
                      takenAt: evDoc.exif.takenAt.toISOString(),
                      tzKnown: evDoc.exif.tzKnown,
                    },
                  }
                : {}),
          },
        ]
      : [];

    visibleItems.push({
      _id: evt._id.toString(),
      seq: evt.seq,
      type: evt.type,
      timestamp: evt.timestamp,
      visibility,
      summary: summarizeLedgerEvent(
        { type: evt.type, payload: safePayload },
        (principal.role as 'Admin' | 'Manager' | 'Warehouse') || 'Manager',
        resolvedBody,
      ),
      actorId: evt.actor,
      actorName,
      actorRole,
      shortHash: evt.hash.slice(0, 12),
      hash: evt.hash,
      shipmentId: evt.shipmentId ? evt.shipmentId.toString() : null,
      payload: {
        ...safePayload,
        ...(resolvedBody && (evt.type === 'COMMENT_ADDED' || evt.type === 'COMMENT_SHARED')
          ? { body: resolvedBody }
          : {}),
      },
      evidenceRefs,
    });

    if (visibleItems.length > limit) break;
  }

  const hasMore = visibleItems.length > limit;
  const pageItems = hasMore ? visibleItems.slice(0, limit) : visibleItems;
  const nextCursor = hasMore ? pageItems[pageItems.length - 1]!.seq : null;

  return {
    items: pageItems,
    nextCursor,
    hasMore,
    serverNow: new Date().toISOString(),
    slaDeadlines:
      principal.role === 'Warehouse' ? [] : disputes.map((d) => d.slaDeadline.toISOString()),
  };
}
