import mongoose, { type Document, Schema } from 'mongoose';

export const SHIPMENT_STATUSES = [
  'Draft',
  'Pending Verification',
  'Partial',
  'Matched',
  'Discrepancy',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export interface IShipmentLineItem {
  sku: string;
  receivedQty: number;
  damagedQty: number;
  damageReason?: string;
  notes?: string;
}

export interface IShipment extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  poId: mongoose.Types.ObjectId;
  deliveryNo: string;
  receivedBy: mongoose.Types.ObjectId;
  receivedAt: Date;
  lineItems: IShipmentLineItem[];
  status: ShipmentStatus;
  isFinalDelivery: boolean;
  /** @deprecated Use isFinalDelivery instead */
  isPartial?: boolean;
  idempotencyKey?: string;
  idempotencyRequestHash?: string;
  carrier?: string;
  trackingNumber?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const shipmentLineItemSchema = new Schema<IShipmentLineItem>(
  {
    sku: { type: String, required: true, trim: true, uppercase: true },
    receivedQty: { type: Number, required: true, min: 0 },
    damagedQty: { type: Number, required: true, default: 0, min: 0 },
    damageReason: { type: String, trim: true, maxlength: 120 },
    notes: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const shipmentSchema = new Schema<IShipment>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    poId: { type: Schema.Types.ObjectId, ref: 'PurchaseOrder', required: true, index: true },
    deliveryNo: { type: String, required: true, trim: true, uppercase: true },
    receivedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    receivedAt: { type: Date, required: true, default: () => new Date() },
    lineItems: {
      type: [shipmentLineItemSchema],
      required: true,
      default: [],
      validate: {
        validator: function (this: IShipment, items: IShipmentLineItem[]) {
          if (this.status === 'Draft') return Array.isArray(items);
          return Array.isArray(items) && items.length > 0;
        },
        message: 'Finalized shipment must contain at least one line item',
      },
    },
    status: {
      type: String,
      enum: SHIPMENT_STATUSES,
      default: 'Pending Verification',
      index: true,
    },
    isFinalDelivery: { type: Boolean, default: false },
    isPartial: { type: Boolean, required: false },
    idempotencyKey: { type: String, trim: true, required: false },
    idempotencyRequestHash: { type: String, trim: true, required: false },
    carrier: { type: String, trim: true, maxlength: 120 },
    trackingNumber: { type: String, trim: true, maxlength: 120 },
    notes: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true },
);

shipmentSchema.index({ orgId: 1, deliveryNo: 1 }, { unique: true });
shipmentSchema.index(
  { orgId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);
shipmentSchema.index({ orgId: 1, poId: 1, receivedAt: -1 });
shipmentSchema.index({ status: 1, updatedAt: 1 });

export const Shipment = mongoose.model<IShipment>('Shipment', shipmentSchema);
