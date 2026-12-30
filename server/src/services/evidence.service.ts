import { execFile } from 'child_process';
import crypto from 'crypto';
import exifr from 'exifr';
import fs from 'fs';
import fsPromises from 'fs/promises';
import mongoose from 'mongoose';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { cloudinary, isCloudinaryConfigured } from '../config/cloudinary';
import {
  Evidence,
  PurchaseOrder,
  Shipment,
  type EvidenceSeverity,
  type EvidenceType,
  type IEvidence,
  type IEvidenceExif,
  type ISuspiciousFlag,
} from '../models';
import { AppError, badRequest, conflict, forbidden, notFound } from '../utils/AppError';
import { canonicalJson, sha256 } from '../utils/crypto';
import { detectMagicBytes, isHeicOrHeif, isPngBuffer } from '../utils/magicBytes';
import { getUploadsRoot } from '../utils/uploadsPath';
import { invalidateOrgAnalyticsCache } from './analyticsCache.service';
import { appendEvent } from './ledger.service';
import { createExternalParty, createMutableNote, ensureUserParty } from './party.service';

const execFileAsync = promisify(execFile);

export const DELIVERY_WINDOW_BEFORE_MS = 24 * 60 * 60 * 1000;
export const DELIVERY_WINDOW_AFTER_MS = 48 * 60 * 60 * 1000;
export const FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const EXIF_PRECISION_GRACE_MS = 2000;
/** +/-14h tolerance applied when EXIF DateTimeOriginal lacks an OffsetTime tag */
export const UNKNOWN_TZ_TOLERANCE_MS = 14 * 60 * 60 * 1000;
export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

// Minimal valid 1x1 JPEG used as fallback preview if sips cannot decode a synthetic HEIC test stub
const FALLBACK_PREVIEW_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

function computeHighestSeverity(flags: ISuspiciousFlag[]): EvidenceSeverity {
  if (flags.some((f) => f.severity === 'critical')) return 'critical';
  if (flags.some((f) => f.severity === 'warning')) return 'warning';
  return 'info';
}

function parseExifOffsetMinutes(offsetStr: unknown): number | null {
  if (typeof offsetStr !== 'string') return null;
  const trimmed = offsetStr.trim();
  if (trimmed === 'Z' || trimmed === 'UTC') return 0;
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2]);
  const mins = Number(match[3]);
  if (hours > 14 || mins > 59) return null;
  return sign * (hours * 60 + mins);
}

async function storeBuffer(params: {
  buffer: Buffer;
  orgId: string;
  shipmentId: string;
  ext: string;
}): Promise<{ storageKey?: string; cloudinaryPublicId?: string }> {
  if (isCloudinaryConfigured) {
    const uploadResult = await new Promise<{ public_id: string }>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: `proofchain/${params.orgId}/${params.shipmentId}`,
          resource_type: 'auto',
          type: 'authenticated',
        },
        (error, result) => {
          if (error || !result) return reject(error ?? new Error('Cloudinary upload failed'));
          resolve({ public_id: result.public_id });
        },
      );
      stream.end(params.buffer);
    });
    return { cloudinaryPublicId: uploadResult.public_id };
  }

  // Local fallback: private uploads folder (NOT served statically), random UUID filename
  const uploadsDir = path.join(getUploadsRoot(), params.orgId);
  await fsPromises.mkdir(uploadsDir, { recursive: true });
  const randomName = `${crypto.randomUUID()}${params.ext}`;
  const storageKey = `${params.orgId}/${randomName}`;
  await fsPromises.writeFile(path.join(uploadsDir, randomName), params.buffer);
  return { storageKey };
}

async function generateHeicJpegPreview(heicBuffer: Buffer): Promise<Buffer> {
  if (fs.existsSync('/usr/bin/sips')) {
    const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'pc-heic-'));
    const inPath = path.join(tmpDir, 'input.heic');
    const outPath = path.join(tmpDir, 'preview.jpg');
    try {
      await fsPromises.writeFile(inPath, heicBuffer);
      await execFileAsync('/usr/bin/sips', ['-s', 'format', 'jpeg', inPath, '--out', outPath], {
        timeout: 5000,
      });
      return await fsPromises.readFile(outPath);
    } catch {
      return FALLBACK_PREVIEW_JPEG;
    } finally {
      await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return FALLBACK_PREVIEW_JPEG;
}

export async function deleteStoredEvidenceFiles(
  evidences: ReadonlyArray<
    Pick<
      IEvidence,
      'storageKey' | 'previewStorageKey' | 'cloudinaryPublicId' | 'previewCloudinaryPublicId'
    >
  >,
): Promise<void> {
  for (const ev of evidences) {
    for (const key of [ev.storageKey, ev.previewStorageKey]) {
      if (key) {
        const fullPath = path.join(getUploadsRoot(), key);
        await fsPromises.rm(fullPath, { force: true }).catch(() => undefined);
      }
    }
    if (isCloudinaryConfigured) {
      for (const pubId of [ev.cloudinaryPublicId, ev.previewCloudinaryPublicId]) {
        if (pubId) {
          await cloudinary.uploader
            .destroy(pubId, { type: 'authenticated', invalidate: true })
            .catch(() => undefined);
        }
      }
    }
  }
}

