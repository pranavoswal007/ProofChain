import { z } from 'zod';
import { paginationQuerySchema } from '../middleware/validate';

export const createSupplierSchema = z.object({
  name: z.string().trim().min(2).max(150),
  email: z.string().trim().email().toLowerCase(),
  contact: z.object({
    person: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(4).max(40),
    address: z.string().trim().max(300).optional(),
  }),
});

export const updateSupplierSchema = createSupplierSchema.partial();

export const listSuppliersQuerySchema = paginationQuerySchema.extend({
  minScore: z.coerce.number().min(0).max(5).optional(),
});
