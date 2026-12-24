import { Router, type Request, type Response } from 'express';
import { requireInternalSecret } from '../middleware/auth';
import { runSchedulerTick } from '../services/scheduler.service';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.post(
  '/tick',
  requireInternalSecret,
  asyncHandler(async (_req: Request, res: Response) => {
    const summary = await runSchedulerTick({ owner: `http-tick-${process.pid}` });
    res.json({ success: true, data: summary });
  }),
);

export default router;
