import mongoose, { type Document, Schema } from 'mongoose';

export const PO_STATUSES = [
  'Draft',
  'Open',
  'Partially Received',
  'Received',
  'Closed',
  'Cancelled',
] as const;
export type PurchaseOrderStatus = (typeof PO_STATUSES)[number];

export interface IPOLineItem {
  sku: string;
  name: string;
  orderedQty: number;
  /** Integer minor currency units (e.g., paise for INR, cents for USD) */
  unitPrice: number;
}

export interface ILedgerHead {
  seq: number | null;
  hash: string | null;
}

export interface IPaymentHold {
  active: boolean;
  heldAmount: number;
  reason: string;
  disputeIds: mongoose.Types.ObjectId[];
  updatedAt?: Date;
}

export interface IPurchaseOrder extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  poNumber: string;
  supplierId: mongoose.Types.ObjectId;
  lineItems: IPOLineItem[];
  expectedDeliveryDate: Date;
  status: PurchaseOrderStatus;
  /** Integer minor currency units */
  totalValue: number;
  /** Optional PO-level override for blind receiving (inherits org.settings.blindReceiving if unset) */
  blindReceiving?: boolean;
  isDemo?: boolean;
  notes?: string;
  paymentHold: IPaymentHold;
  ledgerHead: ILedgerHead;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const poLineItemSchema = new Schema<IPOLineItem>(
  {
    sku: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    orderedQty: { type: Number, required: true, min: 1 },
    unitPrice: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'unitPrice must be stored in integer minor units',
      },
    },
  },
  { _id: false },
);

const purchaseOrderSchema = new Schema<IPurchaseOrder>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poNumber: { type: String, required: true, trim: true, uppercase: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    lineItems: {
      type: [poLineItemSchema],
      required: true,
      validate: {
        validator: (items: IPOLineItem[]) => Array.isArray(items) && items.length > 0,
        message: 'PurchaseOrder must contain at least one line item',
      },
    },
    expectedDeliveryDate: { type: Date, required: true },
    status: { type: String, enum: PO_STATUSES, default: 'Open', index: true },
    totalValue: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'totalValue must be stored in integer minor units',
      },
    },
    blindReceiving: { type: Boolean, required: false },
    isDemo: { type: Boolean, default: false },
    notes: { type: String, trim: true, maxlength: 1000 },
    paymentHold: {
      active: { type: Boolean, default: false },
      heldAmount: { type: Number, default: 0, min: 0 },
      reason: { type: String, default: '', trim: true, maxlength: 500 },
      disputeIds: { type: [Schema.Types.ObjectId], ref: 'Dispute', default: [] },
      updatedAt: { type: Date },
    },
    ledgerHead: {
      seq: { type: Number, default: null },
      hash: { type: String, default: null },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

purchaseOrderSchema.index({ orgId: 1, poNumber: 1 }, { unique: true });
purchaseOrderSchema.index({ orgId: 1, status: 1, expectedDeliveryDate: 1 });
purchaseOrderSchema.index({ orgId: 1, supplierId: 1, status: 1 });

export const PurchaseOrder = mongoose.model<IPurchaseOrder>('PurchaseOrder', purchaseOrderSchema);
