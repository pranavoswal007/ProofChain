import crypto from 'crypto';
import fsPromises from 'fs/promises';
import type mongoose from 'mongoose';
import path from 'path';
import { env } from '../config/env';
import { normalizePemNewlines } from '../config/prodGuards';
import {
  AnchorBatch,
  AnchorKey,
  DistributedLock,
  Event,
  Organization,
  PurchaseOrder,
  type AnchorProviderType,
  type IAnchorBatch,
  type IAnchorLeafRecord,
} from '../models';
import { AppError, conflict, notFound } from '../utils/AppError';
import { constantTimeHexEquals, sha256 } from '../utils/crypto';
import { getUploadsRoot } from '../utils/uploadsPath';
import {
  ANCHOR_TREE_VERSION,
  buildAnchorMerkleTree,
  serializeAnchorSignedPayload,
  signAnchorPayloadEd25519,
  verifyAnchorSignatureEd25519,
  verifyMerkleInclusionProof,
  ZERO_ANCHOR_ROOT,
} from './merkle';
import { fetchRfc3161Timestamp, verifyRfc3161Token } from './rfc3161';

export type Rfc3161TransportFn = (params: {
  tsaUrl: string;
  rootBytes: Buffer;
  nonceBytes: Buffer;
}) => Promise<Buffer>;

let devFallbackKeyPair: { keyId: string; privateKeyPem: string; publicKeyPem: string } | null =
  null;
let testSigningKeyOverride: {
  keyId: string;
  privateKeyPem: string;
  publicKeyPem: string;
} | null = null;
let testRfc3161Transport: Rfc3161TransportFn | null = null;
let testTrustedRootPemsOverride: string[] | null = null;

export function setTestAnchorKeyOverride(
  cfg: { keyId: string; privateKeyPem: string; publicKeyPem: string } | null,
): void {
  testSigningKeyOverride = cfg;
}

export function setTestRfc3161Provider(
  transport: Rfc3161TransportFn | null,
  trustedRootPems?: string[] | null,
): void {
  testRfc3161Transport = transport;
  testTrustedRootPemsOverride = trustedRootPems ?? null;
}

export function getTrustedTsaRootPems(): string[] {
  if (testTrustedRootPemsOverride) return testTrustedRootPemsOverride;
  if (env.TSA_TRUST_ROOTS_PEM) {
    return env.TSA_TRUST_ROOTS_PEM.split(/(?=-----BEGIN CERTIFICATE-----)/g)
      .map((s) => normalizePemNewlines(s).trim())
      .filter((s) => s.includes('BEGIN CERTIFICATE'));
  }
  return [];
}

