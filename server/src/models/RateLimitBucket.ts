import mongoose, { type Document, Schema } from 'mongoose';

export interface IRateLimitBucket extends Document {
  key: string;
  count: number;
  resetAt: Date;
}

const rateLimitBucketSchema = new Schema<IRateLimitBucket>(
  {
    key: { type: String, required: true, unique: true },
    count: { type: Number, required: true, default: 0, min: 0 },
    resetAt: { type: Date, required: true },
  },
  { versionKey: false },
);

rateLimitBucketSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimitBucket = mongoose.model<IRateLimitBucket>(
  'RateLimitBucket',
  rateLimitBucketSchema,
);
