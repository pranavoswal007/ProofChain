import crypto from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import mongoose from 'mongoose';
import QRCode from 'qrcode';
import { cloudinary, isCloudinaryConfigured } from '../config/cloudinary';
import { env } from '../config/env';
import {
  Dispute,
  DistributedLock,
  Event,
  EVENT_VISIBILITY_MAP,
  Evidence,
  EvidencePack,
  Organization,
  PurchaseOrder,
  Shipment,
  type EvidencePackVariant,
  type IEvidence,
  type IEvidencePack,
  type IEvidencePackManifestEntry,
} from '../models';
import { conflict, notFound } from '../utils/AppError';
import { GENESIS_PREV_HASH } from '../utils/crypto';
import { createPdfDocument } from '../utils/pdfLoader';
import { getUploadsRoot } from '../utils/uploadsPath';
import { buildStoredZipBuffer } from '../utils/zip';
import { appendEvent, verifyChain } from './ledger.service';
import { getAnchorSnapshotForPack } from './anchor.service';
import { formatMinorUnitsEnIn } from './report.service';
import { requireIntegrityClearedOrAcked } from './security.service';
import { resolveEventVisibility } from './dispute.service';
import { summarizeLedgerEvent } from './timeline.service';

export const MAX_PACK_PHOTOS = 25;
export const MAX_PACK_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB cumulative source images
export const DEFAULT_PACK_TIMEOUT_MS = 45_000;
const PACK_WORKER_LOCK_NAME = 'evidence-pack-worker';

export interface PackGenerationOptions {
  owner?: string;
  timeoutMs?: number;
  maxPhotos?: number;
  maxImageBytes?: number;
  /** Internal test hook to simulate slow PDF synthesis for timeout testing */
  testDelayMs?: number;
}

function sanitizeFilenameForVariant(
  ev: Pick<
    IEvidence,
    'type' | 'signatureRole' | 'signatureRefused' | 'mimeType' | 'filename' | 'erasedAt'
  >,
  variant: EvidencePackVariant,
): string {
  if (ev.erasedAt) {
    return 'Erased evidence tombstone';
  }
  if (
    ev.type === 'signature' &&
    ev.signatureRole === 'driver' &&
    (ev.signatureRefused || ev.mimeType === 'application/json')
  ) {
    return 'Driver signature status';
  }
  if (variant === 'shareable' && ev.type === 'signature') {
    return ev.signatureRole === 'driver' ? 'Driver signature' : 'Receiver signature';
  }
  return ev.filename;
}

async function readStoredBufferForPdf(ev: IEvidence): Promise<Buffer | null> {
  // Always prefer preview key for HEIC or images that generated a JPEG preview; PDFKit supports JPEG & PNG only
  if (ev.erasedAt) {
    return null;
  }
  const preferredKey = ev.previewStorageKey ?? ev.storageKey;
  if (preferredKey) {
    const absPath = path.join(getUploadsRoot(), preferredKey);
    if (fs.existsSync(absPath)) {
      return fsPromises.readFile(absPath);
    }
  }

  const pubId = ev.previewCloudinaryPublicId ?? ev.cloudinaryPublicId;
  if (pubId && isCloudinaryConfigured) {
    try {
      const signedUrl = cloudinary.url(pubId, {
        type: 'authenticated',
        sign_url: true,
        expires_at: Math.floor(Date.now() / 1000) + 120,
        secure: true,
      });
      const resp = await fetch(signedUrl);
      if (resp.ok) {
        return Buffer.from(await resp.arrayBuffer());
      }
    } catch {
      return null;
    }
  }

  return null;
}

function isPdfEmbeddableImage(
  ev: Pick<
    IEvidence,
    'previewUrl' | 'previewStorageKey' | 'previewCloudinaryPublicId' | 'mimeType'
  >,
): boolean {
  if (ev.previewUrl || ev.previewStorageKey || ev.previewCloudinaryPublicId) return true;
  return ev.mimeType === 'image/jpeg' || ev.mimeType === 'image/png';
}