export async function getActiveAnchorSigningKey(): Promise<{
  keyId: string;
  privateKeyPem: string;
  publicKeyPem: string;
}> {
  if (testSigningKeyOverride) {
    await AnchorKey.findOneAndUpdate(
      { keyId: testSigningKeyOverride.keyId },
      {
        $setOnInsert: {
          keyId: testSigningKeyOverride.keyId,
          algorithm: 'Ed25519',
          publicKeyPem: testSigningKeyOverride.publicKeyPem,
          status: 'active',
          validFrom: new Date(),
        },
      },
      { upsert: true },
    );
    return testSigningKeyOverride;
  }

  const rawPrivate = normalizePemNewlines(env.ANCHOR_SIGNING_KEY.trim());
  if (rawPrivate) {
    const privObj = crypto.createPrivateKey(rawPrivate);
    const pubPem = crypto
      .createPublicKey(privObj)
      .export({ type: 'spki', format: 'pem' }) as string;
    await AnchorKey.findOneAndUpdate(
      { keyId: env.ANCHOR_KEY_ID },
      {
        $setOnInsert: {
          keyId: env.ANCHOR_KEY_ID,
          algorithm: 'Ed25519',
          publicKeyPem: pubPem,
          status: 'active',
          validFrom: new Date(),
        },
      },
      { upsert: true },
    );
    return { keyId: env.ANCHOR_KEY_ID, privateKeyPem: rawPrivate, publicKeyPem: pubPem };
  }

  if (env.NODE_ENV === 'production') {
    throw new AppError(
      'ANCHOR_SIGNING_KEY is required in production (dev fallback is disabled)',
      503,
      'ANCHOR_KEY_UNCONFIGURED',
    );
  }

  if (!devFallbackKeyPair) {
    // Derive a deterministic dev/demo-only Ed25519 keypair from LEDGER_SECRET + keyId so
    // separate processes (seed, dev server, prod-preview server) agree on the same key when
    // ANCHOR_SIGNING_KEY is unset. Production boots require an explicit ANCHOR_SIGNING_KEY.
    const seed32 = crypto
      .createHash('sha256')
      .update(`proofchain-dev-fallback-anchor-key:${env.LEDGER_SECRET}:${env.ANCHOR_KEY_ID}`)
      .digest();
    const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    const privObj = crypto.createPrivateKey({
      key: Buffer.concat([pkcs8Prefix, seed32]),
      format: 'der',
      type: 'pkcs8',
    });
    const privateKeyPem = privObj.export({ type: 'pkcs8', format: 'pem' }) as string;
    const publicKeyPem = crypto
      .createPublicKey(privObj)
      .export({ type: 'spki', format: 'pem' }) as string;
    devFallbackKeyPair = {
      keyId: env.ANCHOR_KEY_ID,
      privateKeyPem,
      publicKeyPem,
    };
  }

  await AnchorKey.findOneAndUpdate(
    { keyId: devFallbackKeyPair.keyId },
    {
      $setOnInsert: {
        keyId: devFallbackKeyPair.keyId,
        algorithm: 'Ed25519',
        publicKeyPem: devFallbackKeyPair.publicKeyPem,
        status: 'active',
        validFrom: new Date(),
      },
    },
    { upsert: true },
  );

  return devFallbackKeyPair;
}

/**
 * Publishes all active, retired, and compromised Ed25519 anchor public keys
 * at `GET /.well-known/proofchain-anchor-key`.
 */
export async function getPublicAnchorKeys() {
  const hasExplicitKey = Boolean(testSigningKeyOverride || env.ANCHOR_SIGNING_KEY.trim());
  if (hasExplicitKey || env.NODE_ENV !== 'production') {
    await getActiveAnchorSigningKey();
  }
  const docs = await AnchorKey.find().sort({ validFrom: 1, createdAt: 1 }).lean();
  return {
    keys: docs.map((k) => ({
      keyId: k.keyId,
      algorithm: k.algorithm,
      publicKeyPem: k.publicKeyPem,
      status: k.status,
      validFrom: k.validFrom.toISOString(),
      validUntil: k.validUntil ? k.validUntil.toISOString() : null,
      compromisedFrom: k.compromisedFrom ? k.compromisedFrom.toISOString() : null,
    })),
  };
}

async function acquireOrgAnchorLock(orgId: string, owner: string): Promise<number | null> {
  const lockName = `anchor-org:${orgId}`;
  try {
    await DistributedLock.updateOne(
      { name: lockName },
      { $setOnInsert: { name: lockName, owner: null, fence: 0, expiresAt: new Date(0) } },
      { upsert: true },
    );
  } catch {
    // Concurrent insert
  }

  const doc = await DistributedLock.findOneAndUpdate(
    {
      name: lockName,
      $expr: { $or: [{ $eq: ['$owner', owner] }, { $lte: ['$expiresAt', '$$NOW'] }] },
    },
    [{ $set: { owner, fence: { $add: ['$fence', 1] }, expiresAt: { $add: ['$$NOW', 30_000] } } }],
    { new: true, updatePipeline: true },
  ).lean();
  return doc && doc.owner === owner ? doc.fence : null;
}

async function releaseOrgAnchorLock(orgId: string, owner: string, fence: number): Promise<void> {
  await DistributedLock.updateOne(
    { name: `anchor-org:${orgId}`, owner, fence },
    { $set: { owner: null, expiresAt: new Date(0) } },
  );
}

