import type { Request, Response } from 'express';
import * as supplierService from '../services/supplier.service';
import { asyncHandler } from '../utils/asyncHandler';

export const create = asyncHandler(async (req: Request, res: Response) => {
  const supplier = await supplierService.createSupplier(req.user!.orgId, req.body);
  res.status(201).json({ success: true, data: supplier });
});

export const list = asyncHandler(async (req: Request, res: Response) => {
  const result = await supplierService.listSuppliers(req.user!.orgId, req.query);
  res.json({ success: true, data: result });
});

export const getById = asyncHandler(async (req: Request, res: Response) => {
  const supplier = await supplierService.getSupplierById(req.user!.orgId, String(req.params.id));
  res.json({ success: true, data: supplier });
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const supplier = await supplierService.updateSupplier(
    req.user!.orgId,
    String(req.params.id),
    req.body,
  );
  res.json({ success: true, data: supplier });
});
