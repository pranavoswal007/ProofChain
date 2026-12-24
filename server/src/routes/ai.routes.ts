import { type NextFunction, type Request, type Response, Router } from 'express';
import { env } from '../config/env';
import * as aiController from '../controllers/ai.controller';
import { authenticate, requireRole } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rateLimit';
import { uploadEvidenceFile } from '../middleware/upload';
import { notFound } from '../utils/AppError';

const router = Router();

function requireAiAssistEnabled(_req: Request, _res: Response, next: NextFunction) {
  if (!env.ENABLE_AI_ASSIST) {
    return next(notFound('AI Assist endpoint'));
  }
  return next();
}

const aiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  keyPrefix: 'ai-assist',
});

router.use(requireAiAssistEnabled);
router.use(aiRateLimiter);
router.use(authenticate);

router.post(
  '/extract-invoice',
  requireRole('Admin', 'Manager', 'Warehouse'),
  uploadEvidenceFile.single('file'),
  aiController.extractInvoice,
);

router.post(
  '/describe-damage',
  requireRole('Admin', 'Manager', 'Warehouse'),
  uploadEvidenceFile.single('file'),
  aiController.describeDamage,
);

export default router;
