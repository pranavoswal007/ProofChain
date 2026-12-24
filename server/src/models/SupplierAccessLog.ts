import mongoose, { type Document, Schema } from 'mongoose';

export interface ISupplierAccessLog extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  disputeId: mongoose.Types.ObjectId;
  tokenId: mongoose.Types.ObjectId;
  action: string;
  ipTruncated: string;
  userAgent: string;
  createdAt: Date;
}

const supplierAccessLogSchema = new Schema<ISupplierAccessLog>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: true, index: true },
    tokenId: { type: Schema.Types.ObjectId, ref: 'MagicLinkToken', required: true, index: true },
    action: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    ipTruncated: { type: String, required: true, trim: true },
    userAgent: { type: String, required: true, trim: true, maxlength: 300 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const SupplierAccessLog = mongoose.model<ISupplierAccessLog>(
  'SupplierAccessLog',
  supplierAccessLogSchema,
);