function stampIntegrityFailedWatermark(doc: PDFKit.PDFDocument) {
  doc.save();
  doc
    .fontSize(26)
    .fillColor('#be123c')
    .opacity(0.24)
    .rotate(-28, { origin: [300, 400] })
    .text('INTEGRITY CHECK FAILED', 85, 360, { width: 440, align: 'center' });
  doc.restore();
  doc.save();
  doc.rect(36, 16, doc.page.width - 72, 22).fill('#ffe4e6');
  doc
    .fontSize(9.5)
    .fillColor('#9f1239')
    .text('INTEGRITY CHECK FAILED — CHAIN TAMPER ACKNOWLEDGED BY ADMIN', 44, 22, {
      width: doc.page.width - 88,
      align: 'center',
    });
  doc.restore();
}

export async function createEvidencePackJob(params: {
  orgId: string;
  poId: string;
  userId: string;
  variant?: EvidencePackVariant;
  autoStart?: boolean;
}) {
  const po = await PurchaseOrder.findOne({ _id: params.poId, orgId: params.orgId }).lean();
  if (!po) throw notFound('PurchaseOrder');

  const activeGen = await EvidencePack.findOne({
    orgId: params.orgId,
    poId: po._id,
    status: 'pending',
  }).lean();
  if (activeGen) {
    throw conflict('An evidence pack generation is already in progress for this PO');
  }

  // Enforce integrity gate (blocks until Admin acknowledges any chain break)
  const integrity = await requireIntegrityClearedOrAcked({
    orgId: params.orgId,
    poId: po._id,
  });

  const chainCheck = await verifyChain(po._id);
  const packId = crypto.randomBytes(16).toString('hex');
  const variant: EvidencePackVariant = params.variant === 'shareable' ? 'shareable' : 'internal';

  const pack = await EvidencePack.create({
    packId,
    orgId: params.orgId,
    poId: po._id,
    variant,
    integrityValid: integrity.valid,
    status: 'pending',
    attestedValidAtSeq: chainCheck.headSeq ?? po.ledgerHead?.seq ?? 0,
    attestedHeadHash: chainCheck.headHash ?? po.ledgerHead?.hash ?? GENESIS_PREV_HASH,
    manifest: [],
    createdBy: mongoose.isValidObjectId(params.userId) ? params.userId : undefined,
  });

  // Trigger PDF generation immediately unless queued explicitly (e.g. serverless tick/test queue)
  if (params.autoStart !== false) {
    void generateEvidencePackPdf(pack.packId).catch(() => undefined);
  }

  return {
    packId: pack.packId,
    variant: pack.variant,
    integrityValid: pack.integrityValid,
    status: pack.status,
    attestedValidAtSeq: pack.attestedValidAtSeq,
    attestedHeadHash: pack.attestedHeadHash,
  };
}

