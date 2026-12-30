import type { NextFunction, Request, Response } from 'express';
import { type ZodTypeAny, z } from 'zod';
import { badRequest } from '../utils/AppError';

export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

function findForbiddenNoSqlKey(value: unknown, trail = ''): string | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenNoSqlKey(value[i], `${trail}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (key.startsWith('$') || key.includes('.')) {
      return trail ? `${trail}.${key}` : key;
    }
    const hit = findForbiddenNoSqlKey(nested, trail ? `${trail}.${key}` : key);
    if (hit) return hit;
  }
  return null;
}

/**
 * Rejects MongoDB query/operator injection keys (e.g. `$ne`, `$gt`, `$where`, dotted keys)
 * anywhere inside `req.body`, `req.query`, or `req.params`.
 */
export function rejectNoSqlOperators(req: Request, _res: Response, next: NextFunction) {
  const hit =
    findForbiddenNoSqlKey(req.body, 'body') ??
    findForbiddenNoSqlKey(req.query, 'query') ??
    findForbiddenNoSqlKey(req.params, 'params');

  if (hit) {
    return next(badRequest(`Disallowed operator key detected in request (${hit})`));
  }
  next();
}

export function validate(schemas: ValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (schemas.params) {
        req.params = schemas.params.parse(req.params) as typeof req.params;
      }
      if (schemas.query) {
        const parsedQuery = schemas.query.parse(req.query);
        // Express 5 defines req.query as a getter on IncomingMessage prototype or read-only in some contexts;
        // store via Object.defineProperty or mutate keys cleanly.
        Object.defineProperty(req, 'query', {
          value: parsedQuery,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      next();
    } catch (err) {
      if (err instanceof z.ZodError) {
        return next(
          badRequest('Request validation failed', {
            issues: err.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
              code: issue.code,
            })),
          }),
        );
      }
      next(err);
    }
  };
}

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid resource identifier');

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['asc', 'desc']).optional().default('desc'),
  search: z.string().trim().max(120).optional(),
});
