import { Router } from 'express';
import { z } from 'zod';
import * as evidenceController from '../controllers/evidence.controller';
import { authenticate, extractMagicToken, requireRole } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import { uploadEvidenceFile } from '../middleware/upload';
import { objectIdSchema, validate } from '../middleware/validate';
import {
  eraseEvidenceBodySchema,
  refuseDriverSignatureBodySchema,
  uploadEvidenceBodySchema,
  uploadSignatureBodySchema,
  voidEvidenceBodySchema,
} from '../validators/evidence.validator';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });
const shipmentIdParamSchema = z.object({ shipmentId: objectIdSchema });

const magicTokenEvidenceRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: 'evidence-magic',
  when: (req) => Boolean(extractMagicToken(req)),
});

router.use(magicTokenEvidenceRateLimit);
router.use(authenticate);

router.post(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse', 'Supplier'),
  uploadEvidenceFile.single('file'),
  validate({ body: uploadEvidenceBodySchema }),
  evidenceController.upload,
);

router.post(
  '/signatures',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ body: uploadSignatureBodySchema }),
  evidenceController.uploadSignature,
);

router.post(
  '/signatures/refuse',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ body: refuseDriverSignatureBodySchema }),
  evidenceController.refuseDriverSignature,
);

router.post(
  '/:id/void',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema, body: voidEvidenceBodySchema }),
  evidenceController.voidDraftEvidence,
);

router.post(
  '/:id/erase',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: eraseEvidenceBodySchema }),
  evidenceController.eraseEvidence,
);

router.get(
  '/:id/file',
  requireRole('Admin', 'Manager', 'Warehouse', 'Supplier'),
  validate({ params: idParamSchema }),
  evidenceController.getFile,
);

router.get(
  '/shipment/:shipmentId',
  requireRole('Admin', 'Manager', 'Warehouse', 'Supplier'),
  validate({ params: shipmentIdParamSchema }),
  evidenceController.listByShipment,
);

export default router;
