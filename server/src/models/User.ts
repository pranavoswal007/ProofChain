import mongoose, { type Document, Schema } from 'mongoose';

export const USER_ROLES = ['Admin', 'Manager', 'Warehouse', 'Supplier'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export interface IUser extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  orgId: mongoose.Types.ObjectId;
  supplierId?: mongoose.Types.ObjectId;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: USER_ROLES, required: true, default: 'Warehouse' },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

userSchema.index({ orgId: 1, role: 1 });

export const User = mongoose.model<IUser>('User', userSchema);
