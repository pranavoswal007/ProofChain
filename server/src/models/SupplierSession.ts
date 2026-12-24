import mongoose, { type Document, Schema } from 'mongoose';

export interface ISupplierSession extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  tokenId: mongoose.Types.ObjectId;
  disputeId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  supplierId: mongoose.Types.ObjectId;
  supplierEmail: string;
  supplierName: string;
  sessionHash: string;
  csrfToken: string;
  lastActivityAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  stepUpVerifiedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const supplierSessionSchema = new Schema<ISupplierSession>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    tokenId: { type: Schema.Types.ObjectId, ref: 'MagicLinkToken', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: false },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true },
    supplierEmail: { type: String, required: true, lowercase: true, trim: true },
    supplierName: { type: String, required: true, trim: true },
    sessionHash: { type: String, required: true, unique: true, match: /^[a-f0-9]{64}$/i },
    csrfToken: { type: String, required: true },
    lastActivityAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true },
    stepUpVerifiedAt: { type: Date, required: false },
  },
  { timestamps: true },
);

supplierSessionSchema.index({ absoluteExpiresAt: 1 }, { expireAfterSeconds: 0 });

export const SupplierSession = mongoose.model<ISupplierSession>(
  'SupplierSession',
  supplierSessionSchema,
);
