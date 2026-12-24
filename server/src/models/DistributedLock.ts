import mongoose, { type Document, Schema } from 'mongoose';

export interface IDistributedLock extends Document {
  name: string;
  owner: string | null;
  fence: number;
  expiresAt: Date;
}

const distributedLockSchema = new Schema<IDistributedLock>(
  {
    name: { type: String, required: true, unique: true },
    owner: { type: String, default: null },
    fence: { type: Number, required: true, default: 0, min: 0 },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'locks', timestamps: true },
);

export const DistributedLock = mongoose.model<IDistributedLock>(
  'DistributedLock',
  distributedLockSchema,
);
