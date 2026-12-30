import mongoose, { type Document, Schema } from 'mongoose';

export const EVIDENCE_PACK_VARIANTS = ['internal', 'shareable'] as const;
export type EvidencePackVariant = (typeof EVIDENCE_PACK_VARIANTS)[number];

export interface IEvidencePackManifestEntry {
  evidenceId: string;
  filename: string;
  sha256: string;
  type: string;
  status?: 'present' | 'erased';
}

export interface IEvidencePack extends Document {
  _id: mongoose.Types.ObjectId;
  /** Random 128-bit 32-hex identifier (never ObjectId) */
  packId: string;
  orgId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  variant: EvidencePackVariant;
  integrityValid: boolean;
  status: 'pending' | 'processing' | 'ready' | 'failed';
  lockedUntil?: Date;
  claimedBy?: string;
  attempts?: number;
  packSha256?: string;
  attestedValidAtSeq: number;
  attestedHeadHash: string;
  manifest: IEvidencePackManifestEntry[];
  anchorStatus?: 'anchored' | 'unanchored';
  anchorAttestation?: Record<string, unknown> | null;
  storageKey?: string;
  errorMessage?: string;
  generatedAt: Date;
  createdBy?: mongoose.Types.ObjectId;
}

const evidencePackSchema = new Schema<IEvidencePack>(
  {
    packId: { type: String, required: true, unique: true, match: /^[a-f0-9]{32}$/i },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    variant: { type: String, enum: EVIDENCE_PACK_VARIANTS, default: 'internal', required: true },
    integrityValid: { type: Boolean, default: true, required: true },
    status: {
      type: String,
      enum: ['pending', 'processing', 'ready', 'failed'],
      default: 'pending',
    },
    lockedUntil: { type: Date, required: false },
    claimedBy: { type: String, required: false },
    attempts: { type: Number, default: 0 },
    packSha256: { type: String, match: /^[a-f0-9]{64}$/i, required: false },
    attestedValidAtSeq: { type: Number, required: true, min: 0 },
    attestedHeadHash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    manifest: {
      type: [
        new Schema(
          {
            evidenceId: { type: String, required: true },
            filename: { type: String, required: true },
            sha256: { type: String, required: true },
            type: { type: String, required: true },
            status: { type: String, enum: ['present', 'erased'], required: false },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    anchorStatus: {
      type: String,
      enum: ['anchored', 'unanchored'],
      default: 'unanchored',
    },
    anchorAttestation: { type: Schema.Types.Mixed, required: false },
    storageKey: { type: String, required: false },
    errorMessage: { type: String, required: false },
    generatedAt: { type: Date, required: true, default: Date.now },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
  },
  { timestamps: true },
);

export const EvidencePack = mongoose.model<IEvidencePack>('EvidencePack', evidencePackSchema);
