import { Router, type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { env } from '../config/env';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import { Event, PurchaseOrder, TamperBackup } from '../models';
import { appendEvent } from '../services/ledger.service';
import { asyncHandler } from '../utils/asyncHandler';
import { badRequest, forbidden, notFound } from '../utils/AppError';

const router = Router();
const tamperBodySchema = z.object({
  poId: objectIdSchema,
});

function ensureDemoModeEnabled(_req: Request, _res: Response, next: NextFunction) {
  const flag = process.env.DEMO_MODE ?? (env.DEMO_MODE ? 'true' : 'false');
  if (env.NODE_ENV === 'production' || flag.toLowerCase() !== 'true') {
    return next(notFound('Route'));
  }
  return next();
}

router.use(ensureDemoModeEnabled);
router.use(authenticate);

/**
 * Reversible demo tamper simulation (Admin only, DEMO_MODE=true, PO.isDemo=true only).
 * Records DEMO_TAMPER_APPLIED in the ledger BEFORE modifying seq 0 payload via raw collection.
 */
router.post(
  '/tamper',
  requireRole('Admin'),
  validate({ body: tamperBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const poId = String(req.body.poId);
    const po = await PurchaseOrder.findOne({ _id: poId, orgId: req.user!.orgId }).lean();
    if (!po) throw notFound('PurchaseOrder');
    if (!po.isDemo) {
      throw forbidden('Demo tamper simulation is restricted strictly to POs flagged isDemo=true');
    }

    const existingActiveBackup = await TamperBackup.findOne({
      orgId: req.user!.orgId,
      poId: po._id,
      restoredAt: { $exists: false },
    }).lean();
    if (existingActiveBackup) {
      return res.json({
        success: true,
        data: { tampered: true, poId, alreadyTampered: true },
      });
    }

    await appendEvent({
      orgId: req.user!.orgId,
      chainId: po._id,
      type: 'DEMO_TAMPER_APPLIED',
      actor: req.user!.userId,
      payload: {
        poId,
        poNumber: po.poNumber,
        reasonCode: 'DEMO_TAMPER_SIMULATION',
      },
    });

    const targetEvent = await Event.collection.findOne({
      chainId: new mongoose.Types.ObjectId(poId),
      seq: 0,
    });
    if (!targetEvent) throw badRequest('No genesis event found to simulate tamper');

    await TamperBackup.create({
      orgId: req.user!.orgId,
      poId: po._id,
      eventId: targetEvent._id,
      originalDoc: targetEvent,
      tamperedBy: req.user!.userId,
    });

    await Event.collection.updateOne(
      { _id: targetEvent._id },
      {
        $set: {
          'payload.tamperedSimulated': true,
          'payload.originalOrderTotalOverride': 99999999,
        },
      },
    );

    return res.json({
      success: true,
      data: { tampered: true, poId, seqAffected: targetEvent.seq },
    });
  }),
);

router.post(
  '/tamper/restore',
  requireRole('Admin'),
  validate({ body: tamperBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const poId = String(req.body.poId);
    const backup = await TamperBackup.findOne({
      orgId: req.user!.orgId,
      poId,
      restoredAt: { $exists: false },
    }).sort({ createdAt: -1 });

    if (!backup) {
      throw notFound('TamperBackup');
    }

    await Event.collection.replaceOne({ _id: backup.eventId }, backup.originalDoc);
    backup.restoredAt = new Date();
    await backup.save();

    await appendEvent({
      orgId: req.user!.orgId,
      chainId: poId,
      type: 'DEMO_TAMPER_RESTORED',
      actor: req.user!.userId,
      payload: {
        poId,
        restoredEventId: backup.eventId.toString(),
        reasonCode: 'DEMO_TAMPER_RESTORED',
      },
    });

    res.json({
      success: true,
      data: { restored: true, poId },
    });
  }),
);

export default router;
