import mongoose, { type Document, Schema } from 'mongoose';

export interface IScorecardWeights {
  accuracy: number;
  disputeRate: number;
  responseTime: number;
  resolutionTime: number;
  evidenceCooperation: number;
}

export const DEFAULT_SCORECARD_WEIGHTS: Readonly<IScorecardWeights> = {
  accuracy: 40,
  disputeRate: 20,
  responseTime: 20,
  resolutionTime: 10,
  evidenceCooperation: 10,
};

export interface IOrganization extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  anchorHead?: {
    epoch: number;
    root: string;
  };
  settings: {
    defaultSlaDays: number;
    currency: string;
    blindReceiving: boolean;
    warehouseCanSeePrices: boolean;
    requireDriverSignatureOrReason: boolean;
    minDeliveryPhotos: number;
    timezone: string;
    magicLinkTtlDays: number;
    autoCloseReceiving: boolean;
    requireSupplierStepUp: boolean;
    supplierCanSeeOwnScore: boolean;
    scorecardShrinkageK: number;
    scorecardMinClosedPos: number;
    scorecardWorstDisputeRate: number;
    scorecardBestResponseHours: number;
    scorecardWorstResponseHours: number;
    scorecardBestResolutionHours: number;
    scorecardWorstResolutionHours: number;
    scorecardWeights: IScorecardWeights;
  };
  createdAt: Date;
  updatedAt: Date;
}

const scorecardWeightsSchema = new Schema<IScorecardWeights>(
  {
    accuracy: { type: Number, default: 40, min: 0, max: 100 },
    disputeRate: { type: Number, default: 20, min: 0, max: 100 },
    responseTime: { type: Number, default: 20, min: 0, max: 100 },
    resolutionTime: { type: Number, default: 10, min: 0, max: 100 },
    evidenceCooperation: { type: Number, default: 10, min: 0, max: 100 },
  },
  { _id: false },
);

const organizationSchema = new Schema<IOrganization>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    anchorHead: {
      epoch: { type: Number, min: 0 },
      root: { type: String, match: /^[a-f0-9]{64}$/i },
    },
    settings: {
      defaultSlaDays: { type: Number, default: 5, min: 1, max: 60 },
      currency: { type: String, default: 'INR', uppercase: true, minlength: 3, maxlength: 3 },
      blindReceiving: { type: Boolean, default: false },
      warehouseCanSeePrices: { type: Boolean, default: false },
      requireDriverSignatureOrReason: { type: Boolean, default: true },
      minDeliveryPhotos: { type: Number, default: 1, min: 0, max: 20 },
      timezone: { type: String, default: 'Asia/Kolkata', trim: true },
      magicLinkTtlDays: { type: Number, default: 7, min: 1, max: 30 },
      autoCloseReceiving: { type: Boolean, default: false },
      requireSupplierStepUp: { type: Boolean, default: false },
      supplierCanSeeOwnScore: { type: Boolean, default: false },
      scorecardShrinkageK: { type: Number, default: 10, min: 0, max: 100 },
      scorecardMinClosedPos: { type: Number, default: 5, min: 1, max: 100 },
      scorecardWorstDisputeRate: { type: Number, default: 0.25, min: 0.01, max: 1 },
      scorecardBestResponseHours: { type: Number, default: 4, min: 0, max: 240 },
      scorecardWorstResponseHours: { type: Number, default: 72, min: 1, max: 720 },
      scorecardBestResolutionHours: { type: Number, default: 24, min: 0, max: 720 },
      scorecardWorstResolutionHours: { type: Number, default: 168, min: 1, max: 2160 },
      scorecardWeights: {
        type: scorecardWeightsSchema,
        default: () => ({ ...DEFAULT_SCORECARD_WEIGHTS }),
      },
    },
  },
  { timestamps: true },
);

export const Organization = mongoose.model<IOrganization>('Organization', organizationSchema);
