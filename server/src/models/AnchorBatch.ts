import mongoose, { type Document, Schema } from 'mongoose';

export const ANCHOR_PROVIDERS = ['rfc3161', 'local_file'] as const;
export type AnchorProviderType = (typeof ANCHOR_PROVIDERS)[number];

export const ANCHOR_BATCH_STATUSES = ['pending', 'confirmed', 'failed'] as const;
export type AnchorBatchStatus = (typeof ANCHOR_BATCH_STATUSES)[number];

export interface IMerkleProofStep {
  position: 'left' | 'right';
  hash: string;
}

export interface IAnchorLeafRecord {
  chainId: string;
  seq: number;
  headHash: string;
  leafHash: string;
  proof: IMerkleProofStep[];
}

export interface IAnchorBatch extends Document {
  _id: mongoose.Types.ObjectId;
  id: string;
  orgId: mongoose.Types.ObjectId;
  epoch: number;
  treeVersion: number;
  root: string;
  prevAnchorRoot: string;
  leafCount: number;
  leaves: IAnchorLeafRecord[];
  signature: string;
  keyId: string;
  provider: AnchorProviderType;
  providerReceipt: {
    genTime?: string;
    nonceHex?: string;
    tsaUrl?: string;
    tsaTokenBase64?: string;
    localLogEntryHash?: string;
  };
  status: AnchorBatchStatus;
  attempts: number;
  nextRetryAt?: Date;
  confirmedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const merkleProofStepSchema = new Schema<IMerkleProofStep>(
  {
    position: { type: String, enum: ['left', 'right'], required: true },
    hash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
  },
  { _id: false },
);

const anchorLeafSchema = new Schema<IAnchorLeafRecord>(
  {
    chainId: { type: String, required: true },
    seq: { type: Number, required: true, min: 0 },
    headHash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    leafHash: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    proof: { type: [merkleProofStepSchema], default: [] },
  },
  { _id: false },
);

const anchorBatchSchema = new Schema<IAnchorBatch>(
  {
    id: { type: String, required: true, unique: true, match: /^[a-f0-9]{32}$/i },
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    epoch: { type: Number, required: true, min: 0 },
    treeVersion: { type: Number, required: true, default: 1 },
    root: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    prevAnchorRoot: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    leafCount: { type: Number, required: true, min: 1 },
    leaves: { type: [anchorLeafSchema], required: true },
    signature: { type: String, required: true },
    keyId: { type: String, required: true, trim: true },
    provider: { type: String, enum: ANCHOR_PROVIDERS, required: true },
    providerReceipt: {
      genTime: { type: String, required: false },
      nonceHex: { type: String, required: false },
      tsaUrl: { type: String, required: false },
      tsaTokenBase64: { type: String, required: false },
      localLogEntryHash: { type: String, required: false },
    },
    status: { type: String, enum: ANCHOR_BATCH_STATUSES, default: 'pending', index: true },
    attempts: { type: Number, default: 0, min: 0 },
    nextRetryAt: { type: Date, required: false, index: true },
    confirmedAt: { type: Date, required: false },
    lastError: { type: String, required: false },
  },
  { collection: 'anchor_batches', timestamps: true },
);

anchorBatchSchema.index({ orgId: 1, epoch: 1 }, { unique: true });
anchorBatchSchema.index({ orgId: 1, prevAnchorRoot: 1 }, { unique: true });
anchorBatchSchema.index({ orgId: 1, 'leaves.chainId': 1, status: 1 });

export const AnchorBatch = mongoose.model<IAnchorBatch>('AnchorBatch', anchorBatchSchema);
