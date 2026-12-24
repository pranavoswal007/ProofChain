import { del, get, keys, set } from 'idb-keyval';
import type { EvidenceDTO, PurchaseOrderDTO } from '@/api/client';

const FORM_DRAFT_PREFIX = 'proofchain_receive_wizard_draft_v3_';
const IDB_BLOB_PREFIX = 'proofchain_wiz_blob_v3_';
const OTHER_USER_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const DRIVER_REFUSAL_REASON_OPTIONS = [
  'Driver declined to sign',
  'Driver departed dock before inspection',
  'Driver unavailable / unattended dock drop',
  'Carrier policy prohibits dock sign-off',
  'Other',
] as const;

export const DAMAGE_REASON_OPTIONS = [
  'Crushed / Dented',
  'Water / Moisture',
  'Broken Seal',
  'Missing Components',
  'Expired / Contaminated',
  'Other',
] as const;

export interface WizardLineInput {
  sku: string;
  /** Starts empty ('') so workers must count manually rather than copying orderedQty */
  receivedQty: number | '';
  damagedQty: number;
  damageReason: string;
  notes: string;
}

export interface PendingLocalBlobMeta {
  id: string;
  type: 'photo' | 'invoice' | 'document';
  sku?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface WizardDraftState {
  step: number;
  poId: string;
  draftShipmentId: string | null;
  idempotencyKey: string;
  /** Required BOL / delivery number typed from supplier paperwork (starts empty) */
  deliveryNo: string;
  carrier: string;
  notes: string;
  /** Typed explanation required when submitted active photos < org minDeliveryPhotos */
  lowPhotoReason?: string;
  /** Required explicit choice on Review step ('partial' | 'final'), no default */
  deliveryCompletion: 'partial' | 'final' | null;
  lines: Record<string, WizardLineInput>;
  uploadedEvidence: EvidenceDTO[];
  pendingBlobs: PendingLocalBlobMeta[];
  receiverSignerName: string;
  driverSignerName: string;
  receiverSigDataUrl: string | null;
  driverSigDataUrl: string | null;
  receiverSigUploaded: boolean;
  driverSigUploaded: boolean;
  driverRefused: boolean;
  driverStatus: 'signed' | 'refused' | 'absent' | null;
  driverReasonCategory: string;
  driverRefusalReason: string;
  receiverSigHash?: string;
  driverSigHash?: string;
  signaturesAttestedHash: string | null;
  signaturesStale: boolean;
  updatedAt: string;
}

function draftStorageKey(orgId: string, userId: string): string {
  return `${FORM_DRAFT_PREFIX}${orgId}_${userId}`;
}

function blobStoragePrefix(orgId: string, userId: string): string {
  return `${IDB_BLOB_PREFIX}${orgId}_${userId}_`;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `wiz-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createEmptyDraft(poId = ''): WizardDraftState {
  return {
    step: 1,
    poId,
    draftShipmentId: null,
    idempotencyKey: generateIdempotencyKey(),
    deliveryNo: '',
    carrier: '',
    notes: '',
    lowPhotoReason: '',
    deliveryCompletion: null,
    lines: {},
    uploadedEvidence: [],
    pendingBlobs: [],
    receiverSignerName: '',
    driverSignerName: '',
    receiverSigDataUrl: null,
    driverSigDataUrl: null,
    receiverSigUploaded: false,
    driverSigUploaded: false,
    driverRefused: false,
    driverStatus: null,
    driverReasonCategory: '',
    driverRefusalReason: '',
    signaturesAttestedHash: null,
    signaturesStale: false,
    updatedAt: new Date().toISOString(),
  };
}

export function loadWizardDraft(orgId: string, userId: string): WizardDraftState | null {
  if (!orgId || !userId) return null;
  try {
    const raw = localStorage.getItem(draftStorageKey(orgId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WizardDraftState;
    if (!parsed || typeof parsed !== 'object' || !parsed.idempotencyKey) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveWizardDraft(orgId: string, userId: string, state: WizardDraftState): void {
  if (!orgId || !userId) return;
  try {
    localStorage.setItem(
      draftStorageKey(orgId, userId),
      JSON.stringify({ ...state, updatedAt: new Date().toISOString() }),
    );
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function hasUnsavedWizardDraft(orgId: string, userId: string): boolean {
  const draft = loadWizardDraft(orgId, userId);
  if (!draft) return false;
  return Boolean(
    draft.poId ||
    draft.step > 1 ||
    draft.uploadedEvidence.length > 0 ||
    draft.pendingBlobs.length > 0,
  );
}

/**
 * Removes localStorage drafts and IndexedDB blobs belonging to OTHER users on a shared device
 * if their `updatedAt` timestamp is older than 7 days (never deletes the active user's draft).
 */
export async function cleanupExpiredOtherUserDrafts(
  currentOrgId: string,
  currentUserId: string,
  nowMs = Date.now(),
): Promise<number> {
  if (typeof localStorage === 'undefined') return 0;
  const activeSuffix = currentOrgId && currentUserId ? `${currentOrgId}_${currentUserId}` : '';
  const allStorageKeys: string[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && key.startsWith(FORM_DRAFT_PREFIX)) {
      allStorageKeys.push(key);
    }
  }

  let removedCount = 0;
  let allIdbKeys: IDBValidKey[] = [];
  try {
    allIdbKeys = await keys();
  } catch {
    allIdbKeys = [];
  }

  for (const key of allStorageKeys) {
    const suffix = key.slice(FORM_DRAFT_PREFIX.length);
    if (activeSuffix && suffix === activeSuffix) continue;

    let expired = false;
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? '') as { updatedAt?: string };
      const updatedMs = parsed?.updatedAt ? Date.parse(parsed.updatedAt) : NaN;
      expired = Number.isNaN(updatedMs) || nowMs - updatedMs > OTHER_USER_DRAFT_TTL_MS;
    } catch {
      expired = true;
    }

    if (expired) {
      localStorage.removeItem(key);
      const idbPrefix = `${IDB_BLOB_PREFIX}${suffix}_`;
      await Promise.all(
        allIdbKeys
          .filter((k): k is string => typeof k === 'string' && k.startsWith(idbPrefix))
          .map((k) => del(k).catch(() => undefined)),
      );
      removedCount += 1;
    }
  }

  return removedCount;
}

export async function clearWizardDraft(orgId: string, userId: string): Promise<void> {
  if (!orgId || !userId) return;
  localStorage.removeItem(draftStorageKey(orgId, userId));
  const prefix = blobStoragePrefix(orgId, userId);
  try {
    const allKeys = await keys();
    await Promise.all(
      allKeys
        .filter((k): k is string => typeof k === 'string' && k.startsWith(prefix))
        .map((k) => del(k).catch(() => undefined)),
    );
  } catch {
    // Ignore IDB errors in restricted environments
  }
}

export async function saveBlobToIndexedDb(
  orgId: string,
  userId: string,
  id: string,
  blob: Blob,
): Promise<void> {
  await set(`${blobStoragePrefix(orgId, userId)}${id}`, blob);
}

export async function getBlobFromIndexedDb(
  orgId: string,
  userId: string,
  id: string,
): Promise<Blob | undefined> {
  return get<Blob>(`${blobStoragePrefix(orgId, userId)}${id}`);
}

export async function removeBlobFromIndexedDb(
  orgId: string,
  userId: string,
  id: string,
): Promise<void> {
  await del(`${blobStoragePrefix(orgId, userId)}${id}`);
}

export async function computeBlobSha256Hex(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  const entries = sortedKeys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(',')}}`;
}

export function buildCanonicalCountAttestationSnapshot(params: {
  poId: string;
  lineItems: Array<{ sku: string; receivedQty: number | ''; damagedQty: number }>;
}) {
  const normalized = [...params.lineItems]
    .map((li) => ({
      sku: li.sku.toUpperCase(),
      receivedQty: typeof li.receivedQty === 'number' ? li.receivedQty : 0,
      damagedQty: li.damagedQty ?? 0,
    }))
    .sort((a, b) => a.sku.localeCompare(b.sku));

  const payload = {
    poId: params.poId,
    totalReceived: normalized.reduce((s, li) => s + li.receivedQty, 0),
    totalDamaged: normalized.reduce((s, li) => s + li.damagedQty, 0),
    lineItems: normalized,
  };
  return payload;
}

export function computeDiscrepancyPreview(params: {
  po: PurchaseOrderDTO | undefined;
  priorBySku: Map<string, { received: number; damaged: number }>;
  lines: Record<string, WizardLineInput>;
  isBlind: boolean;
}): {
  hidden: boolean;
  allLinesEntered: boolean;
  totalShort: number;
  totalOver: number;
  totalDamaged: number;
  label: string;
} {
  if (params.isBlind) {
    return {
      hidden: true,
      allLinesEntered: true,
      totalShort: 0,
      totalOver: 0,
      totalDamaged: 0,
      label: 'Blind receiving active — counts verified by manager',
    };
  }
  if (!params.po) {
    return {
      hidden: false,
      allLinesEntered: false,
      totalShort: 0,
      totalOver: 0,
      totalDamaged: 0,
      label: 'Select a PO',
    };
  }

  let totalShort = 0;
  let totalOver = 0;
  let totalDamaged = 0;
  let enteredLines = 0;

  for (const item of params.po.lineItems) {
    const curr = params.lines[item.sku];
    if (!curr || typeof curr.receivedQty !== 'number') {
      continue;
    }
    enteredLines += 1;
    const ordered = item.orderedQty ?? 0;
    const prior = params.priorBySku.get(item.sku) ?? { received: 0, damaged: 0 };
    const cumGood = prior.received - prior.damaged + (curr.receivedQty - curr.damagedQty);
    const diff = ordered - cumGood;
    if (diff > 0) totalShort += diff;
    else if (diff < 0) totalOver += Math.abs(diff);
    totalDamaged += curr.damagedQty;
  }

  const allLinesEntered =
    params.po.lineItems.length > 0 && enteredLines === params.po.lineItems.length;

  if (enteredLines === 0) {
    return {
      hidden: false,
      allLinesEntered: false,
      totalShort: 0,
      totalOver: 0,
      totalDamaged: 0,
      label: `Enter physical counts for ${params.po.lineItems.length} item(s)`,
    };
  }

  if (totalShort === 0 && totalOver === 0 && totalDamaged === 0) {
    return {
      hidden: false,
      allLinesEntered,
      totalShort,
      totalOver,
      totalDamaged,
      label: allLinesEntered
        ? 'Matched (all ordered quantities accounted for)'
        : `Entered lines matched (${params.po.lineItems.length - enteredLines} remaining)`,
    };
  }

  const parts: string[] = [];
  if (totalShort > 0) parts.push(`${totalShort} short`);
  if (totalDamaged > 0) parts.push(`${totalDamaged} damaged`);
  if (totalOver > 0) parts.push(`${totalOver} over`);
  return {
    hidden: false,
    allLinesEntered,
    totalShort,
    totalOver,
    totalDamaged,
    label: parts.join(' · '),
  };
}
