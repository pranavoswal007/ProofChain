import mongoose, { type Document, Schema } from 'mongoose';

export const EVIDENCE_TYPES = ['photo', 'invoice', 'signature', 'document'] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

export const EVIDENCE_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type EvidenceSeverity = (typeof EVIDENCE_SEVERITIES)[number];

export const SUSPICIOUS_FLAG_CODES = [
  'TAKEN_BEFORE_PO',
  'TAKEN_IN_FUTURE',
  'OUTSIDE_DELIVERY_WINDOW',
  'MISSING_EXIF',
  'DUPLICATE_HASH_OTHER_SHIPMENT',
] as const;
export type SuspiciousFlagCode = (typeof SUSPICIOUS_FLAG_CODES)[number];

export interface ISuspiciousFlag {
  code: SuspiciousFlagCode;
  message: string;
  severity: EvidenceSeverity;
}

export interface IEvidenceExif {
  takenAt?: Date;
  tzKnown?: boolean;
  gps?: {
    lat: number;
    lng: number;
  };
  device?: string;
}

export const SIGNATURE_STATUSES = ['signed', 'refused', 'absent'] as const;
export type SignatureStatus = (typeof SIGNATURE_STATUSES)[number];

export interface IEvidence extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  type: EvidenceType;
  sku?: string;
  signatureRole?: 'receiver' | 'driver';
  signatureStatus?: SignatureStatus;
  signerName?: string;
  signatureRefused?: boolean;
  refusalReason?: string;
  shareWithSupplier: boolean;
  uploadedByRole?: string;
  countAttestationHash?: string;
  countAttestation?: {
    poId: string;
    deliveryNo?: string;
    totalReceived: number;
    totalDamaged: number;
    lineItems: Array<{ sku: string; receivedQty: number; damagedQty: number }>;
  };
  url: string;
  storageKey?: string;
  previewUrl?: string;
  previewStorageKey?: string;
  previewCloudinaryPublicId?: string;
  sha256: string;
  exif?: IEvidenceExif;
  suspiciousFlags: ISuspiciousFlag[];
  severity: EvidenceSeverity;
  dedupeNotice?: string;
  uploadedBy?: mongoose.Types.ObjectId;
  uploadedByActor: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  cloudinaryPublicId?: string;
  voidedAt?: Date;
  voidedBy?: string;
  voidReason?: string;
  erasedAt?: Date;
  erasedBy?: string;
  erasedReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const suspiciousFlagSchema = new Schema<ISuspiciousFlag>(
  {
    code: { type: String, enum: SUSPICIOUS_FLAG_CODES, required: true },
    message: { type: String, required: true },
    severity: { type: String, enum: EVIDENCE_SEVERITIES, required: true },
  },
  { _id: false },
);

const evidenceSchema = new Schema<IEvidence>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: true, index: true },
    type: { type: String, enum: EVIDENCE_TYPES, required: true },
    sku: { type: String, trim: true, uppercase: true, required: false },
    signatureRole: { type: String, enum: ['receiver', 'driver'], required: false },
    signatureStatus: { type: String, enum: SIGNATURE_STATUSES, required: false },
    signerName: { type: String, trim: true, maxlength: 120, required: false },
    signatureRefused: { type: Boolean, default: false },
    refusalReason: { type: String, trim: true, maxlength: 500, required: false },
    shareWithSupplier: { type: Boolean, default: true },
    uploadedByRole: { type: String, trim: true, required: false },
    countAttestationHash: { type: String, match: /^[a-f0-9]{64}$/i, required: false },
    countAttestation: { type: Schema.Types.Mixed, required: false },
    url: { type: String, required: true, trim: true },
    storageKey: { type: String, trim: true, required: false },
    previewUrl: { type: String, trim: true, required: false },
    previewStorageKey: { type: String, trim: true, required: false },
    previewCloudinaryPublicId: { type: String, trim: true, required: false },
    sha256: { type: String, required: true, match: /^[a-f0-9]{64}$/i },
    exif: {
      takenAt: { type: Date },
      tzKnown: { type: Boolean },
      gps: {
        lat: { type: Number, min: -90, max: 90 },
        lng: { type: Number, min: -180, max: 180 },
      },
      device: { type: String, trim: true },
    },
    suspiciousFlags: { type: [suspiciousFlagSchema], default: [] },
    severity: { type: String, enum: EVIDENCE_SEVERITIES, default: 'info' },
    dedupeNotice: { type: String, trim: true, required: false },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    uploadedByActor: { type: String, required: true, trim: true },
    filename: { type: String, required: true, trim: true },
    mimeType: { type: String, required: true, trim: true },
    sizeBytes: { type: Number, required: true, min: 0 },
    cloudinaryPublicId: { type: String, trim: true },
    voidedAt: { type: Date, required: false, index: true },
    voidedBy: { type: String, trim: true, required: false },
    voidReason: { type: String, trim: true, maxlength: 300, required: false },
    erasedAt: { type: Date, required: false, index: true },
    erasedBy: { type: String, trim: true, required: false },
    erasedReason: { type: String, trim: true, maxlength: 300, required: false },
  },
  { timestamps: true },
);

evidenceSchema.index({ orgId: 1, shipmentId: 1, createdAt: -1 });
evidenceSchema.index({ orgId: 1, sha256: 1, shipmentId: 1 });
evidenceSchema.index({ orgId: 1, uploadedByRole: 1, createdAt: -1 });

export const Evidence = mongoose.model<IEvidence>('Evidence', evidenceSchema);
