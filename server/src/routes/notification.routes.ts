import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import * as notificationService from '../services/notification.service';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });
const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

router.use(authenticate);

router.get(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse', 'Supplier'),
  validate({ query: listQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await notificationService.listNotificationsForUser({
      orgId: req.user!.orgId,
      userId: req.user!.userId,
      role: req.user!.role,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/read-all',
  requireRole('Admin', 'Manager', 'Warehouse', 'Supplier'),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await notificationService.markAllNotificationsRead({
      orgId: req.user!.orgId,
      userId: req.user!.userId,
      role: req.user!.role,
    });
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/:id/read',
  requireRole('Admin', 'Manager', 'Warehouse', 'Supplier'),
  validate({ params: idParamSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await notificationService.markNotificationRead({
      orgId: req.user!.orgId,
      userId: req.user!.userId,
      notificationId: String(req.params.id),
    });
    res.json({ success: true, data: result });
  }),
);

export default router;