/**
 * Attempts external timestamping for a pending AnchorBatch.
 * Failures transition back to `pending` with backoff (`failed` after 5 attempts)
 * and NEVER throw out to block business flows.
 */
export async function sealAnchorBatchTimestamp(
  batchId: string,
  options: { now?: Date } = {},
): Promise<IAnchorBatch> {
  const batch = await AnchorBatch.findOne({ id: batchId });
  if (!batch) throw notFound('AnchorBatch');
  if (batch.status === 'confirmed') return batch;

  const now = options.now ?? new Date();
  const attemptNum = batch.attempts + 1;

  try {
    if (batch.provider === 'local_file') {
      const anchorsDir = path.join(getUploadsRoot(), 'anchors');
      await fsPromises.mkdir(anchorsDir, { recursive: true });
      const genTime = now.toISOString();
      const entry = JSON.stringify({
        batchId: batch.id,
        orgId: batch.orgId.toString(),
        epoch: batch.epoch,
        root: batch.root,
        prevAnchorRoot: batch.prevAnchorRoot,
        signature: batch.signature,
        keyId: batch.keyId,
        genTime,
      });
      await fsPromises.appendFile(
        path.join(anchorsDir, `${batch.orgId.toString()}.ndjson`),
        `${entry}\n`,
        'utf8',
      );
      batch.status = 'confirmed';
      batch.attempts = attemptNum;
      batch.confirmedAt = now;
      batch.providerReceipt = {
        genTime,
        localLogEntryHash: sha256(entry),
      };
      batch.lastError = undefined;
      batch.nextRetryAt = undefined;
      await batch.save();
      return batch;
    }

    // RFC 3161 TSA timestamping
    const rootBytes = Buffer.from(batch.root, 'hex');
    const nonceBytes = crypto.randomBytes(8);
    const tsaUrl = batch.providerReceipt?.tsaUrl || env.TSA_URL;
    const tokenBuffer = testRfc3161Transport
      ? await testRfc3161Transport({ tsaUrl, rootBytes, nonceBytes })
      : await fetchRfc3161Timestamp({ tsaUrl, rootBytes, nonceBytes });

    const verified = verifyRfc3161Token({
      tokenBuffer,
      expectedRootBytes: rootBytes,
      expectedNonceBytes: nonceBytes,
      trustedRootPems: getTrustedTsaRootPems(),
    });
    if (!verified.valid || !verified.genTime) {
      throw new Error(verified.reason ?? 'Invalid RFC 3161 TSA response');
    }

    batch.status = 'confirmed';
    batch.attempts = attemptNum;
    batch.confirmedAt = verified.genTime;
    batch.providerReceipt = {
      genTime: verified.genTime.toISOString(),
      nonceHex: nonceBytes.toString('hex'),
      tsaUrl,
      tsaTokenBase64: tokenBuffer.toString('base64'),
    };
    batch.lastError = undefined;
    batch.nextRetryAt = undefined;
    await batch.save();
    return batch;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Anchor timestamp provider error';
    const finalFailure = attemptNum >= 5;
    const backoffMs = Math.min(3600_000, Math.pow(2, attemptNum) * 15_000);
    batch.status = finalFailure ? 'failed' : 'pending';
    batch.attempts = attemptNum;
    batch.lastError = errMsg;
    batch.nextRetryAt = finalFailure ? undefined : new Date(now.getTime() + backoffMs);
    await batch.save();
    return batch;
  }
}

async function waitForSettledLatestAnchor(orgId: mongoose.Types.ObjectId) {
  for (let i = 0; i < 12; i += 1) {
    const latest = await AnchorBatch.findOne({ orgId }).sort({ epoch: -1 }).lean();
    if (latest) return latest;
    await new Promise((r) => setTimeout(r, 35));
  }
  return AnchorBatch.findOne({ orgId }).sort({ epoch: -1 }).lean();
}

