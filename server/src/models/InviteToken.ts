import mongoose, { type Document, Schema } from 'mongoose';
import { USER_ROLES, type UserRole } from './User';

export interface IInviteToken extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  email: string;
  role: UserRole;
  supplierId?: mongoose.Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  usedAt?: Date;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
}

const inviteTokenSchema = new Schema<IInviteToken>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    role: { type: String, enum: USER_ROLES, required: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: false },
    tokenHash: { type: String, required: true, unique: true, match: /^[a-f0-9]{64}$/i },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, required: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const InviteToken = mongoose.model<IInviteToken>('InviteToken', inviteTokenSchema);
