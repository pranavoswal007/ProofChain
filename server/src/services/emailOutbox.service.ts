import crypto from 'crypto';
import mongoose from 'mongoose';
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env';
import { Dispute, EmailOutbox, type EmailTemplate, type IEmailOutbox } from '../models';
import { notFound } from '../utils/AppError';
import { createStructuredNotification } from './notification.service';

export interface OutboxPlainPayload {
  subject: string;
  poNumber?: string;
  portalUrl?: string;
  stepUpCode?: string;
  summaryText?: string;
}

export interface EncryptedOutboxPayload {
  keyId: string;
  iv: string;
  tag: string;
  ct: string;
}

/**
 * Encrypts outbox message contents using AES-256-GCM with a fresh random 12-byte IV
 * and AAD bound strictly to the EmailOutbox row `_id` so rows cannot be swapped.
 */
export function encryptOutboxPayload(
  rowId: string,
  plain: OutboxPlainPayload,
  key: Buffer = env.MAIL_OUTBOX_KEY_BUFFER,
  keyId: string = env.MAIL_OUTBOX_KEY_ID,
): EncryptedOutboxPayload {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(rowId, 'utf8'));
  const ctBuf = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    keyId,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ctBuf.toString('base64'),
  };
}

export function decryptOutboxPayload(
  rowId: string,
  encrypted: EncryptedOutboxPayload,
  key: Buffer = env.MAIL_OUTBOX_KEY_BUFFER,
): OutboxPlainPayload {
  if (!encrypted.ct) {
    throw new Error('Outbox ciphertext has already been wiped after delivery');
  }
  const iv = Buffer.from(encrypted.iv, 'base64');
  const tag = Buffer.from(encrypted.tag, 'base64');
  const ct = Buffer.from(encrypted.ct, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(rowId, 'utf8'));
  decipher.setAuthTag(tag);
  const plainBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(plainBuf.toString('utf8')) as OutboxPlainPayload;
}

/**
 * Strips any echoed tokens, fragment URLs, or sensitive message content from SMTP errors
 * before persisting `lastError`.
 */
export function sanitiseSmtpError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'SMTP delivery failed');
  return raw
    .replace(/#token=[^\s&"']+/gi, '#token=[REDACTED]')
    .replace(/https?:\/\/[^\s"'#]+/gi, '[URL_REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, '[TOKEN_REDACTED]')
    .replace(/\b\d{6}\b/g, '[CODE_REDACTED]')
    .slice(0, 300);
}

let customTransportOverride: Transporter | null = null;

export function setMailTransportForTesting(transport: Transporter | null) {
  customTransportOverride = transport;
}

function getMailTransport(): Transporter {
  if (customTransportOverride) return customTransportOverride;
  if (env.SMTP_HOST) {
    return nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } } : {}),
    });
  }
  // Safe zero-network stream/JSON transport in local dev & tests when SMTP_HOST is unset
  return nodemailer.createTransport({ jsonTransport: true });
}

