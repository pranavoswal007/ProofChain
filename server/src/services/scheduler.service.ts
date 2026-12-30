import crypto from 'crypto';
import mongoose from 'mongoose';
import { env } from '../config/env';
import {
  Dispute,
  DistributedLock,
  Organization,
  PurchaseOrder,
  ScheduledJob,
  Supplier,
} from '../models';
import { emitDisputeEvent } from '../sockets';
import { enqueueEncryptedOutboxEmail, processDueOutboxEmails } from './emailOutbox.service';
import { retryDuePendingAnchors, triggerOrgAnchor } from './anchor.service';
import { processPendingEvidencePackQueue } from './evidencePack.service';
import { appendEvent, verifyChain, type VerifyChainResult } from './ledger.service';
import { recomputePaymentHold, sweepPendingDisputeIntents } from './dispute.service';
import { createStructuredNotification } from './notification.service';
import { recordIntegrityFailureDetected, recordIntegritySweepTimeout } from './security.service';

const SLA_SCHEDULER_LOCK_NAME = 'sla-scheduler';
const DEFAULT_LEASE_MS = 30_000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export interface LockLease {
  name: string;
  owner: string;
  fence: number;
  expiresAt: Date;
}

/**
 * Acquires an exclusive distributed lease using MongoDB server time (`$$NOW`)
 * and increments a monotonic fence token on each successful claim.
 */
export async function acquireLock(
  name: string,
  owner: string,
  leaseMs: number = DEFAULT_LEASE_MS,
): Promise<LockLease | null> {
  try {
    // 1. Ensure lock row exists (upsert if missing, already expired until claimed)
    await DistributedLock.updateOne(
      { name },
      {
        $setOnInsert: {
          name,
          owner: null,
          fence: 0,
          expiresAt: new Date(0),
        },
      },
      { upsert: true },
    );
  } catch {
    // Another worker inserted concurrently; proceed directly to conditional claim
  }

  // 2. Conditional atomic claim using MongoDB server clock $$NOW
  const doc = await DistributedLock.findOneAndUpdate(
    {
      name,
      $expr: {
        $or: [{ $eq: ['$owner', owner] }, { $lte: ['$expiresAt', '$$NOW'] }],
      },
    },
    [
      {
        $set: {
          owner,
          fence: { $add: ['$fence', 1] },
          expiresAt: { $add: ['$$NOW', leaseMs] },
        },
      },
    ],
    { new: true, updatePipeline: true },
  ).lean();

  if (!doc || doc.owner !== owner) return null;
  return {
    name: doc.name,
    owner: doc.owner,
    fence: doc.fence,
    expiresAt: doc.expiresAt,
  };
}

/**
 * Renews an active lease heartbeat ONLY if owner and fence token still match and lease is live.
 */
export async function renewLock(
  name: string,
  owner: string,
  fence: number,
  leaseMs: number = DEFAULT_LEASE_MS,
): Promise<boolean> {
  const updated = await DistributedLock.findOneAndUpdate(
    {
      name,
      owner,
      fence,
      $expr: { $gt: ['$expiresAt', '$$NOW'] },
    },
    [
      {
        $set: {
          expiresAt: { $add: ['$$NOW', leaseMs] },
        },
      },
    ],
    { new: true, updatePipeline: true },
  ).lean();

  return Boolean(updated);
}

/**
 * Releases a lock if still held by the same owner & fence.
 */
export async function releaseLock(name: string, owner: string, fence: number): Promise<void> {
  await DistributedLock.updateOne(
    { name, owner, fence },
    { $set: { owner: null, expiresAt: new Date(0) } },
  );
}

/**
 * Verifies the lock document still belongs to `{ owner, fence }` and is not expired (`$$NOW`).
 */
export async function assertFenceValid(
  name: string,
  owner: string,
  fence: number,
): Promise<boolean> {
  const active = await DistributedLock.findOne({
    name,
    owner,
    fence,
    $expr: { $gt: ['$expiresAt', '$$NOW'] },
  }).lean();
  return Boolean(active);
}

