import type { Request, Response } from 'express';
import * as aiService from '../services/ai.service';
import { asyncHandler } from '../utils/asyncHandler';

export const extractInvoice = asyncHandler(async (req: Request, res: Response) => {
  const result = aiService.extractInvoiceFields({
    file: req.file,
    filename: typeof req.body?.filename === 'string' ? req.body.filename : undefined,
  });
  res.json({ success: true, data: result });
});

export const describeDamage = asyncHandler(async (req: Request, res: Response) => {
  const result = aiService.describeDamagePhoto({
    file: req.file,
    sku: typeof req.body?.sku === 'string' ? req.body.sku : undefined,
  });
  res.json({ success: true, data: result });
});
