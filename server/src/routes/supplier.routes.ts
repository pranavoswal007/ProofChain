import { Router } from 'express';
import { z } from 'zod';
import * as supplierController from '../controllers/supplier.controller';
import { authenticate, requireRole } from '../middleware/auth';
import { objectIdSchema, validate } from '../middleware/validate';
import {
  createSupplierSchema,
  listSuppliersQuerySchema,
  updateSupplierSchema,
} from '../validators/supplier.validator';

const router = Router();
const idParamSchema = z.object({ id: objectIdSchema });

router.use(authenticate);

router.get(
  '/',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ query: listSuppliersQuerySchema }),
  supplierController.list,
);
router.post(
  '/',
  requireRole('Admin', 'Manager'),
  validate({ body: createSupplierSchema }),
  supplierController.create,
);
router.get(
  '/:id',
  requireRole('Admin', 'Manager', 'Warehouse'),
  validate({ params: idParamSchema }),
  supplierController.getById,
);
router.patch(
  '/:id',
  requireRole('Admin', 'Manager'),
  validate({ params: idParamSchema, body: updateSupplierSchema }),
  supplierController.update,
);

export default router;