export async function triggerOrgAnchor(params: {
  orgId: string;
  provider?: AnchorProviderType;
  tsaUrl?: string;
  now?: Date;
}) {
  const org = await Organization.findById(params.orgId);
  if (!org) throw notFound('Organization');

  const owner = `anchor-${crypto.randomUUID().slice(0, 8)}`;
  const fence = await acquireOrgAnchorLock(params.orgId, owner);
  if (fence === null) {
    // Concurrent anchor already in progress for this org: wait briefly and return single-batch outcome
    const latest = await waitForSettledLatestAnchor(org._id);
    return {
      anchored: false,
      reason: 'Concurrent anchor already created or in progress for this organization',
      batchId: latest?.id,
      epoch: latest?.epoch ?? null,
      root: latest?.root ?? null,
    };
  }

  try {
    const prevBatch = await AnchorBatch.findOne({ orgId: org._id }).sort({ epoch: -1 }).lean();
    if (prevBatch && org.anchorHead) {
      if (
        org.anchorHead.epoch !== prevBatch.epoch ||
        !constantTimeHexEquals(org.anchorHead.root, prevBatch.root)
      ) {
        throw conflict('Organization anchorHead mismatch against latest anchor batch');
      }
    } else if (!prevBatch && org.anchorHead?.root) {
      throw conflict('Organization anchorHead exists but latest AnchorBatch is missing');
    }

    // Collect POs whose ledgerHead changed since their most recent anchored leaf in this org
    const pos = await PurchaseOrder.find({
      orgId: org._id,
      'ledgerHead.seq': { $gte: 0 },
      'ledgerHead.hash': { $regex: /^[a-f0-9]{64}$/i },
    })
      .select('_id ledgerHead')
      .lean();

    if (pos.length === 0) {
      return {
        anchored: false,
        reason: 'No purchase order ledger heads exist to anchor',
        epoch: prevBatch?.epoch ?? null,
        root: prevBatch?.root ?? null,
      };
    }

    // Map each PO's latest anchored state from existing AnchorBatches in orgId
    const priorBatches = await AnchorBatch.find({ orgId: org._id })
      .sort({ epoch: 1 })
      .select('leaves')
      .lean();
    const lastAnchoredByPo = new Map<string, { seq: number; headHash: string }>();
    for (const b of priorBatches) {
      for (const l of b.leaves) {
        lastAnchoredByPo.set(l.chainId, { seq: l.seq, headHash: l.headHash });
      }
    }

    const changedLeaves = pos
      .filter((po) => {
        const idStr = po._id.toString();
        const prev = lastAnchoredByPo.get(idStr);
        const seq = po.ledgerHead!.seq!;
        const hash = po.ledgerHead!.hash!.toLowerCase();
        return !prev || prev.seq !== seq || prev.headHash.toLowerCase() !== hash;
      })
      .map((po) => ({
        chainId: po._id.toString(),
        seq: po.ledgerHead!.seq!,
        headHash: po.ledgerHead!.hash!.toLowerCase(),
      }));

    if (changedLeaves.length === 0) {
      return {
        anchored: false,
        reason: 'All PO ledger heads are already anchored through their current seq',
        epoch: prevBatch?.epoch ?? null,
        root: prevBatch?.root ?? null,
      };
    }

    const epoch = prevBatch ? prevBatch.epoch + 1 : 0;
    const prevAnchorRoot = prevBatch ? prevBatch.root : ZERO_ANCHOR_ROOT;
    const tree = buildAnchorMerkleTree(changedLeaves, ANCHOR_TREE_VERSION);

    const activeKey = await getActiveAnchorSigningKey();
    const signedPayload = serializeAnchorSignedPayload({
      root: tree.root,
      leafCount: tree.leafCount,
      epoch,
      prevAnchorRoot,
      keyId: activeKey.keyId,
      treeVersion: tree.treeVersion,
    });
    const signature = signAnchorPayloadEd25519(signedPayload, activeKey.privateKeyPem);

    const provider: AnchorProviderType =
      params.provider ??
      env.ANCHOR_PROVIDER ??
      (env.NODE_ENV === 'production' || Boolean(testRfc3161Transport) ? 'rfc3161' : 'local_file');

    const batchId = crypto.randomBytes(16).toString('hex');
    let created: IAnchorBatch;
    try {
      created = await AnchorBatch.create({
        id: batchId,
        orgId: org._id,
        epoch,
        treeVersion: tree.treeVersion,
        root: tree.root,
        prevAnchorRoot,
        leafCount: tree.leafCount,
        leaves: tree.leaves,
        signature,
        keyId: activeKey.keyId,
        provider,
        providerReceipt: {
          ...(params.tsaUrl ? { tsaUrl: params.tsaUrl } : {}),
        },
        status: 'pending',
        attempts: 0,
      });
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: number }).code
          : undefined;
      if (code === 11000) {
        const latest = await waitForSettledLatestAnchor(org._id);
        return {
          anchored: false,
          reason: 'Concurrent anchor epoch already committed (E11000 conflict resolved cleanly)',
          batchId: latest?.id,
          epoch: latest?.epoch ?? null,
          root: latest?.root ?? null,
        };
      }
      throw err;
    }

    await Organization.updateOne(
      { _id: org._id },
      { $set: { anchorHead: { epoch, root: tree.root } } },
    );

    const sealed = await sealAnchorBatchTimestamp(created.id, { now: params.now });

    return {
      anchored: true,
      batchId: sealed.id,
      epoch: sealed.epoch,
      treeVersion: sealed.treeVersion,
      root: sealed.root,
      prevAnchorRoot: sealed.prevAnchorRoot,
      leafCount: sealed.leafCount,
      keyId: sealed.keyId,
      provider: sealed.provider,
      status: sealed.status,
      genTime: sealed.providerReceipt?.genTime ?? null,
      lastError: sealed.lastError ?? null,
    };
  } finally {
    await releaseOrgAnchorLock(params.orgId, owner, fence);
  }
}

