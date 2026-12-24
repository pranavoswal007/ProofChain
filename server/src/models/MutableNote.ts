import mongoose, { type Document, Schema } from 'mongoose';

export const MUTABLE_NOTE_KINDS = [
  'comment',
  'resolution_note',
  'override_reason',
  'reopen_reason',
  'refusal_reason',
  'low_photo_reason',
  'void_reason',
  'supplier_message',
  'transition_note',
] as const;
export type MutableNoteKind = (typeof MUTABLE_NOTE_KINDS)[number];

/**
 * Stores free-text notes outside the immutable Event ledger.
 * Ledger events carry only `{ noteId, contentSha256 }` so free text can be
 * redacted/erased under PII policy without breaking chain integrity.
 */
export interface IMutableNote extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  disputeId?: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  partyId?: mongoose.Types.ObjectId;
  kind: MutableNoteKind;
  visibility: 'internal' | 'shared';
  body: string;
  contentSha256: string;
  erasedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const mutableNoteSchema = new Schema<IMutableNote>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    disputeId: { type: Schema.Types.ObjectId, ref: 'Dispute', required: false, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: false, index: true },
    partyId: { type: Schema.Types.ObjectId, ref: 'Party', required: false, index: true },
    kind: { type: String, enum: MUTABLE_NOTE_KINDS, required: true },
    visibility: { type: String, enum: ['internal', 'shared'], default: 'internal' },
    body: { type: String, required: true, trim: true, maxlength: 2000 },
    contentSha256: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    erasedAt: { type: Date, required: false },
  },
  { collection: 'mutable_notes', timestamps: true },
);

mutableNoteSchema.index({ poId: 1, createdAt: 1 });

export const MutableNote = mongoose.model<IMutableNote>('MutableNote', mutableNoteSchema);
