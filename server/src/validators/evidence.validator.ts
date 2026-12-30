import { z } from 'zod';
import { objectIdSchema } from '../middleware/validate';
import { EVIDENCE_TYPES } from '../models';

export const uploadEvidenceBodySchema = z.object({
  shipmentId: objectIdSchema,
  type: z.enum(EVIDENCE_TYPES),
  sku: z.string().trim().min(1).max(64).toUpperCase().optional(),
  takenAt: z.coerce.date().optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  externalUrl: z.string().url().optional(),
});

const signatureCountSnapshotSchema = z.object({
  poId: objectIdSchema,
  deliveryNo: z.string().trim().max(64).optional(),
  lineItems: z.array(
    z.object({
      sku: z.string().trim().min(1).max(64).toUpperCase(),
      receivedQty: z.number().int().min(0),
      damagedQty: z.number().int().min(0),
    }),
  ),
});

export const uploadSignatureBodySchema = z.object({
  shipmentId: objectIdSchema,
  role: z.enum(['receiver', 'driver']),
  signerName: z.string().trim().min(1).max(120).optional(),
  imageBase64: z.string().min(20),
  countSnapshot: signatureCountSnapshotSchema.optional(),
});

export const refuseDriverSignatureBodySchema = z
  .object({
    shipmentId: objectIdSchema,
    status: z.enum(['refused', 'absent']).default('refused'),
    refusalReason: z
      .string()
      .trim()
      .min(3, 'Refusal or absence reason must be at least 3 characters')
      .max(500)
      .optional(),
    reason: z
      .string()
      .trim()
      .min(3, 'Refusal or absence reason must be at least 3 characters')
      .max(500)
      .optional(),
    driverName: z.string().trim().max(120).optional(),
    countSnapshot: signatureCountSnapshotSchema.optional(),
  })
  .refine((data) => Boolean(data.refusalReason || data.reason), {
    message: 'Refusal or absence reason must be at least 3 characters',
    path: ['refusalReason'],
  })
  .transform((data) => ({
    ...data,
    refusalReason: (data.refusalReason ?? data.reason)!,
  }));

export const voidEvidenceBodySchema = z.object({
  reason: z.string().trim().min(3, 'Void reason must be at least 3 characters').max(300),
});

export const eraseEvidenceBodySchema = z.object({
  reason: z.string().trim().min(5, 'Erasure reason must be at least 5 characters').max(300),
});