async function extractExifMetadata(
  buffer: Buffer,
  mimeType: string,
): Promise<IEvidenceExif | undefined> {
  if (mimeType === 'application/pdf') return undefined;
  try {
    const parsed = await exifr.parse(buffer, {
      gps: true,
      pick: [
        'DateTimeOriginal',
        'OffsetTimeOriginal',
        'CreateDate',
        'OffsetTimeDigitized',
        'ModifyDate',
        'OffsetTime',
        'Make',
        'Model',
        'latitude',
        'longitude',
      ],
    });
    if (!parsed || typeof parsed !== 'object') return undefined;

    const rawDate = parsed.DateTimeOriginal ?? parsed.CreateDate ?? parsed.ModifyDate;
    const rawOffset =
      parsed.DateTimeOriginal !== undefined
        ? parsed.OffsetTimeOriginal
        : parsed.CreateDate !== undefined
          ? parsed.OffsetTimeDigitized
          : parsed.OffsetTime;

    let takenAt: Date | undefined;
    let tzKnown = false;

    if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
      // exifr constructs Date in host local wall-clock time; read wall-clock components
      const utcNominal = Date.UTC(
        rawDate.getFullYear(),
        rawDate.getMonth(),
        rawDate.getDate(),
        rawDate.getHours(),
        rawDate.getMinutes(),
        rawDate.getSeconds(),
        rawDate.getMilliseconds(),
      );
      const offsetMins = parseExifOffsetMinutes(rawOffset);
      if (offsetMins !== null) {
        takenAt = new Date(utcNominal - offsetMins * 60 * 1000);
        tzKnown = true;
      } else {
        takenAt = new Date(utcNominal);
        tzKnown = false;
      }
    } else if (typeof rawDate === 'string' && !Number.isNaN(Date.parse(rawDate))) {
      takenAt = new Date(rawDate);
      tzKnown = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawDate.trim());
    }

    const gps =
      typeof parsed.latitude === 'number' &&
      typeof parsed.longitude === 'number' &&
      !Number.isNaN(parsed.latitude) &&
      !Number.isNaN(parsed.longitude)
        ? { lat: parsed.latitude, lng: parsed.longitude }
        : undefined;

    const deviceParts = [parsed.Make, parsed.Model]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim());
    const device = deviceParts.length > 0 ? deviceParts.join(' ') : undefined;

    if (!takenAt && !gps && !device) return undefined;
    return {
      ...(takenAt ? { takenAt, tzKnown } : {}),
      ...(gps ? { gps } : {}),
      ...(device ? { device } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Evaluates evidence integrity rules (strictly scoped to `orgId`).
 *
 * Explicit `OUTSIDE_DELIVERY_WINDOW` definition:
 * Base window is `[max(po.createdAt - 2s, min(shipment.receivedAt, po.expectedDeliveryDate) - 24h),
 * max(shipment.receivedAt, po.expectedDeliveryDate) + 48h]`.
 * When `exif.tzKnown === false` (no OffsetTimeOriginal in EXIF), a +/-14h timezone-unknown
 * tolerance is applied to `TAKEN_BEFORE_PO`, `TAKEN_IN_FUTURE`, and `OUTSIDE_DELIVERY_WINDOW`.
 */
export async function evaluateEvidenceIntegrity(params: {
  orgId: string;
  shipmentId: mongoose.Types.ObjectId;
  receivedAt: Date;
  poCreatedAt: Date;
  poExpectedDeliveryDate: Date;
  type: EvidenceType;
  fileHash: string;
  exif?: IEvidenceExif;
  now?: Date;
}): Promise<{ suspiciousFlags: ISuspiciousFlag[]; severity: EvidenceSeverity }> {
  const suspiciousFlags: ISuspiciousFlag[] = [];
  const now = params.now ?? new Date();

  // 1. Cross-shipment duplicate hash check strictly scoped to the SAME orgId
  const duplicateOther = await Evidence.findOne({
    orgId: params.orgId,
    sha256: params.fileHash,
    shipmentId: { $ne: params.shipmentId },
  })
    .select('shipmentId')
    .lean();

  if (duplicateOther) {
    suspiciousFlags.push({
      code: 'DUPLICATE_HASH_OTHER_SHIPMENT',
      message: `Identical file hash already exists on shipment ${duplicateOther.shipmentId.toString()}`,
      severity: 'critical',
    });
  }

  // 2. EXIF & timestamp checks apply ONLY to `photo` evidence (never PDFs/invoices/documents/signatures)
  if (params.type === 'photo') {
    const takenAt = params.exif?.takenAt;
    if (!takenAt) {
      suspiciousFlags.push({
        code: 'MISSING_EXIF',
        message: 'Photo is missing embedded EXIF capture timestamp metadata',
        severity: 'warning',
      });
    } else {
      const takenMs = takenAt.getTime();
      const tzKnown = params.exif?.tzKnown ?? false;
      const tzTolerance = tzKnown ? 0 : UNKNOWN_TZ_TOLERANCE_MS;
      const poCreatedMs = params.poCreatedAt.getTime();
      const futureLimitMs = now.getTime() + FUTURE_CLOCK_SKEW_MS + tzTolerance;

      if (takenMs < poCreatedMs - EXIF_PRECISION_GRACE_MS - tzTolerance) {
        suspiciousFlags.push({
          code: 'TAKEN_BEFORE_PO',
          message: `Photo was captured (${takenAt.toISOString()}) before Purchase Order creation (${params.poCreatedAt.toISOString()})`,
          severity: 'critical',
        });
      } else if (takenMs > futureLimitMs) {
        suspiciousFlags.push({
          code: 'TAKEN_IN_FUTURE',
          message: `Photo capture timestamp (${takenAt.toISOString()}) is in the future relative to server time`,
          severity: 'critical',
        });
      } else {
        const anchorEarly = Math.min(
          params.receivedAt.getTime(),
          params.poExpectedDeliveryDate.getTime(),
        );
        const anchorLate = Math.max(
          params.receivedAt.getTime(),
          params.poExpectedDeliveryDate.getTime(),
        );
        const windowStart = Math.max(
          poCreatedMs - EXIF_PRECISION_GRACE_MS - tzTolerance,
          anchorEarly - DELIVERY_WINDOW_BEFORE_MS - tzTolerance,
        );
        const windowEnd = anchorLate + DELIVERY_WINDOW_AFTER_MS + tzTolerance;

        if (takenMs < windowStart || takenMs > windowEnd) {
          suspiciousFlags.push({
            code: 'OUTSIDE_DELIVERY_WINDOW',
            message: `Photo capture timestamp (${takenAt.toISOString()}) falls outside the receiving window (${new Date(windowStart).toISOString()} to ${new Date(windowEnd).toISOString()})`,
            severity: 'warning',
          });
        }
      }
    }
  }

  return {
    suspiciousFlags,
    severity: computeHighestSeverity(suspiciousFlags),
  };
}

export async function attachEvidence(
  orgId: string,
  userId: string,
  input: {
    shipmentId: string;
    type: EvidenceType;
    sku?: string;
    takenAt?: Date;
    lat?: number;
    lng?: number;
    externalUrl?: string;
    shareWithSupplier?: boolean;
    uploadedByRole?: string;
    file?: Express.Multer.File;
  },
) {
  const shipment = await Shipment.findOne({ _id: input.shipmentId, orgId });
  if (!shipment) {
    throw notFound('Shipment');
  }

  const po = await PurchaseOrder.findOne({ _id: shipment.poId, orgId }).lean();
  if (!po) {
    throw notFound('PurchaseOrder');
  }

  if (!input.file && !input.externalUrl) {
    throw badRequest('Either an uploaded file or externalUrl is required');
  }

  const evidenceId = new mongoose.Types.ObjectId();
  let url = input.externalUrl ?? '';
  let storageKey: string | undefined;
  let cloudinaryPublicId: string | undefined;
  let previewUrl: string | undefined;
  let previewStorageKey: string | undefined;
  let previewCloudinaryPublicId: string | undefined;
  let fileHash = '';
  let filename = 'external-document';
  let mimeType = 'application/octet-stream';
  let sizeBytes = 0;
  let extractedExif: IEvidenceExif | undefined;

  if (input.file) {
    // 1. Compute SHA-256 on raw original buffer BEFORE any conversion or upload
    fileHash = sha256(input.file.buffer);

    // 2. Validate binary contents via magic bytes
    const detected = detectMagicBytes(input.file.buffer);
    if (!detected) {
      throw badRequest(
        'Unsupported or unsafe file format. Magic-byte check allows JPEG, PNG, WEBP, HEIC/HEIF, and PDF only.',
      );
    }

    mimeType = detected.mimeType;
    filename = input.file.originalname;
    sizeBytes = input.file.size;

    // 3. Extract EXIF metadata from original buffer
    extractedExif = await extractExifMetadata(input.file.buffer, detected.mimeType);

    // Same-hash active re-upload within the SAME shipment returns a dedupe notice (voided files do NOT block re-upload)
    const sameShipmentDuplicate = await Evidence.findOne({
      orgId,
      shipmentId: shipment._id,
      sha256: fileHash,
      voidedAt: { $exists: false },
    }).lean();

    if (sameShipmentDuplicate) {
      return {
        ...sameShipmentDuplicate,
        dedupeNotice: 'Identical file already uploaded to this shipment (deduplicated)',
        deduplicated: true,
      };
    }

    const stored = await storeBuffer({
      buffer: input.file.buffer,
      orgId,
      shipmentId: shipment._id.toString(),
      ext: detected.ext,
    });
    storageKey = stored.storageKey;
    cloudinaryPublicId = stored.cloudinaryPublicId;
    url = `/api/v1/evidence/${evidenceId.toString()}/file`;

    // Generate JPEG preview for HEIC/HEIF display without altering raw original file/hash
    if (isHeicOrHeif(detected.mimeType)) {
      const previewBuffer = await generateHeicJpegPreview(input.file.buffer);
      const previewStored = await storeBuffer({
        buffer: previewBuffer,
        orgId,
        shipmentId: shipment._id.toString(),
        ext: '.jpg',
      });
      previewStorageKey = previewStored.storageKey;
      previewCloudinaryPublicId = previewStored.cloudinaryPublicId;
      previewUrl = `/api/v1/evidence/${evidenceId.toString()}/file?variant=preview`;
    }
  } else {
    fileHash = sha256(url);
    const sameShipmentDuplicate = await Evidence.findOne({
      orgId,
      shipmentId: shipment._id,
      sha256: fileHash,
    }).lean();

    if (sameShipmentDuplicate) {
      return {
        ...sameShipmentDuplicate,
        dedupeNotice: 'Identical evidence URL already recorded on this shipment (deduplicated)',
        deduplicated: true,
      };
    }
  }

  const mergedExif: IEvidenceExif | undefined =
    extractedExif || input.takenAt || (input.lat !== undefined && input.lng !== undefined)
      ? {
          ...(extractedExif ?? {}),
          ...(input.takenAt && !extractedExif?.takenAt
            ? { takenAt: input.takenAt, tzKnown: true }
            : {}),
          ...(input.lat !== undefined && input.lng !== undefined && !extractedExif?.gps
            ? { gps: { lat: input.lat, lng: input.lng } }
            : {}),
        }
      : undefined;

  const integrity = await evaluateEvidenceIntegrity({
    orgId,
    shipmentId: shipment._id,
    receivedAt: shipment.receivedAt,
    poCreatedAt: po.createdAt,
    poExpectedDeliveryDate: po.expectedDeliveryDate,
    type: input.type,
    fileHash,
    exif: extractedExif ?? mergedExif,
  });

  const evidence = await Evidence.create({
    _id: evidenceId,
    orgId,
    shipmentId: shipment._id,
    type: input.type,
    ...(input.sku ? { sku: input.sku } : {}),
    url,
    ...(storageKey ? { storageKey } : {}),
    ...(previewUrl ? { previewUrl } : {}),
    ...(previewStorageKey ? { previewStorageKey } : {}),
    ...(previewCloudinaryPublicId ? { previewCloudinaryPublicId } : {}),
    sha256: fileHash,
    exif: mergedExif,
    suspiciousFlags: integrity.suspiciousFlags,
    severity: integrity.severity,
    shareWithSupplier: input.shareWithSupplier ?? true,
    ...(input.uploadedByRole ? { uploadedByRole: input.uploadedByRole } : {}),
    ...(mongoose.isValidObjectId(userId) ? { uploadedBy: userId } : {}),
    uploadedByActor: userId,
    filename,
    mimeType,
    sizeBytes,
    cloudinaryPublicId,
  });

  await appendEvent({
    orgId,
    chainId: shipment.poId,
    shipmentId: shipment._id,
    type: 'EVIDENCE_UPLOADED',
    actor: userId,
    payload: {
      evidenceId: evidence._id.toString(),
      type: evidence.type,
      sku: evidence.sku ?? null,
      sha256: evidence.sha256,
      mimeType: evidence.mimeType,
      url: evidence.url,
      severity: evidence.severity,
      suspiciousFlags: evidence.suspiciousFlags.map((f) => f.code),
      hasExif: Boolean(mergedExif),
    },
  });

  await invalidateOrgAnalyticsCache(orgId);

  return evidence;
}

export async function revalidateShipmentEvidence(params: {
  orgId: string;
  shipmentId: mongoose.Types.ObjectId;
  receivedAt: Date;
  poCreatedAt: Date;
  poExpectedDeliveryDate: Date;
  actorId: string;
}): Promise<void> {
  const evidences = await Evidence.find({
    orgId: params.orgId,
    shipmentId: params.shipmentId,
    voidedAt: { $exists: false },
  });
  for (const ev of evidences) {
    const updated = await evaluateEvidenceIntegrity({
      orgId: params.orgId,
      shipmentId: params.shipmentId,
      receivedAt: params.receivedAt,
      poCreatedAt: params.poCreatedAt,
      poExpectedDeliveryDate: params.poExpectedDeliveryDate,
      type: ev.type,
      fileHash: ev.sha256,
      exif: ev.exif,
    });

    const prevCodes = ev.suspiciousFlags
      .map((f) => f.code)
      .sort()
      .join(',');
    const nextCodes = updated.suspiciousFlags
      .map((f) => f.code)
      .sort()
      .join(',');
    if (prevCodes !== nextCodes || ev.severity !== updated.severity) {
      ev.suspiciousFlags = updated.suspiciousFlags;
      ev.severity = updated.severity;
      await ev.save();

      await appendEvent({
        orgId: params.orgId,
        chainId: (await Shipment.findById(params.shipmentId).select('poId').lean())!.poId,
        shipmentId: params.shipmentId,
        type: 'EVIDENCE_REVALIDATED',
        actor: params.actorId,
        payload: {
          evidenceId: ev._id.toString(),
          receivedAt: params.receivedAt.toISOString(),
          severity: updated.severity,
          suspiciousFlags: updated.suspiciousFlags.map((f) => f.code),
        },
      });
    }
  }
}

export interface SignatureCountSnapshotInput {
  poId: string;
  deliveryNo?: string;
  lineItems: Array<{ sku: string; receivedQty: number; damagedQty: number }>;
}

async function voidSupersededDraftSignatures(
  orgId: string,
  shipment: { _id: mongoose.Types.ObjectId; poId: mongoose.Types.ObjectId; status: string },
  role: 'receiver' | 'driver',
  userId: string,
) {
  if (shipment.status !== 'Draft') return;
  const priors = await Evidence.find({
    orgId,
    shipmentId: shipment._id,
    type: 'signature',
    signatureRole: role,
    voidedAt: { $exists: false },
  });
  for (const prev of priors) {
    prev.voidedAt = new Date();
    prev.voidedBy = userId;
    prev.voidReason = 'Superseded by updated signature';
    await prev.save();
    await appendEvent({
      orgId,
      chainId: shipment.poId,
      shipmentId: shipment._id,
      type: 'EVIDENCE_VOIDED',
      actor: userId,
      payload: {
        evidenceId: prev._id.toString(),
        sha256: prev.sha256,
        filename: prev.filename,
        reason: prev.voidReason,
        voidedAt: prev.voidedAt.toISOString(),
      },
    });
  }
}

export function buildCountAttestation(snapshot?: SignatureCountSnapshotInput) {
  if (!snapshot) return { countAttestation: undefined, countAttestationHash: undefined };
  const normalizedLines = [...snapshot.lineItems]
    .map((li) => ({
      sku: li.sku.toUpperCase(),
      receivedQty: li.receivedQty,
      damagedQty: li.damagedQty,
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku));
  // Canonical payload intentionally excludes deliveryNo (entered in Step 6 after Step 5 signing)
  // so that count attestation validates strictly against physical received & damaged quantities.
  const canonicalPayload = {
    poId: snapshot.poId,
    totalReceived: normalizedLines.reduce((s, li) => s + li.receivedQty, 0),
    totalDamaged: normalizedLines.reduce((s, li) => s + li.damagedQty, 0),
    lineItems: normalizedLines,
  };
  return {
    countAttestation: canonicalPayload,
    countAttestationHash: sha256(canonicalJson(canonicalPayload)),
  };
}

export async function attachSignature(
  orgId: string,
  userId: string,
  input: {
    shipmentId: string;
    role: 'receiver' | 'driver';
    signerName?: string;
    imageBase64: string;
    countSnapshot?: SignatureCountSnapshotInput;
  },
) {
  const shipment = await Shipment.findOne({ _id: input.shipmentId, orgId });
  if (!shipment) {
    throw notFound('Shipment');
  }

  const trimmed = input.imageBase64.trim();
  if (/^data:image\/svg\+xml/i.test(trimmed)) {
    throw badRequest('SVG signatures are rejected for security reasons; PNG base64 is required');
  }

  let base64Body = trimmed;
  const dataUriMatch = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
  if (dataUriMatch) {
    const declaredMime = dataUriMatch[1]!.toLowerCase();
    if (declaredMime !== 'image/png') {
      throw badRequest('Signatures must be PNG images (image/png)');
    }
    base64Body = dataUriMatch[2]!;
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_SIGNATURE_BYTES) {
    throw badRequest('Invalid signature payload size');
  }

  if (!isPngBuffer(buffer)) {
    throw badRequest('Signature payload failed PNG magic-byte verification');
  }

  await voidSupersededDraftSignatures(orgId, shipment, input.role, userId);

  const evidenceId = new mongoose.Types.ObjectId();
  const fileHash = sha256(buffer);
  const { countAttestation, countAttestationHash } = buildCountAttestation(input.countSnapshot);
  const stored = await storeBuffer({
    buffer,
    orgId,
    shipmentId: shipment._id.toString(),
    ext: '.png',
  });
  const url = `/api/v1/evidence/${evidenceId.toString()}/file`;

  const evidence = await Evidence.create({
    _id: evidenceId,
    orgId,
    shipmentId: shipment._id,
    type: 'signature',
    signatureRole: input.role,
    signatureStatus: 'signed',
    signerName: input.signerName,
    ...(countAttestationHash ? { countAttestationHash, countAttestation } : {}),
    url,
    ...(stored.storageKey ? { storageKey: stored.storageKey } : {}),
    sha256: fileHash,
    suspiciousFlags: [],
    severity: 'info',
    ...(mongoose.isValidObjectId(userId) ? { uploadedBy: userId } : {}),
    uploadedByActor: userId,
    filename: `${input.role}-signature.png`,
    mimeType: 'image/png',
    sizeBytes: buffer.length,
    cloudinaryPublicId: stored.cloudinaryPublicId,
  });

  const signerParty = input.signerName?.trim()
    ? await createExternalParty({
        orgId,
        kind: input.role === 'driver' ? 'driver' : 'receiver',
        name: input.signerName.trim(),
      })
    : null;

  await appendEvent({
    orgId,
    chainId: shipment.poId,
    shipmentId: shipment._id,
    type: 'EVIDENCE_UPLOADED',
    actor: userId,
    payload: {
      evidenceId: evidence._id.toString(),
      type: 'signature',
      signatureRole: input.role,
      ...(signerParty ? { signerPartyId: signerParty._id.toString() } : {}),
      sha256: fileHash,
      countAttestationHash: countAttestationHash ?? null,
      countAttestation: countAttestation ?? null,
      url,
    },
  });

  return evidence;
}

export async function refuseDriverSignature(
  orgId: string,
  userId: string,
  input: {
    shipmentId: string;
    status?: 'refused' | 'absent';
    refusalReason: string;
    driverName?: string;
    countSnapshot?: SignatureCountSnapshotInput;
  },
) {
  const shipment = await Shipment.findOne({ _id: input.shipmentId, orgId });
  if (!shipment) {
    throw notFound('Shipment');
  }

  const driverStatus = input.status ?? 'refused';
  await voidSupersededDraftSignatures(orgId, shipment, 'driver', userId);
  const { countAttestation, countAttestationHash } = buildCountAttestation(input.countSnapshot);
  const attestationPayload = canonicalJson({
    shipmentId: shipment._id.toString(),
    role: 'driver',
    driverStatus,
    refused: true,
    refusalReason: input.refusalReason,
    driverName: input.driverName ?? null,
    countAttestationHash: countAttestationHash ?? null,
  });
  const recordHash = countAttestationHash ?? sha256(attestationPayload);
  const evidenceId = new mongoose.Types.ObjectId();

  const evidence = await Evidence.create({
    _id: evidenceId,
    orgId,
    shipmentId: shipment._id,
    type: 'signature',
    signatureRole: 'driver',
    signatureStatus: driverStatus,
    signerName:
      input.driverName ||
      (driverStatus === 'absent' ? 'Driver (Absent / Unavailable)' : 'Driver (Refused to Sign)'),
    signatureRefused: true,
    refusalReason: input.refusalReason,
    ...(countAttestationHash ? { countAttestationHash, countAttestation } : {}),
    url: `/api/v1/evidence/${evidenceId.toString()}/file`,
    sha256: recordHash,
    suspiciousFlags: [],
    severity: 'warning',
    ...(mongoose.isValidObjectId(userId) ? { uploadedBy: userId } : {}),
    uploadedByActor: userId,
    filename: driverStatus === 'absent' ? 'driver-absent.json' : 'driver-signature-refusal.json',
    mimeType: 'application/json',
    sizeBytes: Buffer.byteLength(attestationPayload, 'utf8'),
  });

  const signerParty = input.driverName?.trim()
    ? await createExternalParty({
        orgId,
        kind: 'driver',
        name: input.driverName.trim(),
      })
    : null;
  const refusalNote = await createMutableNote({
    orgId,
    poId: shipment.poId,
    shipmentId: shipment._id,
    ...(signerParty ? { partyId: signerParty._id } : {}),
    kind: 'refusal_reason',
    visibility: 'internal',
    body: input.refusalReason,
  });

  await appendEvent({
    orgId,
    chainId: shipment.poId,
    shipmentId: shipment._id,
    type: 'DRIVER_SIGNATURE_REFUSED',
    actor: userId,
    payload: {
      evidenceId: evidence._id.toString(),
      driverStatus,
      refusalReasonCode: driverStatus === 'absent' ? 'DRIVER_UNAVAILABLE' : 'DRIVER_REFUSED',
      ...(signerParty ? { signerPartyId: signerParty._id.toString() } : {}),
      noteId: refusalNote._id.toString(),
      contentSha256: refusalNote.contentSha256,
      countAttestationHash: countAttestationHash ?? null,
      countAttestation: countAttestation ?? null,
    },
  });

  return evidence;
}

export async function voidDraftEvidence(
  orgId: string,
  userId: string,
  evidenceId: string,
  reason: string,
) {
  const evidence = await Evidence.findOne({ _id: evidenceId, orgId });
  if (!evidence) {
    throw notFound('Evidence');
  }

  const shipment = await Shipment.findOne({ _id: evidence.shipmentId, orgId });
  if (!shipment) {
    throw notFound('Shipment');
  }

  if (shipment.status !== 'Draft') {
    throw conflict('Evidence cannot be removed after shipment submission');
  }

  if (evidence.voidedAt) {
    return evidence;
  }

  evidence.voidedAt = new Date();
  evidence.voidedBy = userId;
  evidence.voidReason = reason;
  await evidence.save();

  const actorParty = await ensureUserParty({ orgId, userId, name: 'Warehouse Staff' });
  const voidNote = await createMutableNote({
    orgId,
    poId: shipment.poId,
    shipmentId: shipment._id,
    partyId: actorParty._id,
    kind: 'void_reason',
    visibility: 'internal',
    body: reason,
  });

  await appendEvent({
    orgId,
    chainId: shipment.poId,
    shipmentId: shipment._id,
    type: 'EVIDENCE_VOIDED',
    actor: userId,
    payload: {
      evidenceId: evidence._id.toString(),
      sha256: evidence.sha256,
      noteId: voidNote._id.toString(),
      contentSha256: voidNote.contentSha256,
      actorPartyId: actorParty._id.toString(),
      voidedAt: evidence.voidedAt.toISOString(),
    },
  });

  return evidence;
}

/**
 * PII erasure for evidence files: overwrites stored media with a tombstone payload,
 * clears EXIF GPS/device/signer PII on the Evidence record, and logs EVIDENCE_ERASED
 * (containing zero PII) so verification reports "erased" distinctly from "tampered".
 */
export async function eraseEvidenceFile(params: {
  orgId: string;
  evidenceId: string;
  actorId: string;
  reason: string;
}) {
  const evidence = await Evidence.findOne({ _id: params.evidenceId, orgId: params.orgId });
  if (!evidence) throw notFound('Evidence');

  const shipment = await Shipment.findOne({ _id: evidence.shipmentId, orgId: params.orgId })
    .select('poId')
    .lean();
  if (!shipment) throw notFound('Shipment');

  if (evidence.erasedAt) {
    return {
      evidenceId: evidence._id.toString(),
      status: 'erased' as const,
      erasedAt: evidence.erasedAt.toISOString(),
    };
  }

  // Delete preview files and overwrite original local file with deterministic tombstone
  if (evidence.previewStorageKey) {
    await fsPromises
      .rm(path.join(getUploadsRoot(), evidence.previewStorageKey), { force: true })
      .catch(() => undefined);
  }
  if (evidence.storageKey) {
    const absPath = path.join(getUploadsRoot(), evidence.storageKey);
    await fsPromises.mkdir(path.dirname(absPath), { recursive: true });
    const tombstone = JSON.stringify({
      tombstone: true,
      evidenceId: evidence._id.toString(),
      status: 'erased',
    });
    await fsPromises.writeFile(absPath, tombstone, 'utf8');
  }
  if (isCloudinaryConfigured) {
    for (const pubId of [evidence.cloudinaryPublicId, evidence.previewCloudinaryPublicId]) {
      if (pubId) {
        await cloudinary.uploader
          .destroy(pubId, { type: 'authenticated', invalidate: true })
          .catch(() => undefined);
      }
    }
  }

  const erasedAt = new Date();
  await Evidence.updateOne(
    { _id: evidence._id },
    {
      $set: {
        erasedAt,
        erasedBy: params.actorId,
        erasedReason: params.reason.trim(),
        filename: 'erased-evidence.tombstone',
        mimeType: 'application/json',
        sizeBytes: 0,
      },
      $unset: {
        'exif.gps': 1,
        'exif.device': 1,
        signerName: 1,
        refusalReason: 1,
        previewUrl: 1,
        previewStorageKey: 1,
        previewCloudinaryPublicId: 1,
        cloudinaryPublicId: 1,
      },
    },
  );

  await appendEvent({
    orgId: params.orgId,
    chainId: shipment.poId,
    shipmentId: shipment._id,
    intentId: `evidence-erased-${evidence._id.toString()}`,
    type: 'EVIDENCE_ERASED',
    actor: params.actorId,
    payload: {
      evidenceId: evidence._id.toString(),
      shipmentId: shipment._id.toString(),
      reasonCode: 'PII_ERASURE',
      erasedAt: erasedAt.toISOString(),
    },
  });

  return {
    evidenceId: evidence._id.toString(),
    status: 'erased' as const,
    erasedAt: erasedAt.toISOString(),
  };
}

export async function getEvidenceFileAccess(params: {
  evidenceId: string;
  principal: {
    orgId: string;
    userId: string;
    role: string;
    supplierId?: string;
    magicLinkDisputeId?: string;
    magicLinkShipmentId?: string;
    magicLinkPoId?: string;
  };
  variant?: 'original' | 'preview';
}): Promise<
  | { kind: 'local'; filePath: string; mimeType: string; filename: string }
  | { kind: 'redirect'; url: string }
> {
  const evidence = await Evidence.findById(params.evidenceId).lean();
  if (!evidence) {
    throw notFound('Evidence');
  }

  if (evidence.orgId.toString() !== params.principal.orgId) {
    throw forbidden('You do not have access to evidence from another organization');
  }

  if (evidence.erasedAt) {
    throw new AppError('Evidence file has been erased per PII policy', 410, 'EVIDENCE_ERASED', {
      status: 'erased',
      erasedAt: evidence.erasedAt.toISOString(),
    });
  }

  if (params.principal.role === 'Warehouse') {
    const shipment = await Shipment.findOne({
      _id: evidence.shipmentId,
      orgId: params.principal.orgId,
    })
      .select('receivedBy')
      .lean();
    if (!shipment || shipment.receivedBy?.toString() !== params.principal.userId) {
      throw forbidden('Warehouse users can only access evidence on shipments or drafts they own');
    }
  }

  if (params.principal.role === 'Supplier') {
    if (!params.principal.magicLinkDisputeId) {
      throw forbidden('Supplier accounts must access dispute evidence via the magic-link portal');
    }
    if (evidence.voidedAt || evidence.shareWithSupplier === false) {
      throw forbidden('This evidence item is internal-only and not shared with the supplier');
    }
    if (params.principal.magicLinkShipmentId) {
      if (evidence.shipmentId.toString() !== params.principal.magicLinkShipmentId) {
        throw forbidden('Magic link is scoped to a single dispute and shipment');
      }
    } else if (params.principal.magicLinkPoId) {
      const shipment = await Shipment.findOne({
        _id: evidence.shipmentId,
        orgId: params.principal.orgId,
      })
        .select('poId')
        .lean();
      if (!shipment || shipment.poId.toString() !== params.principal.magicLinkPoId) {
        throw forbidden('Magic link is scoped to a single dispute purchase order');
      }
    }
  }

  const usePreview =
    params.variant === 'preview' &&
    Boolean(evidence.previewStorageKey || evidence.previewCloudinaryPublicId);
  const targetStorageKey = usePreview ? evidence.previewStorageKey : evidence.storageKey;
  const targetCloudId = usePreview
    ? evidence.previewCloudinaryPublicId
    : evidence.cloudinaryPublicId;
  const targetMime = usePreview ? 'image/jpeg' : evidence.mimeType;
  const safeFilename = (evidence.filename || 'evidence').replace(/[^a-zA-Z0-9._-]/g, '_');

  if (targetStorageKey) {
    const filePath = path.join(getUploadsRoot(), targetStorageKey);
    if (!fs.existsSync(filePath)) {
      throw notFound('Evidence file');
    }
    return {
      kind: 'local',
      filePath,
      mimeType: targetMime,
      filename: usePreview ? `${safeFilename}.preview.jpg` : safeFilename,
    };
  }

  if (targetCloudId && isCloudinaryConfigured) {
    const expiresAt = Math.floor(Date.now() / 1000) + 60;
    const signedUrl = cloudinary.url(targetCloudId, {
      type: 'authenticated',
      sign_url: true,
      secure: true,
      expires_at: expiresAt,
    });
    return { kind: 'redirect', url: signedUrl };
  }

  if (/^https?:\/\//i.test(evidence.url)) {
    return { kind: 'redirect', url: evidence.url };
  }

  throw notFound('Evidence file');
}

function sanitizeEvidenceForRestrictedRole(
  ev: Record<string, unknown>,
  role: string,
): Record<string, unknown> {
  if (role === 'Admin' || role === 'Manager') {
    return ev;
  }

  const exifObj = ev.exif as Record<string, unknown> | undefined;
  const safeExif = exifObj
    ? {
        ...(exifObj.takenAt !== undefined ? { takenAt: exifObj.takenAt } : {}),
        ...(exifObj.tzKnown !== undefined ? { tzKnown: exifObj.tzKnown } : {}),
      }
    : undefined;

  const out: Record<string, unknown> = { ...ev };
  // Suspicious flags, severity, EXIF GPS & EXIF device are strictly Manager/Admin only
  delete out.suspiciousFlags;
  delete out.severity;
  if (safeExif) {
    out.exif = safeExif;
  } else {
    delete out.exif;
  }

  if (role === 'Supplier') {
    delete out.uploadedBy;
    delete out.uploadedByActor;
    out.uploadedByLabel = ev.uploadedByRole === 'Supplier' ? 'Supplier' : 'Receiving team';
  }

  return out;
}

export async function listShipmentEvidence(
  orgId: string,
  shipmentId: string,
  options: {
    includeVoided?: boolean;
    principal?: {
      userId: string;
      role: string;
      magicLinkDisputeId?: string;
      magicLinkShipmentId?: string;
    };
  } = {},
) {
  const shipment = await Shipment.findOne({ _id: shipmentId, orgId }).lean();
  if (!shipment) throw notFound('Shipment');

  if (options.principal?.role === 'Warehouse') {
    if (shipment.receivedBy?.toString() !== options.principal.userId) {
      throw forbidden('Warehouse users can only list evidence for shipments or drafts they own');
    }
  }

  if (options.principal?.role === 'Supplier') {
    if (!options.principal.magicLinkDisputeId) {
      throw forbidden('Supplier accounts must use the magic-link portal');
    }
    if (
      options.principal.magicLinkShipmentId &&
      shipmentId !== options.principal.magicLinkShipmentId
    ) {
      throw forbidden('Magic link is scoped to a single dispute and shipment');
    }
  }

  const filter: Record<string, unknown> = { orgId, shipmentId };
  if (!options.includeVoided || options.principal?.role === 'Supplier') {
    filter.voidedAt = { $exists: false };
  }
  if (options.principal?.role === 'Supplier') {
    filter.shareWithSupplier = { $ne: false };
  }

  const items = await Evidence.find(filter)
    .populate('uploadedBy', 'name email role')
    .sort({ createdAt: -1 })
    .lean();

  if (!options.principal) return items;
  return items.map((item) =>
    sanitizeEvidenceForRestrictedRole(
      item as unknown as Record<string, unknown>,
      options.principal!.role,
    ),
  );
}
