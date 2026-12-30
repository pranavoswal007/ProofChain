import mongoose, { type Document, Schema } from 'mongoose';

export const SECURITY_EVENT_TYPES = [
  'INTEGRITY_FAILURE_DETECTED',
  'INTEGRITY_FAILURE_ACKNOWLEDGED',
  'SCHEDULED_INTEGRITY_SWEEP_FAILED',
  'INTEGRITY_SWEEP_TIMEOUT',
] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

/**
 * Separate append-only, hash-chained `security_events` audit collection.
 * Never written into a broken PO ledger chain; records tamper detections,
 * scheduled integrity sweep failures/timeouts, and scoped Admin acknowledgements.
 *
 * Production DB hardening: create an application MongoDB role granting ONLY
 * `insert` and `find` on `security_events` (no `update` or `remove` privileges).
 */
export interface ISecurityEvent extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  disputeId?: mongoose.Types.ObjectId;
  eventType: SecurityEventType;
  brokenAtIndex?: number | null;
  observedHeadHash?: string | null;
  reason: string;
  actorId?: string;
  acknowledgementReason?: string;
  seq: number;
  timestampIso: string;
  prevHash: string;
  hash: string;
  createdAt: Date;
}

const securityEventSchema = new Schema<ISecurityEvent>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: false, index: true },
    eventType: { type: String, enum: SECURITY_EVENT_TYPES, required: true, index: true },
    brokenAtIndex: { type: Number, required: false, default: null },
    observedHeadHash: { type: String, required: false, default: null },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    actorId: { type: String, required: false, trim: true },
    acknowledgementReason: { type: String, required: false, trim: true, maxlength: 1000 },
    seq: { type: Number, required: true, min: 0 },
    timestampIso: { type: String, required: true },
    prevHash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    hash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
  },
  {
    collection: 'security_events',
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  },
);

securityEventSchema.index({ orgId: 1, poId: 1, createdAt: -1 });
securityEventSchema.index({ orgId: 1, seq: 1 }, { unique: true });

// Append-only protection: never update or delete security_events
const immutableSecurityError = () =>
  new Error('security_events collection is append-only: updates and deletions are prohibited');

securityEventSchema.pre(
  /^(updateOne|updateMany|replaceOne|deleteOne|deleteMany|findOneAndUpdate|findOneAndReplace|findOneAndDelete|findByIdAndUpdate|findByIdAndDelete)$/,
  function () {
    throw immutableSecurityError();
  },
);

export const SecurityEvent = mongoose.model<ISecurityEvent>('SecurityEvent', securityEventSchema);
