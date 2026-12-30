import type mongoose from 'mongoose';
import {
  Dispute,
  Notification,
  PurchaseOrder,
  type INotification,
  type NotificationType,
  type UserRole,
} from '../models';
import { emitRoleScopedNotification } from '../sockets';
import { notFound } from '../utils/AppError';
import { isBlindReceivingForPO } from './po.service';

const WAREHOUSE_ALLOWED_NOTIFICATION_TYPES: ReadonlySet<NotificationType> = new Set([
  'DELIVERY_WINDOW_PASSED',
  'SHIPMENT_RECORDED',
]);

export async function createStructuredNotification(params: {
  orgId: mongoose.Types.ObjectId | string;
  type: NotificationType;
  targetRoles: UserRole[];
  targetUserId?: mongoose.Types.ObjectId | string;
  poId?: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
  shipmentId?: mongoose.Types.ObjectId | string;
  packId?: string;
  securityEventId?: mongoose.Types.ObjectId | string;
}): Promise<INotification> {
  // Never assign dispute/financial/security alert types to Warehouse or Supplier
  const filteredRoles = params.targetRoles.filter((role) => {
    if (role === 'Warehouse' || role === 'Supplier') {
      return WAREHOUSE_ALLOWED_NOTIFICATION_TYPES.has(params.type);
    }
    return true;
  });

  const doc = await Notification.create({
    orgId: params.orgId,
    type: params.type,
    targetRoles: filteredRoles,
    ...(params.targetUserId ? { targetUserId: params.targetUserId } : {}),
    ...(params.poId ? { poId: params.poId } : {}),
    ...(params.disputeId ? { disputeId: params.disputeId } : {}),
    ...(params.shipmentId ? { shipmentId: params.shipmentId } : {}),
    ...(params.packId ? { packId: params.packId } : {}),
    ...(params.securityEventId ? { securityEventId: params.securityEventId } : {}),
    readByUserIds: [],
  });

  emitRoleScopedNotification({
    orgId: params.orgId.toString(),
    targetRoles: filteredRoles,
    ...(params.targetUserId ? { targetUserId: params.targetUserId.toString() } : {}),
    notificationId: doc._id.toString(),
    type: doc.type,
    ...(params.poId ? { poId: params.poId.toString() } : {}),
    ...(params.disputeId ? { disputeId: params.disputeId.toString() } : {}),
    ...(params.shipmentId ? { shipmentId: params.shipmentId.toString() } : {}),
  });

  return doc;
}

function renderNotificationLabel(
  type: NotificationType,
  role: UserRole,
  poNumber?: string,
): { title: string; link: string | null } {
  const poPrefix = poNumber ? `${poNumber}: ` : '';
  switch (type) {
    case 'DISPUTE_OPENED':
      return { title: `${poPrefix}Discrepancy claim opened`, link: '/disputes' };
    case 'DISPUTE_ESCALATED':
      return { title: `${poPrefix}Dispute escalated for review`, link: '/disputes' };
    case 'DISPUTE_RESOLVED':
      return { title: `${poPrefix}Dispute resolved`, link: '/disputes' };
    case 'SUPPLIER_RESPONDED':
      return { title: `${poPrefix}Supplier submitted a portal response`, link: '/disputes' };
    case 'SLA_WARNING':
      return { title: `${poPrefix}SLA deadline approaching within 24 hours`, link: '/disputes' };
    case 'DELIVERY_WINDOW_PASSED':
      return {
        title:
          role === 'Warehouse'
            ? `${poPrefix}Delivery window elapsed`
            : `${poPrefix}Delivery window passed — review close receiving`,
        link: '/purchase-orders',
      };
    case 'INTEGRITY_FAILURE_DETECTED':
      return {
        title: `${poPrefix}Ledger integrity verification failed`,
        link: '/purchase-orders',
      };
    case 'INTEGRITY_FAILURE_ACKNOWLEDGED':
      return {
        title: `${poPrefix}Admin acknowledged ledger integrity alert`,
        link: '/purchase-orders',
      };
    case 'OUTBOX_EMAIL_FAILED':
      return {
        title: `${poPrefix}Supplier email delivery failed — resend available`,
        link: '/disputes',
      };
    case 'SHIPMENT_RECORDED':
      return {
        title: `${poPrefix}New delivery shipment recorded`,
        link: '/purchase-orders',
      };
  }
}

