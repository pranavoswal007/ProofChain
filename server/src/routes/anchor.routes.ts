import { Router, type Request, type Response } from 'express';
import { authenticate, requireRole } from '../middleware/auth';
import * as anchorService from '../services/anchor.service';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

router.use(authenticate);

router.post(
  '/now',
  requireRole('Admin'),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await anchorService.triggerOrgAnchor({
      orgId: req.user!.orgId,
    });
    res.json({ success: true, data: result });
  }),
);

export default router;
