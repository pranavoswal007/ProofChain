import type { Express } from 'express';

export interface RegisteredRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
}

const VALID_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function cleanMountPath(regexp: RegExp): string {
  const src = regexp.source;
  if (src === '^\\/?$' || src === '^\\/?(?=\\/|$)') return '';

  let cleaned = src
    .replace(/^\^\\?\//, '/')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\/\?\$$/, '')
    .replace(/\$$/, '')
    .replace(/\\\//g, '/')
    .replace(/\(\?:\(\[\^\\\/]\+\?\)\)/g, ':param');

  if (!cleaned.startsWith('/')) cleaned = `/${cleaned}`;
  if (cleaned.length > 1 && cleaned.endsWith('/')) cleaned = cleaned.slice(0, -1);
  return cleaned;
}

function joinPaths(prefix: string, suffix: string): string {
  const a = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
  const b = suffix === '/' ? '' : suffix.startsWith('/') ? suffix : `/${suffix}`;
  return `${a}${b}` || '/';
}

function walkStack(stack: unknown[], prefix: string, out: RegisteredRoute[]): void {
  for (const rawLayer of stack) {
    const layer = rawLayer as {
      route?: { path: string | string[]; methods: Record<string, boolean> };
      name?: string;
      regexp?: RegExp;
      handle?: { stack?: unknown[] };
    };

    if (layer.route) {
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      const methods = Object.keys(layer.route.methods)
        .filter((m) => layer.route!.methods[m])
        .map((m) => m.toUpperCase())
        .filter((m): m is RegisteredRoute['method'] => VALID_METHODS.has(m));

      for (const p of paths) {
        const fullPath = joinPaths(prefix, p);
        for (const method of methods) {
          out.push({ method, path: fullPath });
        }
      }
      continue;
    }

    if (layer.name === 'router' && layer.handle?.stack) {
      const mount = layer.regexp ? cleanMountPath(layer.regexp) : '';
      walkStack(layer.handle.stack, joinPaths(prefix, mount), out);
    }
  }
}

/**
 * Introspects the live Express router tree and enumerates every registered endpoint.
 */
export function collectRegisteredRoutes(app: Express): RegisteredRoute[] {
  const router = (app as unknown as { _router?: { stack?: unknown[] } })._router;
  if (!router?.stack) return [];

  const collected: RegisteredRoute[] = [];
  walkStack(router.stack, '', collected);

  const unique = new Map<string, RegisteredRoute>();
  for (const r of collected) {
    unique.set(`${r.method} ${r.path}`, r);
  }
  return Array.from(unique.values()).sort((a, b) =>
    `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`),
  );
}

/**
 * Normalizes parameter names (`:shipmentId` -> `:id`) for generic matching,
 * and converts Express paths under `/api/v1` to OpenAPI path format (`/disputes/{id}`).
 */
export function expressRouteToOpenApiPath(expressPath: string): string {
  const stripped = expressPath.replace(/^\/api\/v1/, '') || '/';
  return stripped.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}
