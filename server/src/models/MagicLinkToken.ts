import mongoose, { type Document, Schema } from 'mongoose';

export interface IMagicLinkToken extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  disputeId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  supplierId: mongoose.Types.ObjectId;
  supplierEmail: string;
  supplierName: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt?: Date;
  revokedBy?: mongoose.Types.ObjectId;
  lastUsedAt?: Date;
  firstViewedAt?: Date;
  stepUpCodeHash?: string;
  stepUpExpiresAt?: Date;
  stepUpAttempts: number;
  stepUpRequestedAt?: Date;
  stepUpVerifiedAt?: Date;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const magicLinkTokenSchema = new Schema<IMagicLinkToken>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: false },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    supplierEmail: { type: String, required: true, lowercase: true, trim: true },
    supplierName: { type: String, required: true, trim: true },
    tokenHash: { type: String, required: true, unique: true, match: /^[a-f0-9]{64}$/i },
    expiresAt: { type: Date, required: true, index: true },
    revokedAt: { type: Date, required: false },
    revokedBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    lastUsedAt: { type: Date, required: false },
    firstViewedAt: { type: Date, required: false },
    stepUpCodeHash: { type: String, required: false },
    stepUpExpiresAt: { type: Date, required: false },
    stepUpAttempts: { type: Number, default: 0, min: 0 },
    stepUpRequestedAt: { type: Date, required: false },
    stepUpVerifiedAt: { type: Date, required: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

magicLinkTokenSchema.index({ disputeId: 1, revokedAt: 1, expiresAt: 1 });

export const MagicLinkToken = mongoose.model<IMagicLinkToken>(
  'MagicLinkToken',
  magicLinkTokenSchema,
);
