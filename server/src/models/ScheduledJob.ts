import mongoose, { type Document, Schema } from 'mongoose';

export const SCHEDULED_JOB_STATUSES = ['pending', 'running', 'done', 'failed'] as const;
export type ScheduledJobStatus = (typeof SCHEDULED_JOB_STATUSES)[number];

export const SCHEDULED_JOB_TYPES = [
  'sla_warning',
  'sla_escalate',
  'delivery_window_notice',
  'integrity_sweep',
  'anchor_org',
] as const;
export type ScheduledJobType = (typeof SCHEDULED_JOB_TYPES)[number];

export interface IScheduledJob extends Document {
  _id: mongoose.Types.ObjectId;
  jobKey: string;
  orgId: mongoose.Types.ObjectId;
  poId?: mongoose.Types.ObjectId;
  disputeId?: mongoose.Types.ObjectId;
  jobType: ScheduledJobType;
  status: ScheduledJobStatus;
  attempts: number;
  runAfter: Date;
  lockedUntil?: Date;
  lastFence?: number;
  lastError?: string;
  meta?: Record<string, unknown>;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const scheduledJobSchema = new Schema<IScheduledJob>(
  {
    jobKey: { type: String, required: true, unique: true },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: false, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: false, index: true },
    jobType: { type: String, enum: SCHEDULED_JOB_TYPES, required: true },
    status: { type: String, enum: SCHEDULED_JOB_STATUSES, default: 'pending', index: true },
    attempts: { type: Number, default: 0, min: 0 },
    runAfter: { type: Date, required: true, index: true },
    lockedUntil: { type: Date, required: false },
    lastFence: { type: Number, required: false },
    lastError: { type: String, required: false },
    meta: { type: Schema.Types.Mixed, required: false },
    completedAt: { type: Date, required: false },
  },
  { collection: 'scheduled_jobs', timestamps: true },
);

scheduledJobSchema.index({ status: 1, runAfter: 1 });

export const ScheduledJob = mongoose.model<IScheduledJob>('ScheduledJob', scheduledJobSchema);
