import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import * as eventController from '../controllers/event.controller';
import * as poController from '../controllers/po.controller';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import { EVIDENCE_PACK_VARIANTS } from '../models';
import * as evidencePackService from '../services/evidencePack.service';
import * as securityService from '../services/security.service';
import * as timelineService from '../services/timeline.service';
import { asyncHandler } from '../utils/asyncHandler';
import {
  closeReceivingSchema,
  createPOSchema,
  listPOsQuerySchema,
  updatePOStatusSchema,
} from '../validators/po.validator';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });
const packParamSchema = z.object({
  id: objectIdSchema,
  packId: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{32}$/i),
});
const acknowledgeIntegritySchema = z.object({
  reason: z.string().trim().min(5, 'Acknowledgement reason must be at least 5 characters').max(500),
});
const createEvidencePackSchema = z
  .object({
    variant: z.enum(EVIDENCE_PACK_VARIANTS).optional().default('internal'),
  })
  .optional();
const timelineQuerySchema = z.object({
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

router.use(authenticate);

router.get(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ query: listPOsQuerySchema }),
  poController.list,
);
router.post(
  '/',
  requireRole('Admin', 'Manager'),
  validate({ body: createPOSchema }),
  poController.create,
);
router.get(
  '/:id',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema }),
  poController.getById,
);
router.patch(
  '/:id/status',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: updatePOStatusSchema }),
  poController.updateStatus,
);
router.post(
  '/:id/close-receiving',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: closeReceivingSchema }),
  poController.closeReceiving,
);
router.get(
  '/:id/timeline',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema, query: timelineQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await timelineService.getPurchaseOrderTimeline(
      req.user!.orgId,
      String(req.params.id),
      { userId: req.user!.userId, role: req.user!.role },
      {
        cursor: req.query.cursor ? Number(req.query.cursor) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
        sortOrder: req.query.sortOrder === 'desc' ? 'desc' : 'asc',
      },
    );
    res.json({ success: true, data: result });
  }),
);
router.get(
  '/:id/events',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema }),
  eventController.listByPO,
);
router.get(
  '/:id/verify',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  eventController.verifyPOChain,
);

// Admin acknowledgement of tamper failure in separate append-only security_events collection
router.post(
  '/:id/integrity/acknowledge',
  requireRole('Admin'),
  validate({ params: idParamSchema, body: acknowledgeIntegritySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const status = await securityService.acknowledgePoIntegrityFailure({
      orgId: req.user!.orgId,
      poId: String(req.params.id),
      actorId: req.user!.userId,
      actorRole: req.user!.role,
      reason: String(req.body.reason),
    });
    res.status(201).json({ success: true, data: status });
  }),
);

// Evidence Pack job creation (128-bit random packId, Internal or Shareable variant, Integrity-gated)
router.post(
  '/:id/evidence-pack',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: createEvidencePackSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await evidencePackService.createEvidencePackJob({
      orgId: req.user!.orgId,
      poId: String(req.params.id),
      userId: req.user!.userId,
      variant: req.body?.variant === 'shareable' ? 'shareable' : 'internal',
    });
    res.status(202).json({ success: true, data: result });
  }),
);

router.get(
  '/:id/evidence-packs',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const packs = await evidencePackService.listPoEvidencePacks(
      req.user!.orgId,
      String(req.params.id),
    );
    res.json({ success: true, data: packs });
  }),
);

router.get(
  '/:id/evidence-packs/:packId',
  requireRole('Admin', 'Manager'),
  validate({ params: packParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const pack = await evidencePackService.getEvidencePackStatus(
      req.user!.orgId,
      String(req.params.id),
      String(req.params.packId),
    );
    res.json({ success: true, data: pack });
  }),
);

router.get(
  '/:id/evidence-packs/:packId/download',
  requireRole('Admin', 'Manager'),
  validate({ params: packParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { pack, buffer } = await evidencePackService.getEvidencePackPdfBuffer(
      req.user!.orgId,
      String(req.params.id),
      String(req.params.packId),
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="proofchain-pack-${pack.variant}-${pack.packId}.pdf"`,
    );
    res.send(buffer);
  }),
);

router.get(
  '/:id/evidence-packs/:packId/manifest',
  requireRole('Admin', 'Manager'),
  validate({ params: packParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const pack = await evidencePackService.getEvidencePackStatus(
      req.user!.orgId,
      String(req.params.id),
      String(req.params.packId),
    );
    res.json({
      success: true,
      data: {
        packId: pack.packId,
        variant: pack.variant,
        integrityValid: pack.integrityValid,
        packSha256: pack.packSha256,
        attestedValidAtSeq: pack.attestedValidAtSeq,
        attestedHeadHash: pack.attestedHeadHash,
        generatedAt: pack.generatedAt,
        files: pack.manifest,
      },
    });
  }),
);

export default router;
