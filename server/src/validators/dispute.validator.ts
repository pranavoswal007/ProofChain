import { z } from 'zod';
import { objectIdSchema, paginationQuerySchema } from '../middleware/validate';
import { ASSIGNABLE_FAULT_PARTIES, DISPUTE_STATUSES, RESOLUTION_TYPES } from '../models';

export const listDisputesQuerySchema = paginationQuerySchema.extend({
  status: z.enum(DISPUTE_STATUSES).optional(),
  supplierId: objectIdSchema.optional(),
  poId: objectIdSchema.optional(),
  shipmentId: objectIdSchema.optional(),
  overdueOnly: z.coerce.boolean().optional(),
});

const lineTaxRateSchema = z.object({
  sku: z.string().trim().min(1).max(64).toUpperCase(),
  taxRateBps: z.number().int().min(0).max(10000),
});

export const transitionDisputeSchema = z.object({
  to: z.enum(DISPUTE_STATUSES),
  expectedVersion: z.number().int().min(0).optional(),
  reasonCode: z.string().trim().min(2).max(80).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const updateDisputeStatusSchema = z.object({
  status: z.enum(DISPUTE_STATUSES),
  expectedVersion: z.number().int().min(0).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export const proposeResolutionSchema = z.object({
  type: z.enum(RESOLUTION_TYPES),
  amount: z.number().int().min(0).optional(),
  taxRateBps: z.number().int().min(0).max(10000).optional(),
  lineTaxRates: z.array(lineTaxRateSchema).optional(),
  replacementQty: z.number().int().min(1).optional(),
  promisedDate: z.coerce.date().optional(),
  overrideReason: z.string().trim().min(5).max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
  expectedVersion: z.number().int().min(0).optional(),
});

export const resolveDisputeSchema = z.object({
  type: z.enum(RESOLUTION_TYPES),
  faultParty: z.enum(ASSIGNABLE_FAULT_PARTIES),
  /** Integer minor currency units; defaults to incl-tax disputed total when omitted */
  amount: z.number().int().min(0).optional(),
  taxRateBps: z.number().int().min(0).max(10000).optional(),
  lineTaxRates: z.array(lineTaxRateSchema).optional(),
  supplierAgreed: z.boolean().optional(),
  managerAttested: z.boolean().optional().default(false),
  managerAttestationReason: z.string().trim().min(5).max(500).optional(),
  replacementQty: z.number().int().min(1).optional(),
  promisedDate: z.coerce.date().optional(),
  overrideReason: z.string().trim().min(5).max(500).optional(),
  closingNote: z.string().trim().max(1000).optional(),
  notes: z.string().trim().max(1000).optional(),
  expectedVersion: z.number().int().min(0).optional(),
});

export const reopenDisputeSchema = z.object({
  reason: z.string().trim().min(5, 'Reopen reason must be at least 5 characters').max(500),
  expectedVersion: z.number().int().min(0).optional(),
});

export const addDisputeCommentSchema = z.object({
  body: z.string().trim().min(1, 'Comment cannot be empty').max(2000),
  visibility: z.enum(['internal', 'shared']).default('internal'),
});

export const supplierRespondSchema = z.object({
  action: z.enum(['accept', 'contest', 'propose_replacement', 'propose_credit']),
  message: z.string().trim().min(3).max(2000),
});
