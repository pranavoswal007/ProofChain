import mongoose, { type Document, Schema } from 'mongoose';
import type { EventType } from './Event';

export const DISPUTE_STATUSES = [
  'Open',
  'Supplier Notified',
  'Supplier Responded',
  'Under Review',
  'Resolved',
  'Escalated',
] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

export const DISCREPANCY_CLASSIFICATIONS = ['shortage', 'overage', 'damaged', 'matched'] as const;
export type DiscrepancyClassification = (typeof DISCREPANCY_CLASSIFICATIONS)[number];

export const RESOLUTION_TYPES = ['credit_note', 'replacement', 'refund', 'rejected'] as const;
export type ResolutionType = (typeof RESOLUTION_TYPES)[number];

export const FAULT_PARTIES = ['supplier', 'carrier', 'internal', 'none', 'unattributed'] as const;
export type FaultParty = (typeof FAULT_PARTIES)[number];

export const ASSIGNABLE_FAULT_PARTIES = ['supplier', 'carrier', 'internal', 'none'] as const;
export type AssignableFaultParty = (typeof ASSIGNABLE_FAULT_PARTIES)[number];

export interface IDisputeDiscrepancy {
  sku: string;
  name: string;
  orderedQty: number;
  receivedQty: number;
  damagedQty: number;
  goodQty: number;
  discrepancyQty: number;
  classification: Exclude<DiscrepancyClassification, 'matched'>;
  unitPrice: number;
  financialImpact: number;
  /** GST / tax rate in basis points (e.g., 1800 = 18.00%). Integer math only. */
  taxRateBps: number;
  /** Integer minor units computed via half-up rounding per line */
  taxAmount: number;
  /** Integer minor units (financialImpact + taxAmount) */
  totalInclTax: number;
}

export interface IDisputeResolution {
  type: ResolutionType;
  faultParty?: FaultParty;
  /** Integer minor units (defaults to incl-tax for credit_note/refund) */
  amount: number;
  amountExTax?: number;
  taxAmount?: number;
  taxRateBps?: number;
  supplierAgreed: boolean;
  managerAttested?: boolean;
  managerAttestationReason?: string;
  replacementQty?: number;
  promisedDate?: Date;
  overrideReason?: string;
  closingNote?: string;
  notes?: string;
  resolvedBy?: mongoose.Types.ObjectId;
  resolvedAt?: Date;
}

export interface IProposedResolution {
  type: ResolutionType;
  amount: number;
  amountExTax?: number;
  taxAmount?: number;
  taxRateBps?: number;
  replacementQty?: number;
  promisedDate?: Date;
  overrideReason?: string;
  notes?: string;
  proposedBy: string;
  proposedRole: string;
  proposedAt: Date;
}

export interface ISupplierResponse {
  action:
    | 'acknowledge'
    | 'accept_liability'
    | 'accept'
    | 'contest'
    | 'propose_replacement'
    | 'propose_credit'
    | 'accept_resolution';
  contestReasonCode?: string;
  responderName?: string;
  attested?: boolean;
  message: string;
  respondedAt: Date;
  respondedByEmail?: string;
}

export interface IDisputeLedgerIntent {
  intentId: string;
  type: EventType;
  shipmentId?: mongoose.Types.ObjectId | null;
  payload: Record<string, unknown>;
  actor: string;
  createdAt: Date;
}

