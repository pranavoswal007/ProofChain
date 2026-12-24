import mongoose, { type Document, Schema } from 'mongoose';
import { USER_ROLES, type UserRole } from './User';

export const NOTIFICATION_TYPES = [
  'DISPUTE_OPENED',
  'DISPUTE_ESCALATED',
  'DISPUTE_RESOLVED',
  'SUPPLIER_RESPONDED',
  'SLA_WARNING',
  'DELIVERY_WINDOW_PASSED',
  'INTEGRITY_FAILURE_DETECTED',
  'INTEGRITY_FAILURE_ACKNOWLEDGED',
  'OUTBOX_EMAIL_FAILED',
  'SHIPMENT_RECORDED',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * Structured notifications only: stores type + object references, NEVER monetary amounts
 * or free-text descriptions. Role-appropriate labels are rendered dynamically at read time.
 */
export interface INotification extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  type: NotificationType;
  targetRoles: UserRole[];
  targetUserId?: mongoose.Types.ObjectId;
  poId?: mongoose.Types.ObjectId;
  disputeId?: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  packId?: string;
  securityEventId?: mongoose.Types.ObjectId;
  readByUserIds: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    targetRoles: { type: [{ type: String, enum: USER_ROLES }], required: true, default: [] },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', required: false, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: false },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: false },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: false },
    packId: { type: String, required: false },
    securityEventId: { type: Schema.Types.ObjectId, ref: 'SecurityEvent', required: false },
    readByUserIds: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
  },
  { collection: 'notifications', timestamps: true },
);

notificationSchema.index({ orgId: 1, createdAt: -1 });
notificationSchema.index({ orgId: 1, targetRoles: 1, createdAt: -1 });

export const Notification = mongoose.model<INotification>('Notification', notificationSchema);
