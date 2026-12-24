import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { Organization } from '../models';
import { asyncHandler } from '../utils/asyncHandler';
import { notFound } from '../utils/AppError';

const router = Router();

const updateSettingsSchema = z.object({
  currency: z.string().trim().length(3).toUpperCase().optional(),
  blindReceiving: z.boolean().optional(),
  warehouseCanSeePrices: z.boolean().optional(),
  requireDriverSignatureOrReason: z.boolean().optional(),
  minDeliveryPhotos: z.number().int().min(0).max(20).optional(),
  defaultSlaDays: z.number().int().min(1).max(60).optional(),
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
    await org.save();

    res.json({ success: true, data: org });
  }),
);

export default router;
