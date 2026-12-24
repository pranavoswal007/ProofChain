import mongoose, { type Document, Schema } from 'mongoose';

export const PARTY_KINDS = ['user', 'supplier', 'driver', 'receiver', 'system'] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];

/**
 * Mutable party identity table referenced by opaque ID inside ledger events.
 * Stores names and emails outside the immutable Event ledger so GDPR PII erasure
 * never invalidates historical HMAC chain verification.
 */
export interface IParty extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  kind: PartyKind;
  userId?: mongoose.Types.ObjectId;
  supplierId?: mongoose.Types.ObjectId;
  name: string;
  email?: string;
  erasedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const partySchema = new Schema<IParty>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    kind: { type: String, enum: PARTY_KINDS, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: false, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: false, index: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    email: { type: String, required: false, trim: true, lowercase: true, maxlength: 200 },
    erasedAt: { type: Date, required: false },
  },
  { collection: 'parties', timestamps: true },
);

partySchema.index(
  { orgId: 1, kind: 1, userId: 1 },
  { unique: true, partialFilterExpression: { userId: { $exists: true } } },
);
partySchema.index(
  { orgId: 1, kind: 1, supplierId: 1 },
  { unique: true, partialFilterExpression: { supplierId: { $exists: true } } },
);

export const Party = mongoose.model<IParty>('Party', partySchema);