export async function listNotificationsForUser(params: {
  orgId: string;
  userId: string;
  role: UserRole;
  limit?: number;
}) {
  const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);

  // Strict read-time enforcement: Warehouse and Supplier NEVER see dispute, money, or internal alerts
  if (params.role === 'Supplier') {
    return { items: [], unreadCount: 0 };
  }

  const filter: Record<string, unknown> = {
    orgId: params.orgId,
    $or: [{ targetRoles: params.role }, { targetUserId: params.userId }],
  };
  if (params.role === 'Warehouse') {
    filter.type = { $in: Array.from(WAREHOUSE_ALLOWED_NOTIFICATION_TYPES) };
  }

  const docs = await Notification.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  const poIds = docs.map((d) => d.poId).filter((id): id is NonNullable<typeof id> => Boolean(id));
  const pos =
    poIds.length > 0
      ? await PurchaseOrder.find({ _id: { $in: poIds }, orgId: params.orgId })
          .select('poNumber blindReceiving')
          .lean()
      : [];
  const poMap = new Map(pos.map((p) => [p._id.toString(), p]));

  const rendered: Array<{
    _id: string;
    type: NotificationType;
    title: string;
    link: string | null;
    read: boolean;
    poId: string | null;
    disputeId: string | null;
    createdAt: string;
  }> = [];

  for (const doc of docs) {
    const poDoc = doc.poId ? poMap.get(doc.poId.toString()) : undefined;
    if (params.role === 'Warehouse' && poDoc) {
      const blind = await isBlindReceivingForPO(params.orgId, poDoc.blindReceiving);
      if (blind) continue;
    }

    const meta = renderNotificationLabel(doc.type, params.role, poDoc?.poNumber);
    const specificLink =
      params.role !== 'Warehouse' && doc.disputeId
        ? `/disputes/${doc.disputeId.toString()}`
        : doc.poId
          ? `/purchase-orders/${doc.poId.toString()}`
          : meta.link;

    rendered.push({
      _id: doc._id.toString(),
      type: doc.type,
      title: meta.title,
      link: specificLink,
      read: (doc.readByUserIds ?? []).some((id) => id.toString() === params.userId),
      poId: doc.poId ? doc.poId.toString() : null,
      disputeId: params.role === 'Warehouse' ? null : (doc.disputeId?.toString() ?? null),
      createdAt: doc.createdAt.toISOString(),
    });
  }

  // Ensure dispute notifications are never served to Warehouse even if data changed
  const safeRendered =
    params.role === 'Warehouse'
      ? rendered.filter((r) => WAREHOUSE_ALLOWED_NOTIFICATION_TYPES.has(r.type))
      : rendered;

  const unreadCount = safeRendered.filter((r) => !r.read).length;
  return { items: safeRendered, unreadCount };
}

export async function markNotificationRead(params: {
  orgId: string;
  userId: string;
  notificationId: string;
}) {
  const updated = await Notification.findOneAndUpdate(
    { _id: params.notificationId, orgId: params.orgId },
    { $addToSet: { readByUserIds: params.userId } },
    { new: true },
  ).lean();
  if (!updated) throw notFound('Notification');
  return { _id: updated._id.toString(), read: true };
}

export async function markAllNotificationsRead(params: {
  orgId: string;
  userId: string;
  role: UserRole;
}) {
  await Notification.updateMany(
    {
      orgId: params.orgId,
      $or: [{ targetRoles: params.role }, { targetUserId: params.userId }],
    },
    { $addToSet: { readByUserIds: params.userId } },
  );
  return { updated: true };
}

export async function getDisputePoId(disputeId: string, orgId: string) {
  const d = await Dispute.findOne({ _id: disputeId, orgId }).select('poId').lean();
  return d?.poId ?? null;
}