export function buildSlaJobKeys(disputeId: string, slaDeadline: Date) {
  const deadlineMs = slaDeadline.getTime();
  return {
    warningKey: `sla-warning:${disputeId}:${deadlineMs}`,
    escalateKey: `sla-escalate:${disputeId}:${deadlineMs}`,
  };
}

/**
 * Ensures idempotent warning (T-24h) and escalation (T-0) job records exist for active disputes.
 * If slaDeadline changes, a new key is generated automatically.
 */
export async function syncDisputeSlaJobs(orgId?: string): Promise<void> {
  const filter: Record<string, unknown> = {
    status: { $nin: ['Resolved', 'Escalated'] },
  };
  if (orgId) filter.orgId = orgId;

  const activeDisputes = await Dispute.find(filter)
    .select('_id orgId poId slaDeadline status')
    .lean();

  for (const d of activeDisputes) {
    const { warningKey, escalateKey } = buildSlaJobKeys(d._id.toString(), d.slaDeadline);
    const warningRunAfter = new Date(d.slaDeadline.getTime() - TWENTY_FOUR_HOURS_MS);

    await ScheduledJob.updateOne(
      { jobKey: warningKey },
      {
        $setOnInsert: {
          jobKey: warningKey,
          orgId: d.orgId,
          poId: d.poId,
          disputeId: d._id,
          jobType: 'sla_warning',
          status: 'pending',
          attempts: 0,
          runAfter: warningRunAfter,
        },
      },
      { upsert: true },
    );

    await ScheduledJob.updateOne(
      { jobKey: escalateKey },
      {
        $setOnInsert: {
          jobKey: escalateKey,
          orgId: d.orgId,
          poId: d.poId,
          disputeId: d._id,
          jobType: 'sla_escalate',
          status: 'pending',
          attempts: 0,
          runAfter: d.slaDeadline,
        },
      },
      { upsert: true },
    );
  }
}

export async function syncDeliveryWindowJobs(now: Date = new Date()): Promise<void> {
  const overduePOs = await PurchaseOrder.find({
    status: { $in: ['Open', 'Partially Received'] },
    expectedDeliveryDate: { $lt: now },
  })
    .select('_id orgId poNumber expectedDeliveryDate')
    .lean();

  for (const po of overduePOs) {
    const windowKey = `window-passed:${po._id.toString()}:${po.expectedDeliveryDate.getTime()}`;
    await ScheduledJob.updateOne(
      { jobKey: windowKey },
      {
        $setOnInsert: {
          jobKey: windowKey,
          orgId: po.orgId,
          poId: po._id,
          jobType: 'delivery_window_notice',
          status: 'pending',
          attempts: 0,
          runAfter: po.expectedDeliveryDate,
        },
      },
      { upsert: true },
    );
  }
}

export async function syncIntegritySweepJobs(now: Date = new Date()): Promise<void> {
  const utcDay = now.toISOString().slice(0, 10);
  const orgs = await Organization.find().select('_id').lean();
  for (const org of orgs) {
    const sweepKey = `integrity-sweep:${org._id.toString()}:${utcDay}`;
    await ScheduledJob.updateOne(
      { jobKey: sweepKey },
      {
        $setOnInsert: {
          jobKey: sweepKey,
          orgId: org._id,
          jobType: 'integrity_sweep',
          status: 'pending',
          attempts: 0,
          runAfter: now,
        },
      },
      { upsert: true },
    );

    const anchorKey = `anchor-org:${org._id.toString()}:${utcDay}`;
    await ScheduledJob.updateOne(
      { jobKey: anchorKey },
      {
        $setOnInsert: {
          jobKey: anchorKey,
          orgId: org._id,
          jobType: 'anchor_org',
          status: 'pending',
          attempts: 0,
          runAfter: now,
        },
      },
      { upsert: true },
    );
  }
}

export async function completeClaimedJob(
  jobId: string,
  owner: string,
  fence: number,
  completedAt: Date = new Date(),
): Promise<boolean> {
  const stillHeld = await assertFenceValid(SLA_SCHEDULER_LOCK_NAME, owner, fence);
  if (!stillHeld) {
    return false;
  }

  const completed = await ScheduledJob.findOneAndUpdate(
    { _id: jobId, status: 'running', lastFence: fence },
    { $set: { status: 'done', completedAt }, $unset: { lockedUntil: 1 } },
    { new: true },
  );
  return Boolean(completed);
}

