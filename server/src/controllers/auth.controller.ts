import type { Request, Response } from 'express';
import { env } from '../config/env';
import * as authService from '../services/auth.service';
import { forbidden, unauthorized } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';

const REFRESH_COOKIE = 'proofchain_refresh';
const CSRF_COOKIE = 'proofchain_csrf';
const REFRESH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function setAuthCookies(res: Response, refreshToken: string, csrfToken: string) {
  const secure = env.NODE_ENV === 'production';
  res.cookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/api/v1/auth',
    maxAge: REFRESH_MAX_AGE_MS,
  });
  res.cookie(CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: REFRESH_MAX_AGE_MS,
  });
}

function clearAuthCookies(res: Response) {
  res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
  res.clearCookie(CSRF_COOKIE, { path: '/' });
}

function assertCsrfDoubleSubmit(req: Request) {
  const cookieCsrf = (req.cookies as Record<string, string> | undefined)?.[CSRF_COOKIE];
  const headerCsrf = req.headers['x-csrf-token'];
  if (!cookieCsrf || typeof headerCsrf !== 'string' || headerCsrf !== cookieCsrf) {
    throw forbidden('Invalid or missing CSRF token');
  }
}

export const register = asyncHandler(async (req: Request, res: Response) => {
  const result = await authService.registerUser(req.body);
  setAuthCookies(res, result.refreshToken, result.csrfToken);
  res.status(201).json({
    success: true,
    data: {
      token: result.token,
      user: result.user,
      organization: result.organization,
    },
  });
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const result = await authService.loginUser(req.body);
  setAuthCookies(res, result.refreshToken, result.csrfToken);
  res.json({
    success: true,
    data: {
      token: result.token,
      user: result.user,
      organization: result.organization,
    },
  });
});

export const refresh = asyncHandler(async (req: Request, res: Response) => {
  assertCsrfDoubleSubmit(req);
  const rawRefresh = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
  if (!rawRefresh) {
    throw unauthorized('Refresh cookie missing');
  }
  const result = await authService.refreshSession(rawRefresh);
  setAuthCookies(res, result.refreshToken, result.csrfToken);
  res.json({
    success: true,
    data: {
      token: result.token,
      user: result.user,
      organization: result.organization,
    },
  });
});

export const logout = asyncHandler(async (req: Request, res: Response) => {
  const rawRefresh = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
  if (rawRefresh) {
    assertCsrfDoubleSubmit(req);
    await authService.logoutSession(rawRefresh);
  }
  clearAuthCookies(res);
  res.json({ success: true, data: { loggedOut: true } });
});

export const me = asyncHandler(async (req: Request, res: Response) => {
  if (req.user?.magicLinkDisputeId) {
    return res.json({ success: true, data: { user: req.user } });
  }
  const user = await authService.getUserWithOrgSettings(req.user!.userId, req.user!.orgId);
  return res.json({ success: true, data: { user } });
});

export const inviteUser = asyncHandler(async (req: Request, res: Response) => {
  const user = await authService.inviteUser(req.user!.orgId, req.body);
  res.status(201).json({ success: true, data: { user } });
});

export const createInviteToken = asyncHandler(async (req: Request, res: Response) => {
  const result = await authService.createInviteToken(req.user!.orgId, req.user!.userId, req.body);
  res.status(201).json({ success: true, data: result });
});
