import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { DEFAULT_SCORECARD_WEIGHTS, Organization } from '../models';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/AppError';

const router = Router();

const scorecardWeightsInputSchema = z
  .object({
    accuracy: z.number().int().min(0).max(100),
    disputeRate: z.number().int().min(0).max(100),
    responseTime: z.number().int().min(0).max(100),
    resolutionTime: z.number().int().min(0).max(100),
    evidenceCooperation: z.number().int().min(0).max(100),
  })
  .refine(
    (w) =>
      w.accuracy + w.disputeRate + w.responseTime + w.resolutionTime + w.evidenceCooperation ===
      100,
    { message: 'scorecardWeights must sum strictly to 100' },
  );

const updateSettingsSchema = z.object({
  currency: z.string().trim().length(3).toUpperCase().optional(),
  blindReceiving: z.boolean().optional(),
  warehouseCanSeePrices: z.boolean().optional(),
  requireDriverSignatureOrReason: z.boolean().optional(),
  minDeliveryPhotos: z.number().int().min(0).max(20).optional(),
  defaultSlaDays: z.number().int().min(1).max(60).optional(),
  supplierCanSeeOwnScore: z.boolean().optional(),
  scorecardShrinkageK: z.number().int().min(0).max(100).optional(),
  scorecardMinClosedPos: z.number().int().min(1).max(100).optional(),
  scorecardWorstDisputeRate: z.number().min(0.01).max(1).optional(),
  scorecardBestResponseHours: z.number().min(0).max(240).optional(),
  scorecardWorstResponseHours: z.number().min(1).max(720).optional(),
  scorecardBestResolutionHours: z.number().min(0).max(720).optional(),
  scorecardWorstResolutionHours: z.number().min(1).max(2160).optional(),
  scorecardWeights: scorecardWeightsInputSchema.optional(),
});

router.use(authenticate);

router.get(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse'),
  asyncHandler(async (req: Request, res: Response) => {
    const org = await Organization.findById(req.user!.orgId).lean();
    if (!org) throw notFound('Organization');
    res.json({ success: true, data: org });
  }),
);

router.patch(
  '/settings',
  requireRole('Admin'),
  validate({ body: updateSettingsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const org = await Organization.findById(req.user!.orgId);
    if (!org) throw notFound('Organization');

    if (req.body.currency !== undefined) org.settings.currency = req.body.currency;
    if (req.body.blindReceiving !== undefined) {
      org.settings.blindReceiving = req.body.blindReceiving;
    }
    if (req.body.warehouseCanSeePrices !== undefined) {
      org.settings.warehouseCanSeePrices = req.body.warehouseCanSeePrices;
    }
    if (req.body.requireDriverSignatureOrReason !== undefined) {
      org.settings.requireDriverSignatureOrReason = req.body.requireDriverSignatureOrReason;
    }
    if (req.body.minDeliveryPhotos !== undefined) {
      org.settings.minDeliveryPhotos = req.body.minDeliveryPhotos;
    }
    if (req.body.defaultSlaDays !== undefined) {
      org.settings.defaultSlaDays = req.body.defaultSlaDays;
    }
    if (req.body.supplierCanSeeOwnScore !== undefined) {
      org.settings.supplierCanSeeOwnScore = req.body.supplierCanSeeOwnScore;
    }
    if (req.body.scorecardShrinkageK !== undefined) {
      org.settings.scorecardShrinkageK = req.body.scorecardShrinkageK;
    }
    if (req.body.scorecardMinClosedPos !== undefined) {
      org.settings.scorecardMinClosedPos = req.body.scorecardMinClosedPos;
    }
    if (req.body.scorecardWorstDisputeRate !== undefined) {
      org.settings.scorecardWorstDisputeRate = req.body.scorecardWorstDisputeRate;
    }
    if (req.body.scorecardBestResponseHours !== undefined) {
      org.settings.scorecardBestResponseHours = req.body.scorecardBestResponseHours;
    }
    if (req.body.scorecardWorstResponseHours !== undefined) {
      org.settings.scorecardWorstResponseHours = req.body.scorecardWorstResponseHours;
    }
    if (req.body.scorecardBestResolutionHours !== undefined) {
      org.settings.scorecardBestResolutionHours = req.body.scorecardBestResolutionHours;
    }
    if (req.body.scorecardWorstResolutionHours !== undefined) {
      org.settings.scorecardWorstResolutionHours = req.body.scorecardWorstResolutionHours;
    }
    if (req.body.scorecardWeights !== undefined) {
      org.settings.scorecardWeights = {
        ...DEFAULT_SCORECARD_WEIGHTS,
        ...req.body.scorecardWeights,
      };
    }
    await org.save();

    res.json({ success: true, data: org });
  }),
);

export default router;
