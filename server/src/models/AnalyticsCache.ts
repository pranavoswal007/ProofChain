import mongoose, { type Document, Schema } from 'mongoose';

export interface IAnalyticsCache extends Document {
  _id: mongoose.Types.ObjectId;
  cacheKey: string;
  orgId: mongoose.Types.ObjectId;
  role: string;
  payload: unknown;
  expiresAt: Date;
  createdAt: Date;
}

const analyticsCacheSchema = new Schema<IAnalyticsCache>(
  {
    cacheKey: { type: String, required: true, unique: true },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    role: { type: String, required: true, trim: true },
    payload: { type: Schema.Types.Mixed, required: true },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'analytics_cache', timestamps: true },
);

analyticsCacheSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
analyticsCacheSchema.index({ orgId: 1, role: 1 });

export const AnalyticsCache = mongoose.model<IAnalyticsCache>(
  'AnalyticsCache',
  analyticsCacheSchema,
);
