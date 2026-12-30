import mongoose, { type Document, Schema } from 'mongoose';

export const EVENT_TYPES = [
  'PO_CREATED',
  'PO_RECEIVING_CLOSED',
  'SHIPMENT_RECORDED',
  'SHIPMENT_RECEIVED_SUBMITTED',
  'RECONCILIATION_COMPLETED',
  'EVIDENCE_UPLOADED',
  'EVIDENCE_REVALIDATED',
  'EVIDENCE_VOIDED',
  'EVIDENCE_ERASED',
  'DRIVER_SIGNATURE_REFUSED',
  'LOW_PHOTO_COUNT_EXPLAINED',
  'DISPUTE_OPENED',
  'DISPUTE_UPDATED',
  'DISPUTE_SUPPLIER_NOTIFIED',
  'DISPUTE_UNDER_REVIEW',
  'DISPUTE_REOPENED',
  'DISPUTE_RESOLUTION_PROPOSED',
  'MANAGER_ATTESTED_SUPPLIER_AGREEMENT',
  'MAGIC_LINK_ISSUED',
  'MAGIC_LINK_REVOKED',
  'OUTBOX_EMAIL_RESENT',
  'SUPPLIER_MAGIC_LINK_ISSUED',
  'SUPPLIER_PORTAL_VIEWED',
  'SUPPLIER_ACKNOWLEDGED',
  'SUPPLIER_LIABILITY_ACCEPTED',
  'SUPPLIER_CONTESTED',
  'SUPPLIER_RESOLUTION_ACCEPTED',
  'SUPPLIER_RESPONDED',
  'COMMENT_ADDED',
  'COMMENT_SHARED',
  'PAYMENT_HOLD_SET',
  'PAYMENT_HOLD_CLEARED',
  'SLA_WARNING_SENT',
  'DELIVERY_WINDOW_PASSED_NOTICE',
  'DISPUTE_ESCALATED',
  'DISPUTE_RESOLVED',
  'PACK_GENERATED',
  'PACK_ANCHOR_REFRESHED',
  'DEMO_TAMPER_APPLIED',
  'DEMO_TAMPER_RESTORED',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/**
 * Strict static read-time visibility map.
 * Any unlisted or newly added future event type defaults to 'internal' (Admin/Manager only).
 */
export const EVENT_VISIBILITY_MAP: Readonly<Record<string, 'internal' | 'shared'>> = {
  PO_CREATED: 'shared',
  PO_RECEIVING_CLOSED: 'internal',
  SHIPMENT_RECORDED: 'shared',
  SHIPMENT_RECEIVED_SUBMITTED: 'shared',
  RECONCILIATION_COMPLETED: 'internal',
  EVIDENCE_UPLOADED: 'shared', // Refined at read-time via evidence.shareWithSupplier
  EVIDENCE_REVALIDATED: 'internal',
  EVIDENCE_VOIDED: 'internal',
  EVIDENCE_ERASED: 'shared',
  DRIVER_SIGNATURE_REFUSED: 'shared',
  LOW_PHOTO_COUNT_EXPLAINED: 'internal',
  DISPUTE_OPENED: 'shared',
  DISPUTE_UPDATED: 'shared',
  DISPUTE_SUPPLIER_NOTIFIED: 'shared',
  DISPUTE_UNDER_REVIEW: 'shared',
  DISPUTE_REOPENED: 'shared',
  DISPUTE_RESOLUTION_PROPOSED: 'shared',
  MANAGER_ATTESTED_SUPPLIER_AGREEMENT: 'internal',
  MAGIC_LINK_ISSUED: 'internal',
  MAGIC_LINK_REVOKED: 'internal',
  OUTBOX_EMAIL_RESENT: 'internal',
  SUPPLIER_MAGIC_LINK_ISSUED: 'internal',
  SUPPLIER_PORTAL_VIEWED: 'internal',
  SUPPLIER_ACKNOWLEDGED: 'shared',
  SUPPLIER_LIABILITY_ACCEPTED: 'shared',
  SUPPLIER_CONTESTED: 'shared',
  SUPPLIER_RESOLUTION_ACCEPTED: 'shared',
  SUPPLIER_RESPONDED: 'shared',
  COMMENT_ADDED: 'internal', // Refined at read-time via payload.visibility === 'shared'
  COMMENT_SHARED: 'shared',
  PAYMENT_HOLD_SET: 'internal',
  PAYMENT_HOLD_CLEARED: 'internal',
  SLA_WARNING_SENT: 'internal',
  DELIVERY_WINDOW_PASSED_NOTICE: 'internal',
  DISPUTE_ESCALATED: 'shared',
  DISPUTE_RESOLVED: 'shared',
  PACK_GENERATED: 'internal',
  PACK_ANCHOR_REFRESHED: 'internal',
  DEMO_TAMPER_APPLIED: 'internal',
  DEMO_TAMPER_RESTORED: 'internal',
};

/**
 * Strict allowlist of event types non-blind Warehouse users may view on PO timeline/events.
 * Anything else (including future event types) is hidden by default.
 */
export const WAREHOUSE_ALLOWED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'PO_CREATED',
  'SHIPMENT_RECORDED',
  'SHIPMENT_RECEIVED_SUBMITTED',
  'EVIDENCE_UPLOADED',
  'EVIDENCE_VOIDED',
  'EVIDENCE_ERASED',
  'DRIVER_SIGNATURE_REFUSED',
  'LOW_PHOTO_COUNT_EXPLAINED',
]);

export interface IEvent extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  /** Chain identifier — keyed by PurchaseOrder._id so the entire PO lifecycle shares one chain */
  chainId: mongoose.Types.ObjectId;
  /** Optional shipment reference for filtering shipment-level events */
  shipmentId?: mongoose.Types.ObjectId;
  /** Optional idempotency intent key (unique within chainId when present) */
  intentId?: string;
  seq: number;
  keyId: string;
  type: EventType;
  actor: string;
  payload: Record<string, unknown>;
  timestamp: string;
  prevHash: string;
  hash: string;
  createdAt: Date;
}

const eventSchema = new Schema<IEvent>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    chainId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: false, index: true },
    intentId: { type: String, required: false },
    seq: { type: Number, required: true, min: 0 },
    keyId: { type: String, required: true, trim: true, default: 'v1' },
    type: { type: String, enum: EVENT_TYPES, required: true },
    actor: { type: String, required: true, trim: true },
    payload: { type: Schema.Types.Mixed, required: true, default: {} },
    // Stored as canonical ISO-8601 string so hash recomputation is exact
    timestamp: { type: String, required: true },
    prevHash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    hash: { type: String, required: true, match: /^[a-f0-9]{64}$/i, unique: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  },
);

eventSchema.index({ chainId: 1, seq: 1 }, { unique: true });
eventSchema.index(
  { chainId: 1, intentId: 1 },
  { unique: true, partialFilterExpression: { intentId: { $type: 'string' } } },
);

// Append-only ledger protection: reject any update or delete operations via Mongoose.
const immutableError = () =>
  new Error('Event ledger is append-only: updates and deletions are strictly prohibited');

eventSchema.pre(
  /^(updateOne|updateMany|replaceOne|deleteOne|deleteMany|findOneAndUpdate|findOneAndReplace|findOneAndDelete|findByIdAndUpdate|findByIdAndDelete)$/,
  function () {
    throw immutableError();
  },
);

export const Event = mongoose.model<IEvent>('Event', eventSchema);
