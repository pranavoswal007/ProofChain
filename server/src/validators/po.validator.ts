import { z } from 'zod';
import { objectIdSchema, paginationQuerySchema } from '../middleware/validate';
import { PO_STATUSES } from '../models';

export const poLineItemInputSchema = z.object({
  sku: z.string().trim().min(1).max(64).toUpperCase(),
  name: z.string().trim().min(1).max(200),
  orderedQty: z.number().int().positive(),
  /** Integer minor currency units (e.g. paise for INR) */
  unitPrice: z.number().int().min(0),
});

export const createPOSchema = z.object({
  poNumber: z.string().trim().min(2).max(64).toUpperCase(),
  supplierId: objectIdSchema,
  lineItems: z.array(poLineItemInputSchema).min(1),
  expectedDeliveryDate: z.coerce.date(),
  status: z.enum(['Draft', 'Open']).optional().default('Open'),
  blindReceiving: z.boolean().optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const updatePOStatusSchema = z.object({
  status: z.enum(PO_STATUSES),
  notes: z.string().trim().max(1000).optional(),
});

export const closeReceivingSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
});

export const listPOsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(PO_STATUSES).optional(),
  supplierId: objectIdSchema.optional(),
  fromDate: z.coerce.date().optional(),
  toDate: z.coerce.date().optional(),
});