async function acquirePackWorkerLock(owner: string, leaseMs = 60_000): Promise<number | null> {
  try {
    await DistributedLock.updateOne(
      { name: PACK_WORKER_LOCK_NAME },
      {
        $setOnInsert: {
          name: PACK_WORKER_LOCK_NAME,
          owner: null,
          fence: 0,
          expiresAt: new Date(0),
        },
      },
      { upsert: true },
    );
  } catch {
    // Concurrent insert
  }

  const doc = await DistributedLock.findOneAndUpdate(
    {
      name: PACK_WORKER_LOCK_NAME,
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
  return doc.fence;
}

async function releasePackWorkerLock(owner: string, fence: number): Promise<void> {
  await DistributedLock.updateOne(
    { name: PACK_WORKER_LOCK_NAME, owner, fence },
    { $set: { owner: null, expiresAt: new Date(0) } },
  );
}

const inFlightPackGenerations = new Map<string, Promise<IEvidencePack>>();

export async function generateEvidencePackPdf(
  packId: string,
  options: PackGenerationOptions = {},
): Promise<IEvidencePack> {
  const existingPromise = inFlightPackGenerations.get(packId);
  if (existingPromise) {
    return existingPromise;
  }

  const owner = options.owner ?? `pack-worker-${crypto.randomUUID()}`;
  const run = (async () => {
    let fence: number | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      fence = await acquirePackWorkerLock(owner);
      if (fence !== null) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    if (fence === null) {
      throw conflict('Evidence pack worker queue is busy; try again shortly');
    }

    try {
      const claimed = await EvidencePack.findOneAndUpdate(
        { packId, status: { $in: ['pending', 'failed'] } },
        {
          $set: {
            status: 'processing',
            claimedBy: owner,
            lockedUntil: new Date(
              Date.now() + (options.timeoutMs ?? DEFAULT_PACK_TIMEOUT_MS) + 5_000,
            ),
          },
          $inc: { attempts: 1 },
        },
        { new: true },
      );

      if (!claimed) {
        const current = await EvidencePack.findOne({ packId });
        if (!current) throw notFound('EvidencePack');
        return current;
      }

      return await executeEvidencePackPdfWithTimeout(packId, options);
    } finally {
      await releasePackWorkerLock(owner, fence);
    }
  })().finally(() => {
    inFlightPackGenerations.delete(packId);
  });

  inFlightPackGenerations.set(packId, run);
  return run;
}

/**
 * Claims and processes queued Evidence Pack jobs strictly one at a time via DistributedLock.
 */
export async function processPendingEvidencePackQueue(
  options: PackGenerationOptions & { maxJobs?: number } = {},
): Promise<{ processed: number; failed: number }> {
  const maxJobs = options.maxJobs ?? 5;
  let processed = 0;
  let failed = 0;
  for (let i = 0; i < maxJobs; i += 1) {
    const nextPending = await EvidencePack.findOne({ status: 'pending' })
      .sort({ createdAt: 1 })
      .select('packId')
      .lean();
    if (!nextPending) break;
    const res = await generateEvidencePackPdf(nextPending.packId, options);
    if (res.status === 'failed') {
      failed += 1;
    } else if (res.status === 'ready') {
      processed += 1;
    }
  }
  return { processed, failed };
}

async function executeEvidencePackPdfWithTimeout(
  packId: string,
  options: PackGenerationOptions = {},
): Promise<IEvidencePack> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PACK_TIMEOUT_MS;
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      executeEvidencePackPdf(packId, options),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Evidence pack generation timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to generate evidence pack';
    const updated = await EvidencePack.findOneAndUpdate(
      { packId },
      {
        $set: {
          status: 'failed',
          errorMessage: message,
        },
        $unset: { lockedUntil: 1 },
      },
      { new: true },
    );
    return updated ?? (await EvidencePack.findOne({ packId }).orFail());
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function executeEvidencePackPdf(
  packId: string,
  options: PackGenerationOptions = {},
): Promise<IEvidencePack> {
  const pack = await EvidencePack.findOne({ packId });
  if (!pack) throw notFound('EvidencePack');
  if (pack.status === 'ready') return pack;

  if (options.testDelayMs && options.testDelayMs > 0) {
    await new Promise((r) => setTimeout(r, options.testDelayMs));
  }

  try {
    const maxPhotos = options.maxPhotos ?? MAX_PACK_PHOTOS;
    const maxImageBytes = options.maxImageBytes ?? MAX_PACK_IMAGE_BYTES;
    const [po, org, shipments, disputes, rawEvents] = await Promise.all([
      PurchaseOrder.findOne({ _id: pack.poId, orgId: pack.orgId })
        .populate('supplierId', 'name')
        .lean(),
      Organization.findById(pack.orgId).select('name settings.currency settings.timezone').lean(),
      Shipment.find({ poId: pack.poId, orgId: pack.orgId, status: { $ne: 'Draft' } })
        .sort({ receivedAt: 1 })
        .lean(),
      Dispute.find({ poId: pack.poId, orgId: pack.orgId }).sort({ createdAt: 1 }).lean(),
      Event.collection.find({ chainId: pack.poId }).sort({ seq: 1 }).toArray(),
    ]);

    if (!po) throw notFound('PurchaseOrder');

    const shipmentIds = shipments.map((s) => s._id);
    const allEvidences =
      shipmentIds.length > 0
        ? await Evidence.find({
            orgId: pack.orgId,
            shipmentId: { $in: shipmentIds },
            voidedAt: { $exists: false },
          })
            .sort({ createdAt: 1 })
            .lean()
        : [];

    const filteredEvidences =
      pack.variant === 'shareable'
        ? allEvidences.filter((ev) => ev.shareWithSupplier !== false)
        : allEvidences;

    // Enforce caps on embedded photo count and cumulative image size
    const photoCandidates = filteredEvidences.filter((ev) => ev.type === 'photo' && !ev.erasedAt);
    if (photoCandidates.length > maxPhotos) {
      throw conflict(`Evidence pack photo cap exceeded (${photoCandidates.length} > ${maxPhotos})`);
    }
    const cumulativePhotoBytes = photoCandidates.reduce((s, e) => s + (e.sizeBytes ?? 0), 0);
    if (cumulativePhotoBytes > maxImageBytes) {
      throw conflict('Evidence pack cumulative photo size exceeds cap');
    }

    const evMap = new Map(allEvidences.map((e) => [e._id.toString(), e]));

    // Build role/variant-appropriate timeline
    const timelineLines: Array<{
      indexLabel: string;
      timestamp: string;
      actorLabel: string;
      summary: string;
      shortHash: string;
    }> = [];

    let viewerDisplayIdx = 1;
    for (const evt of rawEvents) {
      const evtType = String(evt.type);
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      const evId = typeof payload.evidenceId === 'string' ? payload.evidenceId : undefined;
      const evDoc = evId ? evMap.get(evId) : undefined;

      if (pack.variant === 'shareable') {
        if (!(evtType in EVENT_VISIBILITY_MAP)) continue;
        const vis = resolveEventVisibility({
          type: evtType,
          payload,
          evidenceShareWithSupplier: evDoc?.shareWithSupplier,
        });
        if (vis !== 'shared') continue;
      }

      const actorStr = String(evt.actor ?? '');
      const actorLabel =
        pack.variant === 'shareable'
          ? actorStr.startsWith('supplier:')
            ? 'Supplier'
            : actorStr.startsWith('system')
              ? 'ProofChain System'
              : 'Receiving team'
          : actorStr.startsWith('supplier:')
            ? 'Supplier'
            : actorStr.startsWith('system')
              ? 'ProofChain System'
              : 'Org Staff';

      timelineLines.push({
        indexLabel:
          pack.variant === 'shareable' ? `#${viewerDisplayIdx++}` : `seq #${String(evt.seq)}`,
        timestamp: String(evt.timestamp),
        actorLabel,
        summary: summarizeLedgerEvent(
          { type: evtType as never, payload },
          pack.variant === 'shareable' ? 'Supplier' : 'Manager',
        ),
        shortHash: String(evt.hash ?? '').slice(0, 12),
      });
    }

    const verifyUrl = `${env.CLIENT_URL.replace(/\/$/, '')}/verify/${pack.packId}`;
    const qrBuffer = await QRCode.toBuffer(verifyUrl, { width: 140, margin: 1 });

    const manifest: IEvidencePackManifestEntry[] = filteredEvidences.map((ev) => ({
      evidenceId: ev._id.toString(),
      filename: sanitizeFilenameForVariant(ev, pack.variant),
      sha256: ev.sha256,
      type: ev.type,
      status: ev.erasedAt ? 'erased' : 'present',
    }));

    const anchorSnapshot = await getAnchorSnapshotForPack(pack.orgId, pack.poId);
    const resolvedAnchorStatus = anchorSnapshot.status;

    const loadedImages = new Map<string, Buffer>();
    for (const ev of filteredEvidences) {
      if (isPdfEmbeddableImage(ev)) {
        const buf = await readStoredBufferForPdf(ev as unknown as IEvidence);
        if (buf && buf.length > 0) {
          loadedImages.set(ev._id.toString(), buf);
        }
      }
    }

    const currency = org?.settings?.currency ?? 'INR';
    const supName = (po.supplierId as { name?: string } | null)?.name ?? 'Supplier';

    const doc = await createPdfDocument({ margin: 48, size: 'A4', bufferPages: true });

    const uploadsRoot = getUploadsRoot();
    const packsDir = path.join(uploadsRoot, 'packs', pack.orgId.toString());
    await fsPromises.mkdir(packsDir, { recursive: true });
    const storageKey = `packs/${pack.orgId.toString()}/${pack.packId}.pdf`;
    const outputFilePath = path.join(uploadsRoot, storageKey);

    const hashStream = crypto.createHash('sha256');
    const writeStream = fs.createWriteStream(outputFilePath);

    const pdfWriteFinished = new Promise<string>((resolve, reject) => {
      doc.on('data', (c: Buffer) => {
        hashStream.update(c);
      });
      writeStream.on('finish', () => resolve(hashStream.digest('hex')));
      writeStream.on('error', reject);
      doc.on('error', reject);
      doc.pipe(writeStream);
    });

    if (!pack.integrityValid) {
      doc.on('pageAdded', () => {
        stampIntegrityFailedWatermark(doc);
        doc.y = 54;
      });
      stampIntegrityFailedWatermark(doc);
      doc.y = 54;
    }

    // Cover Page
    doc.fontSize(20).fillColor('#0f172a').text('ProofChain Evidence Pack');
    doc
      .fontSize(11)
      .fillColor('#4f46e5')
      .text(
        pack.variant === 'shareable'
          ? 'Variant: Shareable (Supplier-Safe Redacted Edition)'
          : 'Variant: Internal Audit (Complete Verification Edition)',
      );
    doc.moveDown(0.8);

    doc
      .fontSize(10)
      .fillColor('#1e293b')
      .text(`Pack ID: ${pack.packId}`)
      .text(`Purchase Order: ${po.poNumber}`)
      .text(`Supplier: ${supName}`)
      .text(`Organization: ${org?.name ?? 'ProofChain'}`)
      .text(`Generated At (UTC): ${pack.generatedAt.toISOString()}`)
      .text(
        `Ledger Chain Status at Generation: ${pack.integrityValid ? 'VALID' : 'INTEGRITY CHECK FAILED'}`,
      )
      .text(`Attested Chain Head: seq #${pack.attestedValidAtSeq} (${pack.attestedHeadHash})`);
    doc.moveDown(0.8);

    doc.image(qrBuffer, doc.x, doc.y, { width: 96, height: 96 });
    doc
      .fontSize(9)
      .fillColor('#475569')
      .text(`Public Verification URL:\n${verifyUrl}`, doc.x + 112, doc.y + 20, { width: 360 });
    doc.moveDown(6.5);

    // Shipments & Discrepancies
    doc.fontSize(14).fillColor('#0f172a').text('Deliveries & Discrepancies');
    doc.moveDown(0.4);
    for (const s of shipments) {
      doc
        .fontSize(10)
        .fillColor('#1e293b')
        .text(
          `Delivery ${s.deliveryNo} · Received ${s.receivedAt.toISOString()} · Final: ${s.isFinalDelivery ? 'Yes' : 'No'}`,
        );
      for (const li of s.lineItems) {
        doc
          .fontSize(9)
          .fillColor('#475569')
          .text(`  • ${li.sku}: Received ${li.receivedQty}, Damaged ${li.damagedQty ?? 0}`);
      }
    }
    doc.moveDown(0.6);

    for (const d of disputes) {
      const inclTax =
        d.financialImpactInclTax && d.financialImpactInclTax > 0
          ? d.financialImpactInclTax
          : d.financialImpact;
      doc
        .fontSize(10)
        .fillColor('#9f1239')
        .text(
          `Dispute (${d.status}) · Ex-Tax ${formatMinorUnitsEnIn(d.financialImpact, currency)} · Incl-Tax ${formatMinorUnitsEnIn(inclTax, currency)}`,
        );
    }

    // Evidence Manifest & Embedded Media
    doc.addPage();
    doc.fontSize(14).fillColor('#0f172a').text(`Evidence Manifest (${manifest.length} files)`);
    doc.moveDown(0.5);

    for (const ev of filteredEvidences) {
      const label = sanitizeFilenameForVariant(ev, pack.variant);
      doc.fontSize(10).fillColor('#0f172a').text(`${label} [${ev.type}]`);
      doc.fontSize(8.5).fillColor('#475569').text(`Original SHA-256: ${ev.sha256}`);

      if (pack.variant === 'internal') {
        if (ev.exif?.device || ev.exif?.gps) {
          doc
            .fontSize(8.5)
            .fillColor('#475569')
            .text(
              `EXIF: ${ev.exif.device ? `Device=${ev.exif.device} ` : ''}${
                ev.exif.gps ? `GPS=(${ev.exif.gps.lat}, ${ev.exif.gps.lng})` : ''
              }`,
            );
        }
        if ((ev.suspiciousFlags ?? []).length > 0) {
          doc
            .fontSize(8.5)
            .fillColor('#b45309')
            .text(`Flags: ${ev.suspiciousFlags.map((f) => f.code).join(', ')}`);
        }
      }

      const imgBuf = loadedImages.get(ev._id.toString());
      if (imgBuf) {
        try {
          if (doc.y > 580) doc.addPage();
          doc.image(imgBuf, { fit: [240, 150] });
          doc.moveDown(0.4);
        } catch {
          // Skip invalid binary buffers cleanly
        }
      }
      doc.moveDown(0.5);
      if (doc.y > 720) doc.addPage();
    }

    // Timeline section
    doc.addPage();
    doc.fontSize(14).fillColor('#0f172a').text('Audit Ledger Timeline');
    doc.moveDown(0.5);
    for (const line of timelineLines) {
      doc
        .fontSize(9)
        .fillColor('#0f172a')
        .text(`${line.indexLabel} · ${line.actorLabel} · ${line.timestamp}`);
      doc.fontSize(9).fillColor('#334155').text(`  ${line.summary} (hash:${line.shortHash})`);
      doc.moveDown(0.35);
      if (doc.y > 740) doc.addPage();
    }

    // Embedded manifest.json summary section
    doc.addPage();
    doc.fontSize(14).fillColor('#0f172a').text('manifest.json');
    doc.moveDown(0.4);
    doc
      .fontSize(8)
      .fillColor('#334155')
      .text(
        JSON.stringify(
          {
            packId: pack.packId,
            variant: pack.variant,
            generatedAt: pack.generatedAt.toISOString(),
            attestedValidAtSeq: pack.attestedValidAtSeq,
            attestedHeadHash: pack.attestedHeadHash,
            integrityValid: pack.integrityValid,
            files: manifest,
            anchorAttestation: anchorSnapshot,
          },
          null,
          2,
        ),
      );

    doc.end();

    const packSha256 = await pdfWriteFinished;

    const updated = await EvidencePack.findOneAndUpdate(
      { _id: pack._id },
      {
        $set: {
          status: 'ready',
          packSha256,
          storageKey,
          manifest,
          anchorStatus: resolvedAnchorStatus,
          anchorAttestation: anchorSnapshot,
        },
        $unset: { lockedUntil: 1 },
      },
      { new: true },
    );

    await appendEvent({
      orgId: pack.orgId,
      chainId: pack.poId,
      intentId: `pack-gen-${pack.packId}`,
      type: 'PACK_GENERATED',
      actor: pack.createdBy?.toString() ?? 'system:evidence-pack',
      payload: {
        packId: pack.packId,
        variant: pack.variant,
        packSha256,
        attestedValidAtSeq: pack.attestedValidAtSeq,
        attestedHeadHash: pack.attestedHeadHash,
        integrityValid: pack.integrityValid,
      },
    });

    return updated ?? pack;
  } catch (err) {
    const failed = await EvidencePack.findOneAndUpdate(
      { _id: pack._id },
      {
        $set: {
          status: 'failed',
          errorMessage: err instanceof Error ? err.message : 'Failed to generate evidence pack',
        },
        $unset: { lockedUntil: 1 },
      },
      { new: true },
    );
    return failed ?? pack;
  }
}

export async function listPoEvidencePacks(orgId: string, poId: string) {
  const po = await PurchaseOrder.findOne({ _id: poId, orgId }).select('_id').lean();
  if (!po) throw notFound('PurchaseOrder');
  const packs = await EvidencePack.find({ orgId, poId }).sort({ generatedAt: -1 }).limit(20).lean();
  return packs.map((p) => ({
    packId: p.packId,
    variant: p.variant,
    integrityValid: p.integrityValid,
    status: p.status,
    packSha256: p.packSha256 ?? null,
    attestedValidAtSeq: p.attestedValidAtSeq,
    attestedHeadHash: p.attestedHeadHash,
    anchorStatus:
      p.anchorStatus ??
      ((p.anchorAttestation as { batch?: unknown; leaf?: unknown } | null)?.batch &&
      (p.anchorAttestation as { batch?: unknown; leaf?: unknown } | null)?.leaf
        ? 'anchored'
        : 'unanchored'),
    manifestCount: (p.manifest ?? []).length,
    generatedAt: p.generatedAt.toISOString(),
    errorMessage: p.errorMessage ?? null,
  }));
}

export async function getEvidencePackStatus(orgId: string, poId: string, packId: string) {
  const pack = await EvidencePack.findOne({ orgId, poId, packId }).lean();
  if (!pack) throw notFound('EvidencePack');
  return {
    packId: pack.packId,
    variant: pack.variant,
    integrityValid: pack.integrityValid,
    status: pack.status,
    packSha256: pack.packSha256 ?? null,
    attestedValidAtSeq: pack.attestedValidAtSeq,
    attestedHeadHash: pack.attestedHeadHash,
    anchorStatus:
      pack.anchorStatus ??
      ((pack.anchorAttestation as { batch?: unknown; leaf?: unknown } | null)?.batch &&
      (pack.anchorAttestation as { batch?: unknown; leaf?: unknown } | null)?.leaf
        ? 'anchored'
        : 'unanchored'),
    manifest: pack.manifest,
    anchorAttestation: pack.anchorAttestation ?? null,
    generatedAt: pack.generatedAt.toISOString(),
    errorMessage: pack.errorMessage ?? null,
  };
}

export async function refreshEvidencePackAnchorProof(params: {
  orgId: string;
  poId: string;
  packId: string;
  actorId: string;
}) {
  const pack = await EvidencePack.findOne({
    orgId: params.orgId,
    poId: params.poId,
    packId: params.packId,
  });
  if (!pack) throw notFound('EvidencePack');

  const snapshot = await getAnchorSnapshotForPack(pack.orgId, pack.poId);
  pack.anchorStatus = snapshot.status;
  pack.anchorAttestation = snapshot as unknown as Record<string, unknown>;
  await pack.save();

  await appendEvent({
    orgId: pack.orgId,
    chainId: pack.poId,
    intentId: `pack-anchor-refresh-${pack.packId}-${Date.now()}`,
    type: 'PACK_ANCHOR_REFRESHED',
    actor: params.actorId,
    payload: {
      packId: pack.packId,
      anchorStatus: snapshot.status,
      batchEpoch: snapshot.batch?.epoch ?? null,
      batchRoot: snapshot.batch?.root ?? null,
    },
  });

  return {
    packId: pack.packId,
    anchorStatus: snapshot.status,
    anchorAttestation: snapshot,
  };
}

export async function getEvidencePackPdfBuffer(orgId: string, poId: string, packId: string) {
  const pack = await EvidencePack.findOne({ orgId, poId, packId }).lean();
  if (!pack) throw notFound('EvidencePack');
  if (pack.status !== 'ready' || !pack.storageKey) {
    throw conflict('Evidence pack is not ready for download yet');
  }
  const absPath = path.join(getUploadsRoot(), pack.storageKey);
  if (!fs.existsSync(absPath)) {
    throw notFound('EvidencePackFile');
  }
  const buffer = await fsPromises.readFile(absPath);
  return { pack, buffer };
}

async function readStoredOriginalBuffer(ev: IEvidence): Promise<Buffer | null> {
  if (ev.erasedAt) {
    return null;
  }
  if (ev.storageKey) {
    const absPath = path.join(getUploadsRoot(), ev.storageKey);
    if (fs.existsSync(absPath)) {
      return fsPromises.readFile(absPath);
    }
  }
  if (ev.cloudinaryPublicId && isCloudinaryConfigured) {
    try {
      const signedUrl = cloudinary.url(ev.cloudinaryPublicId, {
        type: 'authenticated',
        sign_url: true,
        expires_at: Math.floor(Date.now() / 1000) + 120,
        secure: true,
      });
      const resp = await fetch(signedUrl);
      if (resp.ok) {
        return Buffer.from(await resp.arrayBuffer());
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function getEvidencePackBundleZip(orgId: string, poId: string, packId: string) {
  const pack = await EvidencePack.findOne({ orgId, poId, packId }).lean();
  if (!pack) throw notFound('EvidencePack');
  if (pack.status !== 'ready' || !pack.storageKey) {
    throw conflict('Evidence pack is not ready for download yet');
  }

  const pdfPath = path.join(getUploadsRoot(), pack.storageKey);
  if (!fs.existsSync(pdfPath)) {
    throw notFound('EvidencePackFile');
  }
  const pdfBuffer = await fsPromises.readFile(pdfPath);

  const manifestEntries = pack.manifest ?? [];
  const evIds = manifestEntries.map((m) => m.evidenceId);
  const evidences = await Evidence.find({ _id: { $in: evIds }, orgId }).lean();
  const evById = new Map(evidences.map((e) => [e._id.toString(), e]));

  const manifestPayload = {
    packId: pack.packId,
    variant: pack.variant,
    generatedAt: pack.generatedAt.toISOString(),
    attestedValidAtSeq: pack.attestedValidAtSeq,
    attestedHeadHash: pack.attestedHeadHash,
    integrityValid: pack.integrityValid,
    files: manifestEntries,
    anchorAttestation: pack.anchorAttestation ?? null,
  };

  const zipEntries: Array<{ name: string; data: Buffer }> = [
    {
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify(manifestPayload, null, 2), 'utf8'),
    },
    {
      name: `proofchain-pack-${pack.variant}-${pack.packId}.pdf`,
      data: pdfBuffer,
    },
  ];

  const usedNames = new Set<string>(zipEntries.map((e) => e.name));
  for (const entry of manifestEntries) {
    if (entry.status === 'erased') continue;
    const ev = evById.get(entry.evidenceId);
    if (!ev) continue;
    const buf = await readStoredOriginalBuffer(ev as unknown as IEvidence);
    if (!buf) continue;
    const entryName = usedNames.has(entry.filename)
      ? `${entry.evidenceId}-${entry.filename}`
      : entry.filename;
    usedNames.add(entryName);
    zipEntries.push({ name: entryName, data: buf });
  }

  return {
    pack,
    zipBuffer: buildStoredZipBuffer(zipEntries),
  };
}

export async function getEvidencePackFileStream(orgId: string, poId: string, packId: string) {
  const pack = await EvidencePack.findOne({ orgId, poId, packId }).lean();
  if (!pack) throw notFound('EvidencePack');
  if (pack.status !== 'ready' || !pack.storageKey) {
    throw conflict('Evidence pack is not ready for download yet');
  }
  const absPath = path.join(getUploadsRoot(), pack.storageKey);
  if (!fs.existsSync(absPath)) {
    throw notFound('EvidencePackFile');
  }
  return { pack, absPath, stream: fs.createReadStream(absPath) };
}
