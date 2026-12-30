import mongoose, { type Document, Schema } from 'mongoose';

export interface IAnomalyDismissal extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  anomalyKey: string;
  anomalyType: string;
  supplierId?: mongoose.Types.ObjectId;
  sku?: string;
  reason: string;
  dismissedBy: mongoose.Types.ObjectId;
  dismissedAt: Date;
  createdAt: Date;
}

const anomalyDismissalSchema = new Schema<IAnomalyDismissal>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    anomalyKey: { type: String, required: true, trim: true, maxlength: 200 },
    anomalyType: { type: String, required: true, trim: true, maxlength: 64 },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: false },
    sku: { type: String, trim: true, uppercase: true, required: false },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    dismissedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    dismissedAt: { type: Date, required: true, default: Date.now },
  },
  { collection: 'anomaly_dismissals', timestamps: true },
);

anomalyDismissalSchema.index({ orgId: 1, anomalyKey: 1 }, { unique: true });

export const AnomalyDismissal = mongoose.model<IAnomalyDismissal>(
  'AnomalyDismissal',
  anomalyDismissalSchema,
);
