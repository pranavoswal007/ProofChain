import mongoose, { type Document, Schema } from 'mongoose';

export interface ITamperBackup extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  eventId: mongoose.Types.ObjectId;
  originalDoc: Record<string, unknown>;
  tamperedBy: string;
  restoredAt?: Date;
  createdAt: Date;
}

const tamperBackupSchema = new Schema<ITamperBackup>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    originalDoc: { type: Schema.Types.Mixed, required: true },
    tamperedBy: { type: String, required: true },
    restoredAt: { type: Date, required: false },
  },
  { timestamps: true },
);

export const TamperBackup = mongoose.model<ITamperBackup>('TamperBackup', tamperBackupSchema);
