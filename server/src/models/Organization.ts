import mongoose, { type Document, Schema } from 'mongoose';

export interface IOrganization extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  settings: {
    defaultSlaDays: number;
    currency: string;
    blindReceiving: boolean;
    warehouseCanSeePrices: boolean;
    requireDriverSignatureOrReason: boolean;
    minDeliveryPhotos: number;
    timezone: string;
    magicLinkTtlDays: number;
    autoCloseReceiving: boolean;
    requireSupplierStepUp: boolean;
  };
  createdAt: Date;
  updatedAt: Date;
}

const organizationSchema = new Schema<IOrganization>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    settings: {
      defaultSlaDays: { type: Number, default: 5, min: 1, max: 60 },
      currency: { type: String, default: 'INR', uppercase: true, minlength: 3, maxlength: 3 },
      blindReceiving: { type: Boolean, default: false },
      warehouseCanSeePrices: { type: Boolean, default: false },
      requireDriverSignatureOrReason: { type: Boolean, default: true },
      minDeliveryPhotos: { type: Number, default: 1, min: 0, max: 20 },
      timezone: { type: String, default: 'Asia/Kolkata', trim: true },
      magicLinkTtlDays: { type: Number, default: 7, min: 1, max: 30 },
      autoCloseReceiving: { type: Boolean, default: false },
      requireSupplierStepUp: { type: Boolean, default: false },
    },
  },
  { timestamps: true },
);

export const Organization = mongoose.model<IOrganization>('Organization', organizationSchema);