export async function retryDuePendingAnchors(now: Date = new Date()): Promise<number> {
  const dueBatches = await AnchorBatch.find({
    status: 'pending',
    attempts: { $lt: 5 },
    $or: [{ nextRetryAt: { $lte: now } }, { nextRetryAt: { $exists: false } }],
  })
    .sort({ createdAt: 1 })
    .limit(20)
    .select('id')
    .lean();

  let confirmed = 0;
  for (const row of dueBatches) {
    const res = await sealAnchorBatchTimestamp(row.id, { now });
    if (res.status === 'confirmed') confirmed += 1;
  }
  return confirmed;
}

export interface VerifyAnchorResult {
  anchored: boolean;
  valid: boolean;
  status:
    | 'verified'
    | 'unanchored'
    | 'pending'
    | 'failed'
    | 'chain_gap'
    | 'proof_invalid'
    | 'signature_invalid'
    | 'signed_after_compromise'
    | 'timestamp_invalid'
    | 'ledger_mismatch';
  message: string;
  anchoredSeq: number | null;
  genTime: string | null;
  newerUnanchoredCount: number;
  batchId?: string;
  epoch?: number;
  root?: string;
  prevAnchorRoot?: string;
  keyId?: string;
}

/**
 * Verifies anchor continuity, Merkle proof, Ed25519 signature (+ key compromise window),
 * timestamp receipt (RFC 3161 genTime or local receipt), and live ledger state for `poId`.
 */