function renderEmailBody(template: EmailTemplate, payload: OutboxPlainPayload) {
  const po = payload.poNumber ? ` (${payload.poNumber})` : '';
  switch (template) {
    case 'supplier_request':
      return {
        subject: payload.subject || `ProofChain Dispute Notice${po}`,
        text: [
          `A delivery verification dispute requires your response${po}.`,
          payload.summaryText ?? '',
          payload.portalUrl ? `Open secure supplier portal: ${payload.portalUrl}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      };
    case 'step_up_code':
      return {
        subject: payload.subject || 'ProofChain Supplier Verification Code',
        text: `Your 6-digit ProofChain verification code is: ${payload.stepUpCode ?? '------'}\nIt expires in 10 minutes.`,
      };
    case 'sla_warning':
      return {
        subject: payload.subject || `ProofChain SLA Warning${po}`,
        text: payload.summaryText || `SLA deadline approaches within 24 hours${po}.`,
      };
    case 'dispute_escalated':
      return {
        subject: payload.subject || `ProofChain Dispute Escalated${po}`,
        text: payload.summaryText || `A dispute has been escalated${po}.`,
      };
    case 'dispute_resolved':
      return {
        subject: payload.subject || `ProofChain Dispute Resolved${po}`,
        text: payload.summaryText || `A dispute has been marked Resolved${po}.`,
      };
  }
}

export async function enqueueEncryptedOutboxEmail(params: {
  orgId: mongoose.Types.ObjectId | string;
  disputeId?: mongoose.Types.ObjectId | string;
  poId?: mongoose.Types.ObjectId | string;
  to: string;
  template: EmailTemplate;
  payload: OutboxPlainPayload;
  sendImmediately?: boolean;
}): Promise<IEmailOutbox> {
  const rowId = new mongoose.Types.ObjectId();
  const encrypted = encryptOutboxPayload(rowId.toString(), params.payload);

  const row = await EmailOutbox.create({
    _id: rowId,
    orgId: params.orgId,
    ...(params.disputeId ? { disputeId: params.disputeId } : {}),
    ...(params.poId ? { poId: params.poId } : {}),
    to: params.to.trim().toLowerCase(),
    template: params.template,
    payload: encrypted,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: new Date(),
  });

  if (params.sendImmediately) {
    await attemptDeliverOutboxRow(row._id.toString()).catch(() => undefined);
  }

  return (await EmailOutbox.findById(row._id)) ?? row;
}

export async function attemptDeliverOutboxRow(rowId: string): Promise<{ sent: boolean }> {
  const now = new Date();
  const claimed = await EmailOutbox.findOneAndUpdate(
    {
      _id: rowId,
      status: { $in: ['pending', 'failed'] },
      nextAttemptAt: { $lte: now },
      attempts: { $lt: 5 },
    },
    {
      $set: { status: 'sending' },
      $inc: { attempts: 1 },
    },
    { new: true },
  );

  if (!claimed) {
    return { sent: false };
  }

  try {
    const decrypted = decryptOutboxPayload(claimed._id.toString(), claimed.payload);
    const rendered = renderEmailBody(claimed.template, decrypted);
    const transport = getMailTransport();
    await transport.sendMail({
      from: env.MAIL_FROM,
      to: claimed.to,
      subject: rendered.subject,
      text: rendered.text,
    });

    // Immediately wipe ciphertext upon send & set sentAt for 24h TTL expiry
    await EmailOutbox.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'sent',
          sentAt: new Date(),
          'payload.ct': '',
          lastError: '',
        },
      },
    );
    return { sent: true };
  } catch (err) {
    const safeError = sanitiseSmtpError(err);
    const backoffSeconds = Math.min(3600, Math.pow(2, claimed.attempts) * 30);
    const nextAttemptAt = new Date(Date.now() + backoffSeconds * 1000);
    const finalFailure = claimed.attempts >= 5;

    await EmailOutbox.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'failed',
          nextAttemptAt,
          lastError: safeError,
        },
      },
    );

    if (finalFailure || claimed.disputeId) {
      await createStructuredNotification({
        orgId: claimed.orgId,
        type: 'OUTBOX_EMAIL_FAILED',
        targetRoles: ['Admin', 'Manager'],
        ...(claimed.poId ? { poId: claimed.poId } : {}),
        ...(claimed.disputeId ? { disputeId: claimed.disputeId } : {}),
      });
    }

    return { sent: false };
  }
}

export async function processDueOutboxEmails(now: Date = new Date(), limit = 25): Promise<number> {
  const dueRows = await EmailOutbox.find({
    status: { $in: ['pending', 'failed'] },
    nextAttemptAt: { $lte: now },
    attempts: { $lt: 5 },
    'payload.ct': { $ne: '' },
  })
    .sort({ nextAttemptAt: 1 })
    .limit(limit)
    .select('_id')
    .lean();

  let sentCount = 0;
  for (const row of dueRows) {
    const res = await attemptDeliverOutboxRow(row._id.toString());
    if (res.sent) sentCount += 1;
  }
  return sentCount;
}

export async function listDisputeOutboxRows(orgId: string, disputeId: string) {
  const dispute = await Dispute.findOne({ _id: disputeId, orgId }).select('_id').lean();
  if (!dispute) throw notFound('Dispute');
  const rows = await EmailOutbox.find({ orgId, disputeId })
    .select('template status attempts nextAttemptAt sentAt lastError createdAt')
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  return rows.map((r) => ({
    _id: r._id.toString(),
    template: r.template,
    status: r.status,
    attempts: r.attempts,
    nextAttemptAt: r.nextAttemptAt.toISOString(),
    sentAt: r.sentAt ? r.sentAt.toISOString() : null,
    lastError: r.lastError || null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getOutboxRowSafe(orgId: string, outboxId: string) {
  const row = await EmailOutbox.findOne({ _id: outboxId, orgId }).lean();
  if (!row) throw notFound('EmailOutbox');
  return row;
}
