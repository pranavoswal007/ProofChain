import type http from 'http';
import jwt from 'jsonwebtoken';
import { Server as SocketIOServer } from 'socket.io';
import { env } from '../config/env';
import type { JwtUserPayload } from '../middleware/auth';
import type { UserRole } from '../models';

let ioInstance: SocketIOServer | null = null;

const PRIVILEGED_ROLES: ReadonlySet<UserRole> = new Set(['Admin', 'Manager']);

export function getSocketAllowedOrigins(): Set<string> {
  const allowed = new Set<string>([env.CLIENT_URL]);
  if (process.env.VERCEL_URL) {
    allowed.add(`https://${process.env.VERCEL_URL}`);
  }
  if (process.env.VERCEL_BRANCH_URL) {
    allowed.add(`https://${process.env.VERCEL_BRANCH_URL}`);
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    allowed.add(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
  }
  return allowed;
}

export function initSocketIO(httpServer: http.Server): SocketIOServer {
  const allowedOrigins = getSocketAllowedOrigins();
  ioInstance = new SocketIOServer(httpServer, {
    transports: ['websocket', 'polling'],
    cors: {
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by Socket.io CORS policy'), false);
      },
      credentials: true,
    },
  });

  // Authenticate every socket connection via signed JWT and bind role-scoped rooms.
  ioInstance.use((socket, next) => {
    const authHeader = socket.handshake.headers?.authorization;
    const rawToken =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : '';

    if (!rawToken) {
      return next(new Error('Unauthorized: authentication token required'));
    }

    try {
      const decoded = jwt.verify(rawToken, env.JWT_SECRET) as JwtUserPayload;
      if (decoded.tokenType !== 'access' || !decoded.orgId || !decoded.role) {
        return next(new Error('Unauthorized: invalid access token'));
      }
      socket.data.user = {
        userId: decoded.sub,
        orgId: decoded.orgId,
        role: decoded.role,
        supplierId: decoded.supplierId,
      };
      return next();
    } catch {
      return next(new Error('Unauthorized: invalid or expired token'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const user = socket.data.user as
      { userId: string; orgId: string; role: UserRole; supplierId?: string } | undefined;
    if (!user) {
      socket.disconnect(true);
      return;
    }

    socket.join(`org:${user.orgId}`);
    socket.join(`user:${user.userId}`);
    socket.join(`org:${user.orgId}:role:${user.role}`);
    if (PRIVILEGED_ROLES.has(user.role)) {
      socket.join(`org:${user.orgId}:privileged`);
    }
    if (user.role === 'Supplier' && user.supplierId) {
      socket.join(`org:${user.orgId}:supplier:${user.supplierId}`);
    }
  });

  return ioInstance;
}

/**
 * Emits an event strictly to Admin & Manager sockets in the organization.
 * Dispute notifications MUST NEVER be broadcast to Warehouse sockets.
 */
export function emitDisputeEvent(orgId: string, eventName: string, payload: unknown): void {
  if (!ioInstance) return;
  ioInstance.to(`org:${orgId}:privileged`).emit(eventName, payload);
}

/**
 * Broadcasts shipment reconciliation updates with strict role/blind redaction:
 * - Admin/Manager receive full payload (including disputeId and status).
 * - Warehouse receives a redacted update with NO disputeId, NO financial impact,
 *   and neutral status when blind receiving is active.
 */
export function emitShipmentReconciled(params: {
  orgId: string;
  shipmentId: string;
  poId: string;
  status: string;
  disputeId: string | null;
  blindReceiving: boolean;
}): void {
  if (!ioInstance) return;

  ioInstance.to(`org:${params.orgId}:privileged`).emit('shipment:reconciled', {
    shipmentId: params.shipmentId,
    poId: params.poId,
    status: params.status,
    disputeId: params.disputeId,
  });

  ioInstance.to(`org:${params.orgId}:role:Warehouse`).emit('shipment:reconciled', {
    shipmentId: params.shipmentId,
    poId: params.poId,
    status: params.blindReceiving ? 'Pending Verification' : params.status,
    recorded: true,
  });
}

export function emitRoleScopedNotification(params: {
  orgId: string;
  targetRoles: UserRole[];
  targetUserId?: string;
  notificationId: string;
  type: string;
  poId?: string;
  disputeId?: string;
  shipmentId?: string;
}): void {
  if (!ioInstance) return;
  const payload = {
    notificationId: params.notificationId,
    type: params.type,
    ...(params.poId ? { poId: params.poId } : {}),
    ...(params.disputeId ? { disputeId: params.disputeId } : {}),
    ...(params.shipmentId ? { shipmentId: params.shipmentId } : {}),
  };

  if (params.targetUserId) {
    ioInstance.to(`user:${params.targetUserId}`).emit('notification:new', payload);
    return;
  }

  for (const role of params.targetRoles) {
    // Warehouse & Supplier NEVER receive dispute or money payloads over sockets
    if (
      (role === 'Warehouse' || role === 'Supplier') &&
      (params.type.startsWith('DISPUTE_') ||
        params.type === 'SLA_WARNING' ||
        params.type === 'SUPPLIER_RESPONDED' ||
        params.type === 'INTEGRITY_FAILURE_DETECTED' ||
        params.type === 'INTEGRITY_FAILURE_ACKNOWLEDGED' ||
        params.type === 'OUTBOX_EMAIL_FAILED')
    ) {
      continue;
    }
    ioInstance.to(`org:${params.orgId}:role:${role}`).emit('notification:new', payload);
  }
}

export function emitSecurityIntegrityAlert(params: {
  orgId: string;
  poId: string;
  brokenAtIndex: number | null;
  reason: string;
}): void {
  if (!ioInstance) return;
  ioInstance.to(`org:${params.orgId}:privileged`).emit('security:integrity_failed', {
    poId: params.poId,
    brokenAtIndex: params.brokenAtIndex,
    reason: params.reason,
  });
}