export async function verifyAnchorForPO(
  orgId: mongoose.Types.ObjectId | string,
  poId: mongoose.Types.ObjectId | string,
): Promise<VerifyAnchorResult> {
  const [org, po, allBatches, keys] = await Promise.all([
    Organization.findById(orgId).select('anchorHead').lean(),
    PurchaseOrder.findOne({ _id: poId, orgId }).select('_id ledgerHead').lean(),
    AnchorBatch.find({ orgId }).sort({ epoch: 1 }).lean(),
    AnchorKey.find().lean(),
  ]);

  if (!org || !po) throw notFound('PurchaseOrder');
  const poIdStr = po._id.toString();

  // 1. Verify anchor chain continuity & anchorHead truncation check
  if (allBatches.length === 0) {
    if (org.anchorHead?.root) {
      return {
        anchored: false,
        valid: false,
        status: 'chain_gap',
        message: 'Organization anchorHead exists but all anchor batches are missing',
        anchoredSeq: null,
        genTime: null,
        newerUnanchoredCount: 0,
      };
    }
    const totalEvents = await Event.countDocuments({ chainId: po._id });
    return {
      anchored: false,
      valid: false,
      status: 'unanchored',
      message: 'No external anchor batch covers this Purchase Order yet',
      anchoredSeq: null,
      genTime: null,
      newerUnanchoredCount: totalEvents,
    };
  }

  for (let i = 0; i < allBatches.length; i += 1) {
    const b = allBatches[i]!;
    if (b.epoch !== i) {
      return {
        anchored: true,
        valid: false,
        status: 'chain_gap',
        message: `Anchor chain gap detected: expected epoch ${i}, found ${b.epoch}`,
        anchoredSeq: null,
        genTime: null,
        newerUnanchoredCount: 0,
      };
    }
    const expectedPrev = i === 0 ? ZERO_ANCHOR_ROOT : allBatches[i - 1]!.root;
    if (!constantTimeHexEquals(b.prevAnchorRoot, expectedPrev)) {
      return {
        anchored: true,
        valid: false,
        status: 'chain_gap',
        message: `Anchor prevAnchorRoot mismatch at epoch ${b.epoch}`,
        anchoredSeq: null,
        genTime: null,
        newerUnanchoredCount: 0,
      };
    }
  }

  const latestOrgBatch = allBatches[allBatches.length - 1]!;
  if (
    org.anchorHead?.root &&
    (org.anchorHead.epoch !== latestOrgBatch.epoch ||
      !constantTimeHexEquals(org.anchorHead.root, latestOrgBatch.root))
  ) {
    return {
      anchored: true,
      valid: false,
      status: 'chain_gap',
      message: 'Latest anchor truncation detected: org.anchorHead exceeds latest AnchorBatch',
      anchoredSeq: null,
      genTime: null,
      newerUnanchoredCount: 0,
    };
  }

  // 2. Locate latest batch containing this PO (prefer confirmed; otherwise surface pending/failed)
  const confirmedWithPo = [...allBatches]
    .reverse()
    .find((b) => b.status === 'confirmed' && b.leaves.some((l) => l.chainId === poIdStr));
  const pendingWithPo = [...allBatches]
    .reverse()
    .find((b) => b.leaves.some((l) => l.chainId === poIdStr));

  const targetBatch = confirmedWithPo ?? pendingWithPo;
  if (!targetBatch) {
    const totalEvents = await Event.countDocuments({ chainId: po._id });
    return {
      anchored: false,
      valid: false,
      status: 'unanchored',
      message: 'No external anchor batch covers this Purchase Order yet',
      anchoredSeq: null,
      genTime: null,
      newerUnanchoredCount: totalEvents,
    };
  }

  const leaf = targetBatch.leaves.find((l) => l.chainId === poIdStr)!;
  const newerUnanchoredCount = await Event.countDocuments({
    chainId: po._id,
    seq: { $gt: leaf.seq },
  });

  if (targetBatch.status !== 'confirmed') {
    return {
      anchored: true,
      valid: false,
      status: targetBatch.status === 'pending' ? 'pending' : 'failed',
      message:
        targetBatch.status === 'pending'
          ? `Anchor batch epoch #${targetBatch.epoch} (through event #${leaf.seq}) is pending external timestamp confirmation`
          : `Anchor batch epoch #${targetBatch.epoch} failed external timestamping: ${targetBatch.lastError ?? 'provider error'}`,
      anchoredSeq: leaf.seq,
      genTime: null,
      newerUnanchoredCount,
      batchId: targetBatch.id,
      epoch: targetBatch.epoch,
      root: targetBatch.root,
      prevAnchorRoot: targetBatch.prevAnchorRoot,
      keyId: targetBatch.keyId,
    };
  }

  // 3. Verify Merkle inclusion proof
  const proofOk = verifyMerkleInclusionProof({
    treeVersion: targetBatch.treeVersion,
    chainId: leaf.chainId,
    seq: leaf.seq,
    headHash: leaf.headHash,
    proof: leaf.proof,
    expectedRoot: targetBatch.root,
  });
  if (!proofOk) {
    return {
      anchored: true,
      valid: false,
      status: 'proof_invalid',
      message: 'Merkle inclusion proof failed verification against batch root',
      anchoredSeq: leaf.seq,
      genTime: targetBatch.providerReceipt?.genTime ?? null,
      newerUnanchoredCount,
      batchId: targetBatch.id,
      epoch: targetBatch.epoch,
      root: targetBatch.root,
      prevAnchorRoot: targetBatch.prevAnchorRoot,
      keyId: targetBatch.keyId,
    };
  }

  // 4. Verify Ed25519 signature & key compromise timing
  const keyMap = new Map(keys.map((k) => [k.keyId, k]));
  const signingKey = keyMap.get(targetBatch.keyId);
  if (!signingKey) {
    return {
      anchored: true,
      valid: false,
      status: 'signature_invalid',
      message: `Unknown anchor signing keyId "${targetBatch.keyId}"`,
      anchoredSeq: leaf.seq,
      genTime: targetBatch.providerReceipt?.genTime ?? null,
      newerUnanchoredCount,
      batchId: targetBatch.id,
      epoch: targetBatch.epoch,
      root: targetBatch.root,
      prevAnchorRoot: targetBatch.prevAnchorRoot,
      keyId: targetBatch.keyId,
    };
  }

  const signedPayload = serializeAnchorSignedPayload({
    root: targetBatch.root,
    leafCount: targetBatch.leafCount,
    epoch: targetBatch.epoch,
    prevAnchorRoot: targetBatch.prevAnchorRoot,
    keyId: targetBatch.keyId,
    treeVersion: targetBatch.treeVersion,
  });
  if (
    !verifyAnchorSignatureEd25519(signedPayload, targetBatch.signature, signingKey.publicKeyPem)
  ) {
    return {
      anchored: true,
      valid: false,
      status: 'signature_invalid',
      message: 'Ed25519 anchor root signature verification failed',
      anchoredSeq: leaf.seq,
      genTime: targetBatch.providerReceipt?.genTime ?? null,
      newerUnanchoredCount,
      batchId: targetBatch.id,
      epoch: targetBatch.epoch,
      root: targetBatch.root,
      prevAnchorRoot: targetBatch.prevAnchorRoot,
      keyId: targetBatch.keyId,
    };
  }

  const genTimeStr =
    targetBatch.providerReceipt?.genTime ??
    targetBatch.confirmedAt?.toISOString() ??
    targetBatch.createdAt.toISOString();
  const provenAt = new Date(genTimeStr);

  if (signingKey.compromisedFrom && provenAt.getTime() >= signingKey.compromisedFrom.getTime()) {
    return {
      anchored: true,
      valid: false,
      status: 'signed_after_compromise',
      message: 'signed after key compromise',
      anchoredSeq: leaf.seq,
      genTime: genTimeStr,
      newerUnanchoredCount,
      batchId: targetBatch.id,
      epoch: targetBatch.epoch,
      root: targetBatch.root,
      prevAnchorRoot: targetBatch.prevAnchorRoot,
      keyId: targetBatch.keyId,
    };
  }

  // 5. Verify TSA receipt if provider is rfc3161
  if (targetBatch.provider === 'rfc3161') {
    if (!targetBatch.providerReceipt?.tsaTokenBase64 || !targetBatch.providerReceipt?.nonceHex) {
      return {
        anchored: true,
        valid: false,
        status: 'timestamp_invalid',
        message: 'Missing RFC 3161 timestamp receipt',
        anchoredSeq: leaf.seq,
        genTime: genTimeStr,
        newerUnanchoredCount,
        batchId: targetBatch.id,
        epoch: targetBatch.epoch,
      };
    }
    const tsaCheck = verifyRfc3161Token({
      tokenBuffer: Buffer.from(targetBatch.providerReceipt.tsaTokenBase64, 'base64'),
      expectedRootBytes: Buffer.from(targetBatch.root, 'hex'),
      expectedNonceBytes: Buffer.from(targetBatch.providerReceipt.nonceHex, 'hex'),
      trustedRootPems: getTrustedTsaRootPems(),
    });
    if (!tsaCheck.valid || !tsaCheck.genTime) {
      return {
        anchored: true,
        valid: false,
        status: 'timestamp_invalid',
        message: tsaCheck.reason ?? 'RFC 3161 verification failed',
        anchoredSeq: leaf.seq,
        genTime: genTimeStr,
        newerUnanchoredCount,
        batchId: targetBatch.id,
        epoch: targetBatch.epoch,
      };
    }
  }

  // 6. Verify live Event at anchored seq still matches anchored headHash
  const liveEvent = await Event.findOne({ chainId: po._id, seq: leaf.seq }).select('hash').lean();
  if (!liveEvent || !constantTimeHexEquals(liveEvent.hash, leaf.headHash)) {
    return {
      anchored: true,
      valid: false,
      status: 'ledger_mismatch',
      message: `Live event at anchored seq #${leaf.seq} no longer matches externally anchored hash`,
      anchoredSeq: leaf.seq,
      genTime: genTimeStr,
      newerUnanchoredCount,
      batchId: targetBatch.id,
      epoch: targetBatch.epoch,
      root: targetBatch.root,
      prevAnchorRoot: targetBatch.prevAnchorRoot,
      keyId: targetBatch.keyId,
    };
  }

  return {
    anchored: true,
    valid: true,
    status: 'verified',
    message: `Anchored through event #${leaf.seq} at ${genTimeStr}; ${newerUnanchoredCount} newer events unanchored`,
    anchoredSeq: leaf.seq,
    genTime: genTimeStr,
    newerUnanchoredCount,
    batchId: targetBatch.id,
    epoch: targetBatch.epoch,
    root: targetBatch.root,
    prevAnchorRoot: targetBatch.prevAnchorRoot,
    keyId: targetBatch.keyId,
  };
}

