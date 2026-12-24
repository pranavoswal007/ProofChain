import { z } from 'zod';
import { objectIdSchema, paginationQuerySchema } from '../middleware/validate';
import { SHIPMENT_STATUSES } from '../models';

export const shipmentLineItemInputSchema = z
  .object({
    sku: z.string().trim().min(1).max(64).toUpperCase(),
    receivedQty: z.number().int().min(0),
    damagedQty: z.number().int().min(0).default(0),
    damageReason: z.string().trim().max(120).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((item) => item.damagedQty <= item.receivedQty, {
    message: 'damagedQty cannot exceed receivedQty',
    path: ['damagedQty'],
  });

export const checkDeliveryNoQuerySchema = z.object({
  poId: objectIdSchema,
  deliveryNo: z.string().trim().min(1).max(64).toUpperCase(),
  excludeShipmentId: objectIdSchema.optional(),
});

export const createDraftShipmentSchema = z.object({
  poId: objectIdSchema,
  deliveryNo: z.string().trim().min(2).max(64).toUpperCase().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const submitShipmentSchema = z.object({
  deliveryNo: z.string().trim().min(2).max(64).toUpperCase(),
  receivedAt: z.coerce.date().optional(),
  lineItems: z.array(shipmentLineItemInputSchema).min(1),
  isFinalDelivery: z.boolean().optional(),
  /** @deprecated Use isFinalDelivery instead */
  isPartial: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  lowPhotoReason: z.string().trim().min(5).max(300).optional(),
  carrier: z.string().trim().max(120).optional(),
  trackingNumber: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const createShipmentSchema = submitShipmentSchema.extend({
  poId: objectIdSchema,
});

export const listShipmentsQuerySchema = paginationQuerySchema.extend({
  poId: objectIdSchema.optional(),
  status: z.enum(SHIPMENT_STATUSES).optional(),
  includeDrafts: z.coerce.boolean().optional(),
  fromDate: z.coerce.date().optional(),
  toDate: z.coerce.date().optional(),
});
