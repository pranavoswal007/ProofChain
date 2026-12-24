import { z } from 'zod';

/**
 * Registration either creates a brand-new Organization (where the creator is always Admin)
 * OR consumes an Admin-issued inviteToken to join an existing Organization.
 * `.strict()` rejects any client-supplied `role` or `orgId` fields.
 */
export const registerSchema = z
  .object({
    orgName: z.string().trim().min(2).max(120).optional(),
    inviteToken: z.string().min(16).optional(),
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().toLowerCase(),
    password: z.string().min(8).max(128),
  })
  .strict()
  .refine((data) => Boolean(data.orgName) !== Boolean(data.inviteToken), {
    message:
      'Provide either orgName (to create a new organization) or inviteToken (to join an existing one)',
  });

export const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1),
});

export const inviteUserSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
  role: z.enum(['Admin', 'Manager', 'Warehouse', 'Supplier']),
  supplierId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
});

export const createInviteTokenSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  role: z.enum(['Admin', 'Manager', 'Warehouse', 'Supplier']),
  supplierId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
});

export const verifyMagicLinkSchema = z.object({
  token: z.string().min(10),
});
