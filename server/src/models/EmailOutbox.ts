import mongoose, { type Document, Schema } from 'mongoose';

export const EMAIL_TEMPLATES = [
  'supplier_request',
  'sla_warning',
  'dispute_escalated',
  'dispute_resolved',
  'step_up_code',
] as const;
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];

export const EMAIL_OUTBOX_STATUSES = ['pending', 'sending', 'sent', 'failed'] as const;
export type EmailOutboxStatus = (typeof EMAIL_OUTBOX_STATUSES)[number];

export interface IEmailOutbox extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  disputeId?: mongoose.Types.ObjectId;
  poId?: mongoose.Types.ObjectId;
  to: string;
  template: EmailTemplate;
  payload: {
    keyId: string;
    iv: string;
    tag: string;
    ct: string;
  };
  status: EmailOutboxStatus;
  attempts: number;
  nextAttemptAt: Date;
  sentAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const emailOutboxSchema = new Schema<IEmailOutbox>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: false, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: false, index: true },
    to: { type: String, required: true, trim: true, lowercase: true },
    template: { type: String, enum: EMAIL_TEMPLATES, required: true },
    payload: {
      keyId: { type: String, required: true },
      iv: { type: String, required: true },
      tag: { type: String, required: true },
      ct: { type: String, required: false, default: '' },
    },
    status: { type: String, enum: EMAIL_OUTBOX_STATUSES, default: 'pending', index: true },
    attempts: { type: Number, default: 0, min: 0 },
    nextAttemptAt: { type: Date, required: true, default: Date.now, index: true },
    sentAt: { type: Date, required: false },
    lastError: { type: String, required: false, trim: true, maxlength: 500 },
  },
  { collection: 'email_outbox', timestamps: true },
);

// Automatically purge sent rows after 24 hours (in addition to wiping `payload.ct` immediately on send)
emailOutboxSchema.index({ sentAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

export const EmailOutbox = mongoose.model<IEmailOutbox>('EmailOutbox', emailOutboxSchema);
