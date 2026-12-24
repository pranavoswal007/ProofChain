import mongoose, { type Document, Schema } from 'mongoose';

export const SECURITY_EVENT_TYPES = [
  'INTEGRITY_FAILURE_DETECTED',
  'INTEGRITY_FAILURE_ACKNOWLEDGED',
  'SCHEDULED_INTEGRITY_SWEEP_FAILED',
] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];

/**
 * Separate append-only security_events audit collection.
 * Never written into a broken PO ledger chain; records tamper detections,
 * scheduled integrity sweep failures, and Admin acknowledgements.
 */
export interface ISecurityEvent extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  disputeId?: mongoose.Types.ObjectId;
  eventType: SecurityEventType;
  brokenAtIndex?: number | null;
  reason: string;
  actorId?: string;
  acknowledgementReason?: string;
  createdAt: Date;
}

const securityEventSchema = new Schema<ISecurityEvent>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: false, index: true },
    eventType: { type: String, enum: SECURITY_EVENT_TYPES, required: true, index: true },
    brokenAtIndex: { type: Number, required: false, default: null },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    actorId: { type: String, required: false, trim: true },
    acknowledgementReason: { type: String, required: false, trim: true, maxlength: 1000 },
  },
  {
    collection: 'security_events',
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  },
);

securityEventSchema.index({ orgId: 1, poId: 1, createdAt: -1 });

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
