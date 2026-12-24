import { Router } from 'express';
import { z } from 'zod';
import * as supplierPortalController from '../controllers/supplierPortal.controller';
import { authenticateSupplierSession } from '../middleware/auth';
import {
  magicLinkRateLimiter,
  supplierSessionRateLimiter,
  supplierStepUpRateLimiter,
} from '../middleware/rateLimit';
import { uploadEvidenceFile } from '../middleware/upload';
import { objectIdSchema, validate } from '../middleware/validate';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });

const exchangeSessionSchema = z.object({
  token: z.string().trim().min(16, 'Valid supplier access token is required').max(256),
});

const verifyStepUpSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit verification code'),
});

const supplierPortalActionSchema = z.object({
  action: z.enum([
    'acknowledge',
    'accept_liability',
    'contest',
    'propose_replacement',
    'propose_credit',
    'accept_resolution',
  ]),
  responderName: z.string().trim().min(2, 'Responder name is required').max(120),
  attested: z.literal(true, {
    errorMap: () => ({ message: 'Attestation confirmation is required' }),
  }),
  contestReasonCode: z
    .enum([
      'count_verified_at_dispatch',
      'carrier_transit_damage',
      'packing_list_mismatch',
      'quality_within_tolerance',
      'other',
    ])
    .optional(),
  message: z.string().trim().max(2000).optional(),
  replacementQty: z.number().int().min(1).optional(),
  promisedDate: z.coerce.date().optional(),
  proposedAmount: z.number().int().min(0).optional(),
});

const supplierUploadSchema = z.object({
  type: z.enum(['photo', 'invoice', 'document']).default('document'),
  sku: z.string().trim().min(1).max(64).toUpperCase().optional(),
  externalUrl: z.string().url().optional(),
});

router.post(
  '/session',
  supplierSessionRateLimiter,
  validate({ body: exchangeSessionSchema }),
  supplierPortalController.createSession,
);

router.use(authenticateSupplierSession);
router.use(magicLinkRateLimiter);

router.get('/dispute', supplierPortalController.getDispute);
router.get('/dispute/timeline', supplierPortalController.getTimeline);
router.get('/dispute/verify', supplierPortalController.verifyChain);
router.get(
  '/dispute/evidence/:id/file',
  validate({ params: idParamSchema }),
  supplierPortalController.getEvidenceFile,
);
router.post(
  '/dispute/step-up/request',
  supplierStepUpRateLimiter,
  supplierPortalController.requestStepUp,
);
router.post(
  '/dispute/step-up/verify',
  supplierStepUpRateLimiter,
  validate({ body: verifyStepUpSchema }),
  supplierPortalController.verifyStepUp,
);
router.post(
  '/dispute/actions',
  validate({ body: supplierPortalActionSchema }),
  supplierPortalController.performAction,
);
router.post(
  '/dispute/evidence',
  uploadEvidenceFile.single('file'),
  validate({ body: supplierUploadSchema }),
  supplierPortalController.uploadCounterEvidence,
);
router.post(
  '/dispute/evidence/:id/void',
  validate({ params: idParamSchema }),
  supplierPortalController.voidCounterEvidence,
);

export default router;