export interface IDispute extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  supplierId: mongoose.Types.ObjectId;
  status: DisputeStatus;
  /** Optimistic concurrency counter incremented atomically on every state transition */
  version: number;
  reason: string;
  discrepancies: IDisputeDiscrepancy[];
  /** Ex-tax total in integer minor units */
  financialImpact: number;
  /** Total GST/tax in integer minor units */
  taxTotal: number;
  /** Incl-tax total in integer minor units */
  financialImpactInclTax: number;
  slaDeadline: Date;
  slaWarningSentAt?: Date;
  windowNoticeSentAt?: Date;
  notifiedAt?: Date;
  acknowledgedAt?: Date;
  acknowledgedBy?: string;
  proposedResolution?: IProposedResolution;
  resolution?: IDisputeResolution;
  supplierResponse?: ISupplierResponse;
  /** Crash-recovery intent record persisted atomically with dispute transition */
  ledgerIntent?: IDisputeLedgerIntent;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const discrepancySchema = new Schema<IDisputeDiscrepancy>(
  {
    sku: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    orderedQty: { type: Number, required: true, min: 0 },
    receivedQty: { type: Number, required: true, min: 0 },
    damagedQty: { type: Number, required: true, min: 0 },
    goodQty: { type: Number, required: true },
    discrepancyQty: { type: Number, required: true },
    classification: {
      type: String,
      enum: ['shortage', 'overage', 'damaged'],
      required: true,
    },
    unitPrice: { type: Number, required: true, min: 0 },
    financialImpact: { type: Number, required: true, min: 0 },
    taxRateBps: { type: Number, default: 0, min: 0, max: 10000 },
    taxAmount: { type: Number, default: 0, min: 0 },
    totalInclTax: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const ledgerIntentSchema = new Schema<IDisputeLedgerIntent>(
  {
    intentId: { type: String, required: true },
    type: { type: String, required: true },
    shipmentId: { type: Schema.Types.ObjectId, required: false },
    payload: { type: Schema.Types.Mixed, required: true },
    actor: { type: String, required: true },
    createdAt: { type: Date, required: true },
  },
  { _id: false },
);

const disputeSchema = new Schema<IDispute>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: false, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    status: { type: String, enum: DISPUTE_STATUSES, default: 'Open', index: true },
    version: { type: Number, required: true, default: 0, min: 0 },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    discrepancies: { type: [discrepancySchema], required: true, default: [] },
    financialImpact: { type: Number, required: true, min: 0 },
    taxTotal: { type: Number, default: 0, min: 0 },
    financialImpactInclTax: { type: Number, default: 0, min: 0 },
    slaDeadline: { type: Date, required: true, index: true },
    slaWarningSentAt: { type: Date },
    windowNoticeSentAt: { type: Date },
    notifiedAt: { type: Date },
    acknowledgedAt: { type: Date },
    acknowledgedBy: { type: String, trim: true },
    proposedResolution: {
      type: {
        type: String,
        enum: RESOLUTION_TYPES,
      },
      amount: { type: Number, min: 0 },
      amountExTax: { type: Number, min: 0 },
      taxAmount: { type: Number, min: 0 },
      taxRateBps: { type: Number, min: 0, max: 10000 },
      replacementQty: { type: Number, min: 1 },
      promisedDate: { type: Date },
      overrideReason: { type: String, trim: true, maxlength: 500 },
      notes: { type: String, trim: true, maxlength: 1000 },
      proposedBy: { type: String, trim: true },
      proposedRole: { type: String, trim: true },
      proposedAt: { type: Date },
    },
    resolution: {
      type: {
        type: String,
        enum: RESOLUTION_TYPES,
      },
      faultParty: {
        type: String,
        enum: FAULT_PARTIES,
      },
      amount: { type: Number, min: 0 },
      amountExTax: { type: Number, min: 0 },
      taxAmount: { type: Number, min: 0 },
      taxRateBps: { type: Number, min: 0, max: 10000 },
      supplierAgreed: { type: Boolean, default: false },
      managerAttested: { type: Boolean, default: false },
      managerAttestationReason: { type: String, trim: true, maxlength: 500 },
      replacementQty: { type: Number, min: 1 },
      promisedDate: { type: Date },
      overrideReason: { type: String, trim: true, maxlength: 500 },
      closingNote: { type: String, trim: true, maxlength: 1000 },
      notes: { type: String, trim: true, maxlength: 1000 },
      resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      resolvedAt: { type: Date },
    },
    supplierResponse: {
      action: {
        type: String,
        enum: [
          'acknowledge',
          'accept_liability',
          'accept',
          'contest',
          'propose_replacement',
          'propose_credit',
          'accept_resolution',
        ],
      },
      contestReasonCode: { type: String, trim: true, maxlength: 64 },
      responderName: { type: String, trim: true, maxlength: 120 },
      attested: { type: Boolean },
      message: { type: String, trim: true, maxlength: 2000 },
      respondedAt: { type: Date },
      respondedByEmail: { type: String, trim: true, lowercase: true },
    },
    ledgerIntent: {
      type: ledgerIntentSchema,
      required: false,
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

disputeSchema.index({ orgId: 1, status: 1, slaDeadline: 1 });
disputeSchema.index({ orgId: 1, supplierId: 1, status: 1, createdAt: -1 });
disputeSchema.index({ orgId: 1, createdAt: -1 });
disputeSchema.index({ orgId: 1, 'discrepancies.sku': 1, supplierId: 1, createdAt: -1 });
disputeSchema.index({ 'ledgerIntent.intentId': 1 }, { sparse: true });

export const Dispute = mongoose.model<IDispute>('Dispute', disputeSchema);
