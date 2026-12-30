import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import * as analyticsService from '../services/analytics.service';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

const overviewQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  supplierId: objectIdSchema.optional(),
});

const dateRangeQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const anomaliesQuerySchema = z.object({
  supplierId: objectIdSchema.optional(),
  includeDismissed: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const supplierIdParamSchema = z.object({ id: objectIdSchema });
const anomalyKeyParamSchema = z.object({
  id: z.string().trim().min(3).max(200),
});
const dismissBodySchema = z.object({
  reason: z.string().trim().min(5, 'Dismissal reason must be at least 5 characters').max(500),
});

router.use(authenticate);

router.get(
  '/overview',
  requireRole('Admin', 'Manager'),
  validate({ query: overviewQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await analyticsService.getAnalyticsOverview({
      orgId: req.user!.orgId,
      role: req.user!.role,
      from: req.query.from ? new Date(String(req.query.from)) : undefined,
      to: req.query.to ? new Date(String(req.query.to)) : undefined,
      supplierId: req.query.supplierId ? String(req.query.supplierId) : undefined,
    });
    res.json({ success: true, data });
  }),
);

router.get(
  '/suppliers',
  requireRole('Admin', 'Manager'),
  validate({ query: dateRangeQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await analyticsService.getSuppliersRanking({
      orgId: req.user!.orgId,
      role: req.user!.role,
      from: req.query.from ? new Date(String(req.query.from)) : undefined,
      to: req.query.to ? new Date(String(req.query.to)) : undefined,
    });
    res.json({ success: true, data });
  }),
);

router.get(
  '/suppliers/:id/scorecard',
  requireRole('Admin', 'Manager'),
  validate({ params: supplierIdParamSchema, query: dateRangeQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await analyticsService.getSupplierScorecardById({
      orgId: req.user!.orgId,
      role: req.user!.role,
      supplierId: String(req.params.id),
      from: req.query.from ? new Date(String(req.query.from)) : undefined,
      to: req.query.to ? new Date(String(req.query.to)) : undefined,
    });
    res.json({ success: true, data });
  }),
);

router.get(
  '/anomalies',
  requireRole('Admin', 'Manager'),
  validate({ query: anomaliesQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const includeDismissed = String(req.query.includeDismissed ?? '') === 'true';
    const data = await analyticsService.getAnalyticsAnomalies({
      orgId: req.user!.orgId,
      role: req.user!.role,
      supplierId: req.query.supplierId ? String(req.query.supplierId) : undefined,
      includeDismissed,
    });
    res.json({ success: true, data });
  }),
);

router.post(
  '/anomalies/:id/dismiss',
  requireRole('Admin', 'Manager'),
  validate({ params: anomalyKeyParamSchema, body: dismissBodySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const data = await analyticsService.dismissAnalyticsAnomaly({
      orgId: req.user!.orgId,
      role: req.user!.role,
      userId: req.user!.userId,
      anomalyKey: decodeURIComponent(String(req.params.id)),
      reason: String(req.body.reason),
    });
    res.json({ success: true, data });
  }),
);

export default router;
