import mongoose, { type Document, Schema } from 'mongoose';

export const ANCHOR_KEY_STATUSES = ['active', 'retired', 'compromised'] as const;
export type AnchorKeyStatus = (typeof ANCHOR_KEY_STATUSES)[number];

export interface IAnchorKey extends Document {
  _id: mongoose.Types.ObjectId;
  keyId: string;
  algorithm: 'Ed25519';
  publicKeyPem: string;
  status: AnchorKeyStatus;
  validFrom: Date;
  validUntil?: Date;
  compromisedFrom?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const anchorKeySchema = new Schema<IAnchorKey>(
  {
    keyId: { type: String, required: true, unique: true, trim: true, maxlength: 64 },
    algorithm: { type: String, enum: ['Ed25519'], default: 'Ed25519', required: true },
    publicKeyPem: { type: String, required: true },
    status: { type: String, enum: ANCHOR_KEY_STATUSES, default: 'active', required: true },
    validFrom: { type: Date, required: true, default: Date.now },
    validUntil: { type: Date, required: false },
    compromisedFrom: { type: Date, required: false },
  },
  { collection: 'anchor_keys', timestamps: true },
);

export const AnchorKey = mongoose.model<IAnchorKey>('AnchorKey', anchorKeySchema);
