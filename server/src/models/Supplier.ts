import mongoose, { type Document, Schema } from 'mongoose';

export interface ISupplierRatingMetrics {
  onTimeRate: number;
  accuracyRate: number;
  disputeCount: number;
  totalOrders: number;
  totalShipments: number;
  score: number;
}

export interface ISupplier extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  name: string;
  contact: {
    person: string;
    phone: string;
    address?: string;
  };
  email: string;
  ratingMetrics: ISupplierRatingMetrics;
  createdAt: Date;
  updatedAt: Date;
}

const supplierSchema = new Schema<ISupplier>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 150 },
    contact: {
      person: { type: String, required: true, trim: true, maxlength: 120 },
      phone: { type: String, required: true, trim: true, maxlength: 40 },
      address: { type: String, trim: true, maxlength: 300 },
    },
    email: { type: String, required: true, lowercase: true, trim: true },
    ratingMetrics: {
      onTimeRate: { type: Number, default: 100, min: 0, max: 100 },
      accuracyRate: { type: Number, default: 100, min: 0, max: 100 },
      disputeCount: { type: Number, default: 0, min: 0 },
      totalOrders: { type: Number, default: 0, min: 0 },
      totalShipments: { type: Number, default: 0, min: 0 },
      score: { type: Number, default: 5, min: 0, max: 5 },
    },
  },
  { timestamps: true },
);

supplierSchema.index({ orgId: 1, email: 1 }, { unique: true });
supplierSchema.index({ orgId: 1, name: 1 });

export const Supplier = mongoose.model<ISupplier>('Supplier', supplierSchema);