export interface SchedulerTickResult {
  acquiredLock: boolean;
  fence: number | null;
  processedJobs: number;
  warningsTriggered: number;
  escalationsTriggered: number;
  windowNoticesTriggered: number;
  integritySweepsRun: number;
  integrityPosChecked: number;
  integrityFailuresFound: number;
  integrityTimeoutsCount: number;
  digestSummariesEmitted: number;
  reclaimedStaleJobs: number;
}

/**
 * Executes one fenced, idempotent SLA & delivery-window sweep:
 * - Recovers crashed Dispute ledger intents
 * - Claims pending OR crashed-running (`lockedUntil < $$NOW`) jobs oldest-first with catchUpCap
 * - Renews heartbeat lease between jobs & aborts immediately if fence goes stale
 * - Collapses >1 stale catch-up warning into a single digest emit per org
 */
export async function runSchedulerTick(
  options: {
    owner?: string;
    now?: Date;
    catchUpCap?: number;
    leaseMs?: number;
    jobLockMs?: number;
    maxIntegrityPosPerRun?: number;
    perPoTimeoutMs?: number;
    verifyPoFn?: (poId: mongoose.Types.ObjectId) => Promise<VerifyChainResult>;
    /** Optional hook invoked after claiming a job & before committing effects (for deterministic concurrency/pause testing) */
    onJobClaimed?: (ctx: { jobId: string; owner: string; fence: number }) => Promise<void>;
  } = {},
): Promise<SchedulerTickResult> {
  const owner = options.owner ?? `worker-${crypto.randomUUID().slice(0, 8)}`;
  const now = options.now ?? new Date();
  const catchUpCap = options.catchUpCap ?? 25;
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const jobLockMs = options.jobLockMs ?? 15_000;
  const maxIntegrityPosPerRun = options.maxIntegrityPosPerRun ?? 100;
  const perPoTimeoutMs = options.perPoTimeoutMs ?? 5_000;
  const verifyPoFn = options.verifyPoFn ?? ((poId) => verifyChain(poId));

  const lease = await acquireLock(SLA_SCHEDULER_LOCK_NAME, owner, leaseMs);
  if (!lease) {
    return {
      acquiredLock: false,
      fence: null,
      processedJobs: 0,
      warningsTriggered: 0,
      escalationsTriggered: 0,
      windowNoticesTriggered: 0,
      integritySweepsRun: 0,
      integrityPosChecked: 0,
      integrityFailuresFound: 0,
      integrityTimeoutsCount: 0,
      digestSummariesEmitted: 0,
      reclaimedStaleJobs: 0,
    };
  }

  let processedJobs = 0;
  let warningsTriggered = 0;
  let escalationsTriggered = 0;
  let windowNoticesTriggered = 0;
  let integritySweepsRun = 0;
  let integrityPosChecked = 0;
  let integrityFailuresFound = 0;
  let integrityTimeoutsCount = 0;
  let digestSummariesEmitted = 0;
  let reclaimedStaleJobs = 0;
  const orgWarningDigests = new Map<string, string[]>();

  try {
    await sweepPendingDisputeIntents();
    await syncDisputeSlaJobs();
    await syncDeliveryWindowJobs(now);
    await syncIntegritySweepJobs(now);
    await processDueOutboxEmails(now).catch(() => undefined);
    await retryDuePendingAnchors(now).catch(() => undefined);
    await processPendingEvidencePackQueue({ owner, maxJobs: 2 }).catch(() => undefined);

    // Find candidate due jobs oldest-first (cap prevents backlog stampede on cold wake-up)
    const candidates = await ScheduledJob.find({
      runAfter: { $lte: now },
      $or: [{ status: 'pending' }, { status: 'running', lockedUntil: { $lt: now } }],
    })
      .sort({ runAfter: 1, createdAt: 1 })
      .limit(catchUpCap)
      .lean();

    for (const candidate of candidates) {
      // Heartbeat renew & fence validation BEFORE touching any job state
      const stillValid = await renewLock(SLA_SCHEDULER_LOCK_NAME, owner, lease.fence, leaseMs);
      if (!stillValid) break;

      const wasRunningReclaim = candidate.status === 'running';
      const lockedUntil = new Date(now.getTime() + jobLockMs);
      const claimedJob = await ScheduledJob.findOneAndUpdate(
        {
          _id: candidate._id,
          $or: [{ status: 'pending' }, { status: 'running', lockedUntil: { $lt: now } }],
        },
        {
          $set: {
            status: 'running',
            lockedUntil,
            lastFence: lease.fence,
          },
          $inc: { attempts: 1 },
        },
        { new: true },
      );

      if (!claimedJob) continue;
      if (wasRunningReclaim) reclaimedStaleJobs += 1;

      if (options.onJobClaimed) {
        await options.onJobClaimed({
          jobId: claimedJob._id.toString(),
          owner,
          fence: lease.fence,
        });
      }

      // Verify lock fence remained intact prior to committing side effects
      if (!(await assertFenceValid(SLA_SCHEDULER_LOCK_NAME, owner, lease.fence))) {
        throw new Error(`STALE_FENCE: worker ${owner} lost lock fence ${lease.fence}`);
      }

      try {
        if (claimedJob.jobType === 'sla_warning' && claimedJob.disputeId) {
          const dispute = await Dispute.findById(claimedJob.disputeId);
          if (
            dispute &&
            dispute.status !== 'Resolved' &&
            dispute.status !== 'Escalated' &&
            claimedJob.jobKey ===
              buildSlaJobKeys(dispute._id.toString(), dispute.slaDeadline).warningKey
          ) {
            await appendEvent({
              orgId: dispute.orgId,
              chainId: dispute.poId,
              shipmentId: dispute.shipmentId ?? null,
              intentId: claimedJob.jobKey,
              type: 'SLA_WARNING_SENT',
              actor: 'system:scheduler',
              payload: {
                disputeId: dispute._id.toString(),
                slaDeadline: dispute.slaDeadline.toISOString(),
              },
            });
            await Dispute.updateOne({ _id: dispute._id }, { $set: { slaWarningSentAt: now } });
            await createStructuredNotification({
              orgId: dispute.orgId,
              type: 'SLA_WARNING',
              targetRoles: ['Admin', 'Manager'],
              poId: dispute.poId,
              disputeId: dispute._id,
            });
            const orgKey = dispute.orgId.toString();
            const list = orgWarningDigests.get(orgKey) ?? [];
            list.push(dispute._id.toString());
            orgWarningDigests.set(orgKey, list);
            warningsTriggered += 1;
          }
        } else if (claimedJob.jobType === 'sla_escalate' && claimedJob.disputeId) {
          const dispute = await Dispute.findById(claimedJob.disputeId);
          if (
            dispute &&
            dispute.status !== 'Resolved' &&
            dispute.status !== 'Escalated' &&
            claimedJob.jobKey ===
              buildSlaJobKeys(dispute._id.toString(), dispute.slaDeadline).escalateKey
          ) {
            await Dispute.findOneAndUpdate(
              { _id: dispute._id, status: dispute.status, version: dispute.version ?? 0 },
              {
                $set: { status: 'Escalated' },
                $inc: { version: 1 },
              },
            );
            await appendEvent({
              orgId: dispute.orgId,
              chainId: dispute.poId,
              shipmentId: dispute.shipmentId ?? null,
              intentId: claimedJob.jobKey,
              type: 'DISPUTE_ESCALATED',
              actor: 'system:scheduler',
              payload: {
                disputeId: dispute._id.toString(),
                reasonCode: 'SLA_DEADLINE_BREACHED',
                slaDeadline: dispute.slaDeadline.toISOString(),
              },
            });
            await recomputePaymentHold(dispute.poId, 'system:scheduler');
            await createStructuredNotification({
              orgId: dispute.orgId,
              type: 'DISPUTE_ESCALATED',
              targetRoles: ['Admin', 'Manager'],
              poId: dispute.poId,
              disputeId: dispute._id,
            });
            const sup = await Supplier.findById(dispute.supplierId).select('email').lean();
            const poDoc = await PurchaseOrder.findById(dispute.poId).select('poNumber').lean();
            if (sup?.email) {
              await enqueueEncryptedOutboxEmail({
                orgId: dispute.orgId,
                disputeId: dispute._id,
                poId: dispute.poId,
                to: sup.email,
                template: 'dispute_escalated',
                payload: {
                  subject: `Dispute Escalated (${poDoc?.poNumber ?? 'PO'})`,
                  poNumber: poDoc?.poNumber,
                  summaryText:
                    'SLA deadline elapsed without resolution; dispute has been escalated.',
                },
                sendImmediately: true,
              }).catch(() => undefined);
            }
            emitDisputeEvent(dispute.orgId.toString(), 'dispute:escalated', {
              disputeId: dispute._id.toString(),
              status: 'Escalated',
            });
            escalationsTriggered += 1;
          }
        } else if (claimedJob.jobType === 'delivery_window_notice' && claimedJob.poId) {
          const po = await PurchaseOrder.findById(claimedJob.poId).lean();
          const org = po
            ? await Organization.findById(po.orgId).select('settings.autoCloseReceiving').lean()
            : null;
          if (po && ['Open', 'Partially Received'].includes(po.status)) {
            await appendEvent({
              orgId: po.orgId,
              chainId: po._id,
              intentId: claimedJob.jobKey,
              type: 'DELIVERY_WINDOW_PASSED_NOTICE',
              actor: 'system:scheduler',
              payload: {
                poId: po._id.toString(),
                poNumber: po.poNumber,
                expectedDeliveryDate: po.expectedDeliveryDate.toISOString(),
                autoCloseReceiving: Boolean(org?.settings?.autoCloseReceiving),
                reasonCode: 'DELIVERY_WINDOW_ELAPSED',
              },
            });
            await createStructuredNotification({
              orgId: po.orgId,
              type: 'DELIVERY_WINDOW_PASSED',
              targetRoles: ['Admin', 'Manager'],
              poId: po._id,
            });
            windowNoticesTriggered += 1;
          }
        } else if (claimedJob.jobType === 'integrity_sweep') {
          const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          const cursorPoId =
            typeof claimedJob.meta?.cursorPoId === 'string' &&
            mongoose.isValidObjectId(claimedJob.meta.cursorPoId)
              ? new mongoose.Types.ObjectId(claimedJob.meta.cursorPoId)
              : null;

          const baseScopeFilter: Record<string, unknown> = {
            orgId: claimedJob.orgId,
            $or: [
              { status: { $in: ['Open', 'Partially Received', 'Received'] } },
              { status: 'Closed', updatedAt: { $gte: thirtyDaysAgo } },
            ],
          };

          const batchQuery: Record<string, unknown> = cursorPoId
            ? { ...baseScopeFilter, _id: { $gt: cursorPoId } }
            : baseScopeFilter;

          const posToAudit = await PurchaseOrder.find(batchQuery)
            .select('_id orgId')
            .sort({ _id: 1 })
            .limit(maxIntegrityPosPerRun)
            .lean();

          integritySweepsRun += 1;
          let lastProcessedId: mongoose.Types.ObjectId | null = cursorPoId;

          for (const poDoc of posToAudit) {
            integrityPosChecked += 1;
            let poTimer: NodeJS.Timeout | null = null;
            try {
              const check = await Promise.race([
                verifyPoFn(poDoc._id),
                new Promise<never>((_resolve, reject) => {
                  poTimer = setTimeout(() => {
                    reject(new Error('PO_VERIFY_TIMEOUT'));
                  }, perPoTimeoutMs);
                }),
              ]);
              if (!check.valid) {
                integrityFailuresFound += 1;
                await recordIntegrityFailureDetected({
                  orgId: poDoc.orgId,
                  poId: poDoc._id,
                  brokenAtIndex: check.brokenAtIndex,
                  observedHeadHash: check.observedHeadHash,
                  reason: check.reason ?? 'Scheduled nightly chain verification mismatch',
                  eventType: 'SCHEDULED_INTEGRITY_SWEEP_FAILED',
                });
              }
            } catch (err) {
              if (err instanceof Error && err.message === 'PO_VERIFY_TIMEOUT') {
                integrityTimeoutsCount += 1;
                await recordIntegritySweepTimeout({
                  orgId: poDoc.orgId,
                  poId: poDoc._id,
                  timeoutMs: perPoTimeoutMs,
                });
              } else {
                throw err;
              }
            } finally {
              if (poTimer) clearTimeout(poTimer);
            }
            // Always advance cursor past processed or timed-out PO
            lastProcessedId = poDoc._id;
          }

          const hasMorePos =
            posToAudit.length === maxIntegrityPosPerRun && lastProcessedId
              ? Boolean(
                  await PurchaseOrder.exists({
                    ...baseScopeFilter,
                    _id: { $gt: lastProcessedId },
                  }),
                )
              : false;

          if (hasMorePos && lastProcessedId) {
            await ScheduledJob.findOneAndUpdate(
              { _id: claimedJob._id, status: 'running', lastFence: lease.fence },
              {
                $set: {
                  status: 'pending',
                  meta: {
                    ...(claimedJob.meta ?? {}),
                    cursorPoId: lastProcessedId.toString(),
                  },
                },
                $unset: { lockedUntil: 1 },
              },
            );
            processedJobs += 1;
            continue;
          }
        } else if (claimedJob.jobType === 'anchor_org') {
          await triggerOrgAnchor({
            orgId: claimedJob.orgId.toString(),
            now,
          });
        }

        const committed = await completeClaimedJob(
          claimedJob._id.toString(),
          owner,
          lease.fence,
          now,
        );
        if (!committed) {
          throw new Error(`STALE_FENCE: job completion rejected for stale fence ${lease.fence}`);
        }
        processedJobs += 1;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Scheduler job error';
        if (message.startsWith('STALE_FENCE')) {
          throw err;
        }
        await ScheduledJob.updateOne(
          { _id: claimedJob._id, lastFence: lease.fence },
          {
            $set: {
              status: 'failed',
              lastError: message,
            },
            $unset: { lockedUntil: 1 },
          },
        );
      }
    }

    // Collapse stale/multi-dispute warnings into a single digest notification per org
    for (const [orgKey, disputeIds] of orgWarningDigests.entries()) {
      if (disputeIds.length > 1) {
        emitDisputeEvent(orgKey, 'sla:warning_digest', {
          count: disputeIds.length,
          disputeIds,
        });
        digestSummariesEmitted += 1;
      } else if (disputeIds.length === 1) {
        emitDisputeEvent(orgKey, 'sla:warning', {
          disputeId: disputeIds[0],
        });
      }
    }
  } finally {
    await releaseLock(SLA_SCHEDULER_LOCK_NAME, owner, lease.fence);
  }

  return {
    acquiredLock: true,
    fence: lease.fence,
    processedJobs,
    warningsTriggered,
    escalationsTriggered,
    windowNoticesTriggered,
    integritySweepsRun,
    integrityPosChecked,
    integrityFailuresFound,
    integrityTimeoutsCount,
    digestSummariesEmitted,
    reclaimedStaleJobs,
  };
}

let schedulerInterval: NodeJS.Timeout | null = null;

export function startSlaSchedulerInterval(): void {
  if (env.NODE_ENV === 'test' || schedulerInterval) return;
  // Catch-up tick immediately on startup (Render / sleeping instances)
  void runSchedulerTick({ owner: `boot-${process.pid}` }).catch(() => undefined);
  schedulerInterval = setInterval(() => {
    void runSchedulerTick({ owner: `cron-${process.pid}` }).catch(() => undefined);
  }, 60 * 1000);
}

export function stopSlaSchedulerInterval(): void {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

/**
 * Releases any distributed locks currently held by this process (`boot-<pid>` / `cron-<pid>`)
 * during graceful shutdown so a restarted worker can take over immediately without waiting
 * for full lease expiry.
 */
export async function releaseProcessLeasesOnShutdown(): Promise<number> {
  if (mongoose.connection.readyState !== 1) return 0;
  const prefixes = [`boot-${process.pid}`, `cron-${process.pid}`];
  const res = await DistributedLock.updateMany(
    { owner: { $in: prefixes } },
    { $set: { owner: null, expiresAt: new Date(0) } },
  );
  return res.modifiedCount ?? 0;
}