/**
 * Returns the embedded anchor attestation snapshot for Evidence Packs & /verify/:packId.
 */
export async function getAnchorSnapshotForPack(
  orgId: mongoose.Types.ObjectId | string,
  poId: mongoose.Types.ObjectId | string,
): Promise<{
  status: 'anchored' | 'unanchored';
  anchorHead: { epoch: number; root: string } | null;
  batch: {
    id: string;
    epoch: number;
    treeVersion: number;
    root: string;
    prevAnchorRoot: string;
    leafCount: number;
    signature: string;
    keyId: string;
    provider: AnchorProviderType;
    providerReceipt: IAnchorBatch['providerReceipt'];
    status: string;
  } | null;
  leaf: IAnchorLeafRecord | null;
  keys: Array<{
    keyId: string;
    publicKeyPem: string;
    status: string;
    compromisedFrom?: string | null;
  }>;
}> {
  const [org, allBatches, reg] = await Promise.all([
    Organization.findById(orgId).select('anchorHead').lean(),
    AnchorBatch.find({ orgId, status: 'confirmed' }).sort({ epoch: -1 }).lean(),
    getPublicAnchorKeys(),
  ]);
  const poIdStr = poId.toString();
  const batch = allBatches.find((b) => b.leaves.some((l) => l.chainId === poIdStr)) ?? null;
  const leaf = batch ? (batch.leaves.find((l) => l.chainId === poIdStr) ?? null) : null;

  return {
    status: batch && leaf ? 'anchored' : 'unanchored',
    anchorHead: org?.anchorHead?.root ? org.anchorHead : null,
    batch: batch
      ? {
          id: batch.id,
          epoch: batch.epoch,
          treeVersion: batch.treeVersion,
          root: batch.root,
          prevAnchorRoot: batch.prevAnchorRoot,
          leafCount: batch.leafCount,
          signature: batch.signature,
          keyId: batch.keyId,
          provider: batch.provider,
          providerReceipt: batch.providerReceipt,
          status: batch.status,
        }
      : null,
    leaf,
    keys: reg.keys,
  };
}
