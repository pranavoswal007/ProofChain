import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import { DISPUTE_STATUSES } from '../models';
import * as reportService from '../services/report.service';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

const discrepancyReportQuerySchema = z.object({
  format: z.enum(['csv', 'pdf']).default('csv'),
  fromDate: z.coerce.date().optional(),
  toDate: z.coerce.date().optional(),
  supplierId: objectIdSchema.optional(),
  status: z.enum(DISPUTE_STATUSES).optional(),
});

router.use(authenticate);

router.get(
  '/discrepancies',
  requireRole('Admin', 'Manager'),
  validate({ query: discrepancyReportQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const format = req.query.format === 'pdf' ? 'pdf' : 'csv';
    const filter: reportService.DiscrepancyReportFilter = {
      orgId: req.user!.orgId,
      ...(req.query.fromDate ? { fromDate: new Date(String(req.query.fromDate)) } : {}),
      ...(req.query.toDate ? { toDate: new Date(String(req.query.toDate)) } : {}),
      ...(req.query.supplierId ? { supplierId: String(req.query.supplierId) } : {}),
      ...(req.query.status ? { status: String(req.query.status) } : {}),
    };

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    if (format === 'pdf') {
      const pdfBuf = await reportService.generateDiscrepancyReportPdf(filter);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="proofchain-discrepancy-report.pdf"',
      );
      return res.send(pdfBuf);
    }

    const csvBuf = await reportService.generateDiscrepancyReportCsv(filter);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="proofchain-discrepancy-report.csv"',
    );
    return res.send(csvBuf);
  }),
);

export default router;
