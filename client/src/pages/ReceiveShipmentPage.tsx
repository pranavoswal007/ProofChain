import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  EyeOff,
  FileText,
  PackageCheck,
  QrCode,
  RefreshCw,
  Trash2,
  Upload,
  WifiOff,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  apiClient,
  ApiError,
  type PurchaseOrderDTO,
  type SubmitShipmentResponseDTO,
} from '@/api/client';
import {
  usePurchaseOrders,
  useRefuseDriverSignature,
  useShipments,
  useSubmitDraftShipment,
  useUploadSignature,
  useVoidEvidence,
} from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { QuantityStepper } from '@/components/ui/QuantityStepper';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { EvidenceCard } from '@/components/wizard/EvidenceCard';
import { SignaturePad } from '@/components/wizard/SignaturePad';
import { getInMemoryToken, useAuth } from '@/context/AuthContext';
import { formatCurrency } from '@/lib/utils';
import {
  buildCanonicalCountAttestationSnapshot,
  canonicalJson,
  cleanupExpiredOtherUserDrafts,
  clearWizardDraft,
  computeBlobSha256Hex,
  computeDiscrepancyPreview,
  createEmptyDraft,
  DAMAGE_REASON_OPTIONS,
  DRIVER_REFUSAL_REASON_OPTIONS,
  getBlobFromIndexedDb,
  loadWizardDraft,
  removeBlobFromIndexedDb,
  saveBlobToIndexedDb,
  saveWizardDraft,
  type WizardDraftState,
} from '@/lib/wizardDraftStore';

const QrScannerPanel = lazy(() =>
  import('@/components/wizard/QrScannerPanel').then((m) => ({ default: m.QrScannerPanel })),
);

const STEP_LABELS = ['Select', 'Count', 'Damage', 'Evidence', 'Sign', 'Review'] as const;

const SELECTABLE_PO_STATUSES = new Set(['Open', 'Partially Received', 'In Receiving']);

export function ReceiveShipmentPage() {
  const [searchParams] = useSearchParams();
  const preselectedPoId = searchParams.get('poId') ?? '';
  const shouldReduceMotion = useReducedMotion();
  const { user, isOfflineSession, refreshAccessToken } = useAuth();
  const orgId = user?.orgId ?? '';
  const userId = user?.id ?? '';
  const currency = user?.currency ?? 'INR';
  const canSeePrices = user?.role !== 'Warehouse' || Boolean(user?.warehouseCanSeePrices);
  const canViewDisputes = user?.role !== 'Warehouse';

  const [initialSavedDraft] = useState<WizardDraftState | null>(() =>
    loadWizardDraft(orgId, userId),
  );
  const [showResumeBanner, setShowResumeBanner] = useState<boolean>(
    Boolean(
      initialSavedDraft &&
      (initialSavedDraft.poId ||
        initialSavedDraft.step > 1 ||
        initialSavedDraft.pendingBlobs.length > 0),
    ),
  );
  const [draft, setDraft] = useState<WizardDraftState>(() => {
    if (
      initialSavedDraft &&
      (initialSavedDraft.poId ||
        initialSavedDraft.step > 1 ||
        initialSavedDraft.pendingBlobs.length > 0)
    ) {
      return initialSavedDraft;
    }
    return createEmptyDraft(preselectedPoId);
  });

  const [poSearch, setPoSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [dedupeBanner, setDedupeBanner] = useState('');
  const [outcome, setOutcome] = useState<SubmitShipmentResponseDTO | null>(null);
  const [savingSigRole, setSavingSigRole] = useState<'receiver' | 'driver' | null>(null);
  const [refusalFormOpen, setRefusalFormOpen] = useState(false);
  const [driverStatusChoice, setDriverStatusChoice] = useState<'refused' | 'absent'>('refused');
  const [driverNoteInput, setDriverNoteInput] = useState('');
  const [refusalError, setRefusalError] = useState('');
  const [duplicateDeliveryWarn, setDuplicateDeliveryWarn] = useState<{
    duplicateOnPo: boolean;
    duplicateInOrg: boolean;
  } | null>(null);
  const [countHashFull, setCountHashFull] = useState<string>('');
  const [countHashPreview, setCountHashPreview] = useState<string>('');
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const isSyncingOfflineRef = useRef(false);

  const posQuery = usePurchaseOrders({ page: 1, limit: 50, search: poSearch.trim() || undefined });
  const priorShipmentsQuery = useShipments({
    poId: draft.poId || undefined,
    limit: 50,
  });
  const submitMutation = useSubmitDraftShipment();
  const signatureMutation = useUploadSignature();
  const refuseSignatureMutation = useRefuseDriverSignature();
  const voidEvidenceMutation = useVoidEvidence();

  const availablePOs = useMemo(
    () => (posQuery.data?.items ?? []).filter((po) => SELECTABLE_PO_STATUSES.has(po.status)),
    [posQuery.data?.items],
  );

  const selectedPO: PurchaseOrderDTO | undefined = useMemo(
    () => (posQuery.data?.items ?? []).find((p) => p._id === draft.poId),
    [posQuery.data?.items, draft.poId],
  );

  const isBlindMode =
    user?.role === 'Warehouse' &&
    Boolean(selectedPO?.effectiveBlindReceiving ?? user?.blindReceiving);

  // Persist wizard state scoped to orgId + userId; prune other users' >7d drafts
  useEffect(() => {
    void cleanupExpiredOtherUserDrafts(orgId, userId);
  }, [orgId, userId]);

  useEffect(() => {
    if (!outcome && orgId && userId) {
      saveWizardDraft(orgId, userId, draft);
    }
  }, [draft, outcome, orgId, userId]);

  const priorBySku = useMemo(() => {
    const map = new Map<string, { received: number; damaged: number }>();
    for (const s of priorShipmentsQuery.data?.items ?? []) {
      if (s._id === draft.draftShipmentId) continue;
      for (const li of s.lineItems) {
        const prev = map.get(li.sku) ?? { received: 0, damaged: 0 };
        map.set(li.sku, {
          received: prev.received + li.receivedQty,
          damaged: prev.damaged + (li.damagedQty ?? 0),
        });
      }
    }
    return map;
  }, [priorShipmentsQuery.data?.items, draft.draftShipmentId]);

  // Never prefill receivedQty from orderedQty; start every line empty ('')
  const initLinesForPO = useCallback(
    (po: PurchaseOrderDTO, existingLines: WizardDraftState['lines']) => {
      const next: WizardDraftState['lines'] = {};
      for (const item of po.lineItems) {
        if (existingLines[item.sku]) {
          next[item.sku] = existingLines[item.sku]!;
        } else {
          next[item.sku] = {
            sku: item.sku,
            receivedQty: '',
            damagedQty: 0,
            damageReason: '',
            notes: '',
          };
        }
      }
      return next;
    },
    [],
  );

  useEffect(() => {
    if (selectedPO && Object.keys(draft.lines).length === 0) {
      setDraft((prev) => ({
        ...prev,
        lines: initLinesForPO(selectedPO, prev.lines),
      }));
    }
  }, [selectedPO, draft.lines, initLinesForPO]);

  const countSnapshot = useMemo(() => {
    if (!selectedPO) return null;
    return buildCanonicalCountAttestationSnapshot({
      poId: selectedPO._id,
      lineItems: selectedPO.lineItems.map((poItem) => {
        const entry = draft.lines[poItem.sku];
        return {
          sku: poItem.sku,
          receivedQty: entry?.receivedQty ?? 0,
          damagedQty: entry?.damagedQty ?? 0,
        };
      }),
    });
  }, [selectedPO, draft.lines]);

  useEffect(() => {
    let active = true;
    if (!countSnapshot || typeof crypto?.subtle === 'undefined') {
      setCountHashFull('');
      setCountHashPreview('');
      return;
    }
    const blob = new Blob([canonicalJson(countSnapshot)], { type: 'application/json' });
    void computeBlobSha256Hex(blob)
      .then((hex) => {
        if (active) {
          setCountHashFull(hex);
          setCountHashPreview(hex.slice(0, 12));
        }
      })
      .catch(() => {
        if (active) {
          setCountHashFull('');
          setCountHashPreview('');
        }
      });
    return () => {
      active = false;
    };
  }, [countSnapshot]);

  // Check duplicate delivery number when reviewing Step 6
  useEffect(() => {
    const trimmed = draft.deliveryNo.trim();
    if (draft.step !== 6 || !draft.poId || trimmed.length < 2) {
      setDuplicateDeliveryWarn(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      void apiClient
        .checkDeliveryNo({
          poId: draft.poId,
          deliveryNo: trimmed,
          excludeShipmentId: draft.draftShipmentId ?? undefined,
        })
        .then((res) => {
          if (active) setDuplicateDeliveryWarn(res);
        })
        .catch(() => {
          if (active) setDuplicateDeliveryWarn(null);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [draft.step, draft.poId, draft.deliveryNo, draft.draftShipmentId]);

  const ensureServerDraft = useCallback(
    async (poId: string): Promise<string> => {
      if (draft.draftShipmentId) return draft.draftShipmentId;
      const res = await apiClient.createDraftShipment({
        poId,
        idempotencyKey: `draft-${draft.idempotencyKey}`,
      });
      const id = res.shipment._id;
      setDraft((prev) => ({ ...prev, draftShipmentId: id }));
      return id;
    },
    [draft.draftShipmentId, draft.idempotencyKey],
  );

  const selectPO = (po: PurchaseOrderDTO) => {
    setDraft((prev) => ({
      ...prev,
      poId: po._id,
      draftShipmentId: prev.poId === po._id ? prev.draftShipmentId : null,
      lines: initLinesForPO(po, prev.poId === po._id ? prev.lines : {}),
    }));
  };

  const handleQrDetected = (code: string) => {
    const match = (posQuery.data?.items ?? []).find(
      (p) => p.poNumber.toUpperCase() === code.toUpperCase() || p._id === code,
    );
    if (match) {
      selectPO(match);
      setScannerOpen(false);
    } else {
      setPoSearch(code);
      setScannerOpen(false);
    }
  };

  // Sends exact original File/Blob bytes with zero canvas/resize/re-encode
  const handleEvidenceFile = async (
    file: File,
    type: 'photo' | 'invoice' | 'document',
    sku?: string,
  ) => {
    if (!draft.poId || !orgId || !userId) return;
    setUploadError('');
    setDedupeBanner('');

    if (file.size > 25 * 1024 * 1024) {
      setUploadError(
        'File exceeds the 25 MB maximum upload limit. Please compress or choose a smaller file.',
      );
      return;
    }

    const localBlobId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await saveBlobToIndexedDb(orgId, userId, localBlobId, file);

    try {
      const shipmentId = await ensureServerDraft(draft.poId);
      setUploadProgress(0);
      const uploaded = await apiClient.uploadEvidenceWithProgress(
        { shipmentId, type, sku, file, filename: file.name },
        (pct) => setUploadProgress(pct),
      );

      await removeBlobFromIndexedDb(orgId, userId, localBlobId);
      setUploadProgress(null);

      if (uploaded.deduplicated && uploaded.dedupeNotice) {
        setDedupeBanner(uploaded.dedupeNotice);
      }

      setDraft((prev) => {
        const exists = prev.uploadedEvidence.some((e) => e._id === uploaded._id);
        return {
          ...prev,
          uploadedEvidence: exists ? prev.uploadedEvidence : [uploaded, ...prev.uploadedEvidence],
        };
      });
    } catch (err) {
      setUploadProgress(null);
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401) {
        await removeBlobFromIndexedDb(orgId, userId, localBlobId);
        setUploadError(err.message);
      } else {
        setUploadError('Connection lost — original file saved in IndexedDB for retry.');
        setDraft((prev) => ({
          ...prev,
          pendingBlobs: [
            ...prev.pendingBlobs,
            {
              id: localBlobId,
              type,
              sku,
              filename: file.name,
              mimeType: file.type || 'application/octet-stream',
              sizeBytes: file.size,
            },
          ],
        }));
      }
    }
  };

  const retryPendingUploads = useCallback(async (): Promise<boolean> => {
    if (!draft.poId || !orgId || !userId || draft.pendingBlobs.length === 0) return true;
    if (isSyncingOfflineRef.current) return false;
    isSyncingOfflineRef.current = true;
    setUploadError('');
    const remaining: WizardDraftState['pendingBlobs'] = [];
    const newlyUploaded: WizardDraftState['uploadedEvidence'] = [];

    try {
      if (!getInMemoryToken()) {
        const refreshStatus = await refreshAccessToken();
        if (refreshStatus === 'network_error') {
          setUploadError('Still offline — pending photos remain safely stored in IndexedDB.');
          return false;
        }
      }

      const shipmentId = await ensureServerDraft(draft.poId);
      for (const meta of draft.pendingBlobs) {
        const blob = await getBlobFromIndexedDb(orgId, userId, meta.id);
        if (!blob) continue;
        try {
          // Sends exact stored raw Blob bytes with zero re-encoding
          const uploaded = await apiClient.uploadEvidenceWithProgress({
            shipmentId,
            type: meta.type,
            sku: meta.sku,
            file: blob,
            filename: meta.filename,
          });
          newlyUploaded.push(uploaded);
          await removeBlobFromIndexedDb(orgId, userId, meta.id);
        } catch {
          remaining.push(meta);
        }
      }
    } catch {
      setUploadError('Still offline — pending photos remain safely stored in IndexedDB.');
      return false;
    } finally {
      isSyncingOfflineRef.current = false;
    }

    setDraft((prev) => ({
      ...prev,
      pendingBlobs: remaining,
      uploadedEvidence: [
        ...newlyUploaded.filter((u) => !prev.uploadedEvidence.some((e) => e._id === u._id)),
        ...prev.uploadedEvidence,
      ],
    }));
    return remaining.length === 0;
  }, [draft.poId, draft.pendingBlobs, orgId, userId, refreshAccessToken, ensureServerDraft]);

  // Automatically flush queued offline IndexedDB uploads when network connectivity returns
  useEffect(() => {
    const handleOnline = () => {
      void posQuery.refetch();
      if (draft.pendingBlobs.length > 0) {
        void retryPendingUploads();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [draft.pendingBlobs.length, retryPendingUploads, posQuery]);

  const handleVoidDraftEvidence = async (evidenceId: string, reason: string) => {
    setUploadError('');
    try {
      await voidEvidenceMutation.mutateAsync({ evidenceId, reason });
      setDraft((prev) => ({
        ...prev,
        uploadedEvidence: prev.uploadedEvidence.filter((ev) => ev._id !== evidenceId),
      }));
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : 'Unable to remove evidence item');
    }
  };

  const handleSaveSignature = async (role: 'receiver' | 'driver', pngDataUrl: string) => {
    if (!draft.poId) return;
    setSavingSigRole(role);
    setSubmitError('');

    setDraft((prev) => ({
      ...prev,
      ...(role === 'receiver'
        ? { receiverSigDataUrl: pngDataUrl }
        : { driverSigDataUrl: pngDataUrl, driverRefused: false }),
    }));

    try {
      const shipmentId = await ensureServerDraft(draft.poId);
      const ev = await signatureMutation.mutateAsync({
        shipmentId,
        role,
        signerName:
          (role === 'receiver' ? draft.receiverSignerName : draft.driverSignerName).trim() ||
          undefined,
        imageBase64: pngDataUrl,
        ...(countSnapshot ? { countSnapshot } : {}),
      });

      setDraft((prev) => ({
        ...prev,
        ...(role === 'receiver'
          ? { receiverSigUploaded: true, receiverSigHash: ev.sha256 }
          : {
              driverSigUploaded: true,
              driverRefused: false,
              driverStatus: 'signed',
              driverSigHash: ev.sha256,
            }),
        signaturesAttestedHash: ev.countAttestationHash ?? countHashFull ?? null,
        signaturesStale: false,
        uploadedEvidence: [
          ev,
          ...prev.uploadedEvidence.filter(
            (existing) => !(existing.type === 'signature' && existing.signatureRole === role),
          ),
        ],
      }));
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to save signature');
    } finally {
      setSavingSigRole(null);
    }
  };

  const handleRefuseDriverSignature = async () => {
    if (!draft.poId) return;
    const combined = [draft.driverReasonCategory, driverNoteInput.trim()]
      .filter(Boolean)
      .join(' — ');
    const reason = (combined || draft.driverRefusalReason).trim();
    if (reason.length < 3) {
      setRefusalError('Select a reason or enter details (at least 3 characters).');
      return;
    }
    setRefusalError('');
    setSubmitError('');
    try {
      const shipmentId = await ensureServerDraft(draft.poId);
      const ev = await refuseSignatureMutation.mutateAsync({
        shipmentId,
        status: driverStatusChoice,
        refusalReason: reason,
        driverName: draft.driverSignerName.trim() || undefined,
        ...(countSnapshot ? { countSnapshot } : {}),
      });

      setDraft((prev) => ({
        ...prev,
        driverRefused: true,
        driverStatus: driverStatusChoice,
        driverRefusalReason: reason,
        driverSigUploaded: false,
        driverSigDataUrl: null,
        driverSigHash: ev.sha256,
        signaturesAttestedHash: ev.countAttestationHash ?? countHashFull ?? null,
        signaturesStale: false,
        uploadedEvidence: [
          ev,
          ...prev.uploadedEvidence.filter(
            (existing) => !(existing.type === 'signature' && existing.signatureRole === 'driver'),
          ),
        ],
      }));
      setRefusalFormOpen(false);
    } catch (err) {
      setRefusalError(err instanceof ApiError ? err.message : 'Unable to record driver status');
    }
  };

  const handleFinalSubmit = async () => {
    if (!selectedPO || !orgId || !userId) return;
    if (!draft.deliveryNo.trim() || draft.deliveryCompletion === null) return;
    setSubmitError('');

    try {
      if (draft.pendingBlobs.length > 0) {
        const synced = await retryPendingUploads();
        if (!synced) {
          setSubmitError('Some offline photos failed to upload. Retry when online.');
          return;
        }
      }

      const shipmentId = await ensureServerDraft(selectedPO._id);
      const lineItems = selectedPO.lineItems.map((poItem) => {
        const entry = draft.lines[poItem.sku];
        return {
          sku: poItem.sku,
          receivedQty: typeof entry?.receivedQty === 'number' ? entry.receivedQty : 0,
          damagedQty: entry?.damagedQty ?? 0,
          ...(entry?.damageReason ? { damageReason: entry.damageReason } : {}),
          ...(entry?.notes ? { notes: entry.notes } : {}),
        };
      });

      const result = await submitMutation.mutateAsync({
        shipmentId,
        body: {
          deliveryNo: draft.deliveryNo.trim(),
          isFinalDelivery: draft.deliveryCompletion === 'final',
          idempotencyKey: draft.idempotencyKey,
          carrier: draft.carrier.trim() || undefined,
          notes: draft.notes.trim() || undefined,
          ...(needsLowPhotoReason && draft.lowPhotoReason?.trim()
            ? { lowPhotoReason: draft.lowPhotoReason.trim() }
            : {}),
          lineItems,
        },
      });

      await clearWizardDraft(orgId, userId);
      setOutcome(result);
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : 'Failed to submit shipment');
    }
  };

  const discardDraft = async () => {
    if (orgId && userId) {
      await clearWizardDraft(orgId, userId);
    }
    setDraft(createEmptyDraft(preselectedPoId));
    setShowResumeBanner(false);
    setUploadError('');
    setSubmitError('');
  };

  const livePreview = useMemo(
    () =>
      computeDiscrepancyPreview({
        po: selectedPO,
        priorBySku,
        lines: draft.lines,
        isBlind: isBlindMode,
      }),
    [selectedPO, priorBySku, draft.lines, isBlindMode],
  );

  // Validation gates per step
  const step2Complete = useMemo(() => {
    if (!selectedPO) return false;
    return selectedPO.lineItems.every(
      (item) => typeof draft.lines[item.sku]?.receivedQty === 'number',
    );
  }, [selectedPO, draft.lines]);

  const missingDamagePhotoSkus = useMemo(() => {
    if (!selectedPO) return [];
    const missing: string[] = [];
    for (const item of selectedPO.lineItems) {
      const damaged = draft.lines[item.sku]?.damagedQty ?? 0;
      if (damaged > 0) {
        const hasUploaded = draft.uploadedEvidence.some(
          (ev) => ev.sku === item.sku && ev.type === 'photo' && !ev.voidedAt,
        );
        const hasQueued = draft.pendingBlobs.some((b) => b.sku === item.sku && b.type === 'photo');
        if (!hasUploaded && !hasQueued) {
          missing.push(item.sku);
        }
      }
    }
    return missing;
  }, [selectedPO, draft.lines, draft.uploadedEvidence, draft.pendingBlobs]);

  const attestationBannerText = useMemo(() => {
    if (!countSnapshot) return '';
    return `Attesting count: ${countSnapshot.totalReceived} received, ${countSnapshot.totalDamaged} damaged across ${countSnapshot.lineItems.length} SKU(s)${countHashPreview ? ` · Hash ${countHashPreview}…` : ''}`;
  }, [countSnapshot, countHashPreview]);

  const isSignatureStale = Boolean(
    draft.signaturesStale ||
    (draft.signaturesAttestedHash &&
      countHashFull &&
      draft.signaturesAttestedHash !== countHashFull),
  );

  const requireDriverStatus = user?.requireDriverSignatureOrReason !== false;
  const hasDriverStatus = Boolean(
    draft.driverSigUploaded ||
    draft.driverRefused ||
    draft.driverStatus === 'refused' ||
    draft.driverStatus === 'absent',
  );

  const minDeliveryPhotos = user?.minDeliveryPhotos ?? 1;
  const activeDeliveryPhotoCount = useMemo(() => {
    const uploaded = draft.uploadedEvidence.filter((e) => e.type === 'photo' && !e.voidedAt).length;
    const queued = draft.pendingBlobs.filter((b) => b.type === 'photo').length;
    return uploaded + queued;
  }, [draft.uploadedEvidence, draft.pendingBlobs]);
  const needsLowPhotoReason = activeDeliveryPhotoCount < minDeliveryPhotos;

  const missingSubmitReasons = useMemo(() => {
    const reasons: string[] = [];
    if (!step2Complete) reasons.push('Enter physical received counts for every item (Step 2)');
    if (missingDamagePhotoSkus.length > 0) {
      reasons.push(
        `Attach required damage photo for ${missingDamagePhotoSkus.join(', ')} (Step 3)`,
      );
    }
    if (needsLowPhotoReason && (draft.lowPhotoReason?.trim().length ?? 0) < 5) {
      reasons.push(
        `Provide an explanation for attaching fewer than ${minDeliveryPhotos} delivery photo(s) (min 5 chars)`,
      );
    }
    if (isSignatureStale) {
      reasons.push('Counts changed after signing — please re-sign (Step 5)');
    }
    if (!draft.receiverSigUploaded) {
      reasons.push('Capture receiver signature (Step 5)');
    }
    if (requireDriverStatus && !hasDriverStatus) {
      reasons.push('Record driver signature, refusal, or absence (Step 5)');
    }
    if (draft.deliveryNo.trim().length < 2) {
      reasons.push('Enter the Delivery / BOL number from supplier paperwork');
    }
    if (draft.deliveryCompletion === null) {
      reasons.push("Select 'More deliveries expected' or 'This is the final delivery'");
    }
    return reasons;
  }, [
    step2Complete,
    missingDamagePhotoSkus,
    needsLowPhotoReason,
    draft.lowPhotoReason,
    minDeliveryPhotos,
    isSignatureStale,
    draft.receiverSigUploaded,
    requireDriverStatus,
    hasDriverStatus,
    draft.deliveryNo,
    draft.deliveryCompletion,
  ]);

  const canContinue = useMemo(() => {
    if (draft.step === 1) return Boolean(selectedPO);
    if (draft.step === 2) return step2Complete;
    if (draft.step === 3) return missingDamagePhotoSkus.length === 0;
    return true;
  }, [draft.step, selectedPO, step2Complete, missingDamagePhotoSkus.length]);

  const canSubmitFinal =
    !submitMutation.isPending && Boolean(selectedPO) && missingSubmitReasons.length === 0;

  // Result Screen
  if (outcome) {
    const receipt = outcome.ledgerReceipt;
    const receiptText = receipt ? `Seq #${receipt.seq} · ${receipt.shortHash}` : '';

    const copyReceipt = () => {
      if (!receipt) return;
      void navigator.clipboard?.writeText(`Seq #${receipt.seq} | ${receipt.hash}`);
      setCopiedReceipt(true);
      setTimeout(() => setCopiedReceipt(false), 2000);
    };

    if (outcome.blindSubmitted) {
      return (
        <motion.div
          initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          className="mx-auto max-w-xl space-y-6"
        >
          <Card>
            <CardContent className="p-6 text-center sm:p-8">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                <EyeOff className="h-7 w-7" />
              </div>
              <h1 className="mt-4 text-xl font-semibold text-slate-900 dark:text-slate-50">
                Delivery Recorded — Awaiting Manager Review
              </h1>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Delivery <span className="font-semibold">{outcome.shipment.deliveryNo}</span> is
                recorded in the tamper-evident delivery ledger. Blind receiving is active so
                reconciliation figures are handled by Managers.
              </p>

              {receipt && (
                <div className="mt-5 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left dark:border-slate-800 dark:bg-slate-900">
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Ledger Receipt Reference
                    </p>
                    <p className="truncate font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                      {receiptText}
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={copyReceipt}>
                    {copiedReceipt ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedReceipt ? 'Copied' : 'Copy'}
                  </Button>
                </div>
              )}

              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
                <Link to={`/purchase-orders/${outcome.shipment.poId}`} className="w-full sm:w-auto">
                  <Button variant="outline" className="w-full">
                    View Purchase Order
                  </Button>
                </Link>
                <Button
                  className="w-full sm:w-auto"
                  onClick={() => {
                    setOutcome(null);
                    setDraft(createEmptyDraft());
                    setShowResumeBanner(false);
                  }}
                >
                  Receive Another
                </Button>
              </div>
            </CardContent>
          </Card>
        </motion.div>
      );
    }

    const summary = outcome.summary!;
    const isMatched = summary.overallStatus === 'matched';
    const isPartial = summary.overallStatus === 'partial';
    const shortQty = summary.items.reduce((s, i) => s + (i.discrepancy > 0 ? i.discrepancy : 0), 0);

    return (
      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="mx-auto max-w-xl space-y-6"
      >
        <Card>
          <CardContent className="p-6 text-center sm:p-8">
            <div
              className={`mx-auto flex h-14 w-14 items-center justify-center rounded-2xl ${
                isMatched
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                  : isPartial
                    ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                    : 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
              }`}
            >
              {isMatched ? (
                <CheckCircle2 className="h-7 w-7" />
              ) : (
                <AlertTriangle className="h-7 w-7" />
              )}
            </div>

            <h1 className="mt-4 text-xl font-semibold text-slate-900 dark:text-slate-50">
              {isMatched
                ? 'Matched — Delivery Verified'
                : isPartial
                  ? 'Partial Delivery Recorded'
                  : `Discrepancy detected: ${shortQty} units short${
                      outcome.dispute ? '. Dispute created' : ''
                    }`}
            </h1>

            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Delivery <span className="font-semibold">{outcome.shipment.deliveryNo}</span> has been
              recorded in the tamper-evident delivery ledger
              {outcome.idempotentReplay ? ' (saved receipt)' : ''}.
            </p>

            {receipt && (
              <div className="mt-5 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-left dark:border-slate-800 dark:bg-slate-900">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Ledger Receipt Reference
                  </p>
                  <p className="truncate font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {receiptText}
                  </p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={copyReceipt}>
                  {copiedReceipt ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedReceipt ? 'Copied' : 'Copy'}
                </Button>
              </div>
            )}

            {summary.hasDiscrepancy &&
              canSeePrices &&
              summary.totalFinancialImpact !== undefined && (
                <div className="mt-5 rounded-2xl border border-rose-200 bg-rose-50/70 p-4 dark:border-rose-900/70 dark:bg-rose-950/30">
                  <p className="text-xs font-medium uppercase tracking-wide text-rose-700 dark:text-rose-300">
                    Financial Impact
                  </p>
                  <p className="mt-1 text-3xl font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                    {formatCurrency(summary.totalFinancialImpact, currency)}
                  </p>
                </div>
              )}

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
              {outcome.dispute && canViewDisputes && (
                <Link to={`/disputes/${outcome.dispute._id}`} className="w-full sm:w-auto">
                  <Button className="w-full">Open Dispute</Button>
                </Link>
              )}
              <Link to={`/purchase-orders/${outcome.shipment.poId}`} className="w-full sm:w-auto">
                <Button variant="outline" className="w-full">
                  View Purchase Order
                </Button>
              </Link>
              <Button
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={() => {
                  setOutcome(null);
                  setDraft(createEmptyDraft());
                  setShowResumeBanner(false);
                }}
              >
                Receive Another
              </Button>
            </div>
          </CardContent>
        </Card>
      </motion.div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-20 sm:pb-8">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-50">
            Receive Shipment
          </h1>
          <p className="text-xs text-slate-500 sm:text-sm">
            Step <span className="tabular-nums">{draft.step}</span> of 6 ·{' '}
            {STEP_LABELS[draft.step - 1]}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <PackageCheck className="h-3.5 w-3.5 text-indigo-600" />
          Draft saved
        </span>
      </div>

      {/* Offline session indicator */}
      {isOfflineSession && (
        <div className="flex items-center gap-2 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs font-medium text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span>
            Offline mode — counts and photos queue locally in IndexedDB and sync automatically once
            reconnected.
          </span>
        </div>
      )}

      {/* Resume Draft Banner */}
      {showResumeBanner && (
        <div
          role="region"
          aria-label="Saved draft notice"
          className="flex flex-col gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/80 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-indigo-900 dark:bg-indigo-950/40"
        >
          <div className="text-sm">
            <p className="font-semibold text-indigo-950 dark:text-indigo-100">
              Resume your draft{draft.deliveryNo ? ` (${draft.deliveryNo})` : ''}
            </p>
            <p className="text-xs text-indigo-700 dark:text-indigo-300">
              Step {draft.step} · {draft.uploadedEvidence.length} uploaded ·{' '}
              {draft.pendingBlobs.length} queued offline
            </p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => void discardDraft()}>
              Discard
            </Button>
            <Button size="sm" onClick={() => setShowResumeBanner(false)}>
              Continue Draft
            </Button>
          </div>
        </div>
      )}

      {/* Progress Stepper — short 12px labels without truncation */}
      <ol className="grid grid-cols-6 gap-1.5" aria-label="Receiving steps">
        {STEP_LABELS.map((label, idx) => {
          const stepNum = idx + 1;
          const active = stepNum === draft.step;
          const done = stepNum < draft.step;
          return (
            <li key={label} className="flex flex-col items-center gap-1">
              <button
                type="button"
                disabled={stepNum > draft.step && !selectedPO}
                onClick={() => {
                  if (stepNum <= draft.step || selectedPO) {
                    setDraft((p) => ({ ...p, step: stepNum }));
                  }
                }}
                aria-current={active ? 'step' : undefined}
                aria-label={`Step ${stepNum}: ${label}`}
                className={`h-2 w-full rounded-full transition-colors ${
                  active
                    ? 'bg-indigo-600'
                    : done
                      ? 'bg-indigo-300 dark:bg-indigo-800'
                      : 'bg-slate-200 dark:bg-slate-800'
                }`}
              />
              <span
                className={`text-center text-xs font-medium leading-tight ${
                  active
                    ? 'text-indigo-600 dark:text-indigo-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {label}
              </span>
            </li>
          );
        })}
      </ol>

      {/* Step Content */}
      <motion.div
        key={draft.step}
        initial={shouldReduceMotion ? false : { opacity: 0, x: 8 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.16, ease: 'easeOut' }}
      >
        {/* STEP 1: Select PO or Scan QR */}
        {draft.step === 1 && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <CardTitle>Select Purchase Order</CardTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[44px]"
                onClick={() => setScannerOpen((v) => !v)}
              >
                <QrCode className="h-4 w-4" />
                Scan QR
              </Button>
            </CardHeader>
            <CardContent className="space-y-4">
              {scannerOpen && (
                <Suspense fallback={<Skeleton className="h-48 w-full" />}>
                  <QrScannerPanel
                    onDetectedPoNumber={handleQrDetected}
                    onClose={() => setScannerOpen(false)}
                  />
                </Suspense>
              )}

              <Input
                value={poSearch}
                onChange={(e) => setPoSearch(e.target.value)}
                placeholder="Search by PO# or SKU…"
                aria-label="Filter purchase orders"
              />

              {posQuery.isLoading ? (
                <div className="space-y-2.5">
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : availablePOs.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">
                  No open purchase orders available for receiving.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {availablePOs.map((po) => {
                    const isSelected = po._id === draft.poId;
                    const supplierName =
                      typeof po.supplierId === 'object' && po.supplierId !== null
                        ? po.supplierId.name
                        : 'Supplier';
                    const isPoBlind =
                      user?.role === 'Warehouse' &&
                      Boolean(po.effectiveBlindReceiving ?? user?.blindReceiving);
                    const totalQty = po.lineItems.reduce((s, li) => s + (li.orderedQty ?? 0), 0);

                    return (
                      <button
                        key={po._id}
                        type="button"
                        onClick={() => selectPO(po)}
                        className={`flex min-h-[60px] w-full items-center justify-between rounded-2xl border p-4 text-left transition-colors ${
                          isSelected
                            ? 'border-indigo-600 bg-indigo-50/70 dark:border-indigo-500 dark:bg-indigo-950/40'
                            : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {po.poNumber}
                            </span>
                            <StatusBadge status={po.status} />
                            {isPoBlind && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                <EyeOff className="h-3 w-3" />
                                Blind count
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            {supplierName}
                            {!isPoBlind && totalQty > 0 && (
                              <>
                                {' '}
                                · <span className="tabular-nums">{totalQty}</span> units
                              </>
                            )}
                          </p>
                        </div>
                        {isPoBlind ? (
                          <span className="text-xs font-semibold text-slate-500">Blind</span>
                        ) : canSeePrices && po.totalValue !== undefined ? (
                          <span className="text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                            {formatCurrency(po.totalValue, currency)}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* STEP 2: Count Line Items */}
        {draft.step === 2 && selectedPO && (
          <Card>
            <CardHeader>
              <CardTitle>Count Received Units</CardTitle>
              {isBlindMode ? (
                <div className="mt-2 inline-flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  <EyeOff className="h-3.5 w-3.5" />
                  {livePreview.label}
                </div>
              ) : (
                <div
                  aria-live="polite"
                  className={`mt-2 inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                    !livePreview.allLinesEntered
                      ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      : livePreview.totalShort === 0 && livePreview.totalOver === 0
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  Live preview: {livePreview.label}
                </div>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              {selectedPO.lineItems.map((item) => {
                const prior = priorBySku.get(item.sku) ?? { received: 0, damaged: 0 };
                const current = draft.lines[item.sku] ?? {
                  sku: item.sku,
                  receivedQty: '' as const,
                  damagedQty: 0,
                  damageReason: '',
                  notes: '',
                };
                const hasExplicitQty = typeof current.receivedQty === 'number';
                const qtyNum = hasExplicitQty ? Number(current.receivedQty) : 0;
                const cumGood = prior.received - prior.damaged + (qtyNum - current.damagedQty);
                const ordered = item.orderedQty ?? 0;
                const diff = ordered - cumGood;

                return (
                  <div
                    key={item.sku}
                    className="space-y-3 rounded-2xl border border-slate-200/90 p-4 dark:border-slate-800"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                          {item.sku}
                        </p>
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {item.name}
                        </p>
                        {!isBlindMode && item.orderedQty !== undefined && (
                          <p className="text-xs text-slate-500">
                            Ordered{' '}
                            <span className="font-medium tabular-nums">{item.orderedQty}</span>
                            {prior.received > 0 && (
                              <>
                                {' '}
                                · Prior <span className="tabular-nums">{prior.received}</span>
                              </>
                            )}
                          </p>
                        )}
                      </div>

                      {!isBlindMode && item.orderedQty !== undefined && hasExplicitQty && (
                        <StatusBadge
                          status={diff === 0 ? 'Matched' : diff > 0 ? 'Discrepancy' : 'Partial'}
                          label={
                            diff === 0
                              ? 'Matched'
                              : diff > 0
                                ? `${diff} short`
                                : `${Math.abs(diff)} over`
                          }
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                        Received Qty
                      </span>
                      <QuantityStepper
                        label={`${item.sku} received quantity`}
                        value={current.receivedQty}
                        min={0}
                        onChange={(next) =>
                          setDraft((prev) => {
                            const hadAnySignature = Boolean(
                              prev.receiverSigUploaded ||
                              prev.driverSigUploaded ||
                              prev.driverRefused ||
                              prev.driverStatus,
                            );
                            return {
                              ...prev,
                              ...(hadAnySignature
                                ? {
                                    receiverSigUploaded: false,
                                    driverSigUploaded: false,
                                    receiverSigDataUrl: null,
                                    driverSigDataUrl: null,
                                    driverRefused: false,
                                    driverStatus: null,
                                    receiverSigHash: undefined,
                                    driverSigHash: undefined,
                                    signaturesAttestedHash: null,
                                    signaturesStale: true,
                                  }
                                : {}),
                              lines: {
                                ...prev.lines,
                                [item.sku]: {
                                  ...current,
                                  receivedQty: next,
                                  damagedQty:
                                    typeof next === 'number'
                                      ? Math.min(current.damagedQty, next)
                                      : 0,
                                },
                              },
                            };
                          })
                        }
                      />
                    </div>
                  </div>
                );
              })}

              {!step2Complete && (
                <p className="text-xs text-slate-500">
                  Enter an explicit physical count for each item (enter 0 if none arrived) to
                  continue.
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {/* STEP 3: Mark Damaged Items (stack layout matching Step 2) */}
        {draft.step === 3 && selectedPO && (
          <Card>
            <CardHeader>
              <CardTitle>Damaged Units &amp; Line Photos</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {selectedPO.lineItems.map((item) => {
                const current = draft.lines[item.sku] ?? {
                  sku: item.sku,
                  receivedQty: 0,
                  damagedQty: 0,
                  damageReason: '',
                  notes: '',
                };
                const receivedNum =
                  typeof current.receivedQty === 'number' ? current.receivedQty : 0;
                const skuPhotos = draft.uploadedEvidence.filter(
                  (e) => e.sku === item.sku && e.type === 'photo' && !e.voidedAt,
                );
                const skuPending = draft.pendingBlobs.filter(
                  (b) => b.sku === item.sku && b.type === 'photo',
                );
                const needsPhoto =
                  current.damagedQty > 0 && skuPhotos.length === 0 && skuPending.length === 0;

                return (
                  <div
                    key={item.sku}
                    className="space-y-3 rounded-2xl border border-slate-200/90 p-4 dark:border-slate-800"
                  >
                    <div>
                      <p className="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                        {item.sku}
                      </p>
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {item.name}
                      </p>
                      <p className="text-xs text-slate-500">
                        Received: <span className="font-medium tabular-nums">{receivedNum}</span>
                      </p>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                        Damaged Qty
                      </span>
                      <QuantityStepper
                        label={`${item.sku} damaged quantity`}
                        value={current.damagedQty}
                        min={0}
                        max={receivedNum}
                        onChange={(next) =>
                          setDraft((prev) => {
                            const hadAnySignature = Boolean(
                              prev.receiverSigUploaded ||
                              prev.driverSigUploaded ||
                              prev.driverRefused ||
                              prev.driverStatus,
                            );
                            return {
                              ...prev,
                              ...(hadAnySignature
                                ? {
                                    receiverSigUploaded: false,
                                    driverSigUploaded: false,
                                    receiverSigDataUrl: null,
                                    driverSigDataUrl: null,
                                    driverRefused: false,
                                    driverStatus: null,
                                    receiverSigHash: undefined,
                                    driverSigHash: undefined,
                                    signaturesAttestedHash: null,
                                    signaturesStale: true,
                                  }
                                : {}),
                              lines: {
                                ...prev.lines,
                                [item.sku]: {
                                  ...current,
                                  damagedQty: typeof next === 'number' ? next : 0,
                                },
                              },
                            };
                          })
                        }
                      />
                    </div>

                    {current.damagedQty > 0 && (
                      <div className="space-y-2.5 border-t border-slate-200/80 pt-3 dark:border-slate-800">
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                            Damage Reason Code
                          </label>
                          <select
                            aria-label={`${item.sku} damage reason`}
                            value={current.damageReason}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                lines: {
                                  ...prev.lines,
                                  [item.sku]: { ...current, damageReason: e.target.value },
                                },
                              }))
                            }
                            className="flex min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                          >
                            <option value="">Select reason…</option>
                            {DAMAGE_REASON_OPTIONS.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>

                        <Input
                          value={current.notes}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              lines: {
                                ...prev.lines,
                                [item.sku]: { ...current, notes: e.target.value },
                              },
                            }))
                          }
                          placeholder="Additional damage notes…"
                          aria-label={`${item.sku} damage notes`}
                        />

                        <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-rose-300 bg-rose-50/50 px-3 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
                          <Camera className="h-4 w-4" />
                          Attach damage photo for {item.sku} (required)
                          <input
                            data-testid={`upload-damage-photo-${item.sku}`}
                            type="file"
                            accept="image/*,.heic,.heif"
                            capture="environment"
                            className="sr-only"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleEvidenceFile(file, 'photo', item.sku);
                              e.target.value = '';
                            }}
                          />
                        </label>

                        {needsPhoto && (
                          <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                            At least 1 damage photo is required for {item.sku} before continuing.
                          </p>
                        )}

                        {(skuPhotos.length > 0 || skuPending.length > 0) && (
                          <div className="flex flex-wrap gap-2">
                            {skuPhotos.map((ev) => (
                              <StatusBadge key={ev._id} status={ev.severity} label={ev.filename} />
                            ))}
                            {skuPending.map((b) => (
                              <StatusBadge
                                key={b.id}
                                status="partial"
                                label={`${b.filename} (queued)`}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {/* STEP 4: Upload Invoice & Photos */}
        {draft.step === 4 && (
          <Card>
            <CardHeader>
              <CardTitle>Invoice &amp; Delivery Photos</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-indigo-300 bg-indigo-50/40 p-4 text-center transition-colors hover:bg-indigo-50 dark:border-indigo-800 dark:bg-indigo-950/20">
                  <Camera className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    Capture / Upload Photo
                  </span>
                  <span className="text-[11px] text-slate-500">
                    JPEG, PNG, WEBP, HEIC · Max 25 MB
                  </span>
                  <input
                    data-testid="upload-photo-input"
                    type="file"
                    accept="image/*,.heic,.heif"
                    capture="environment"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleEvidenceFile(file, 'photo');
                      e.target.value = '';
                    }}
                  />
                </label>

                <label className="flex min-h-[88px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 p-4 text-center transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900">
                  <Upload className="h-5 w-5 text-slate-600 dark:text-slate-300" />
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    Upload Invoice / Packing Slip
                  </span>
                  <span className="text-[11px] text-slate-500">PDF or image · Max 25 MB</span>
                  <input
                    data-testid="upload-invoice-input"
                    type="file"
                    accept=".pdf,application/pdf,image/*,.heic,.heif"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleEvidenceFile(file, 'invoice');
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              {uploadProgress !== null && (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Hashing &amp; uploading raw file…</span>
                    <span className="tabular-nums">{uploadProgress}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className="h-full bg-indigo-600 transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {dedupeBanner && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200">
                  Dedupe notice: {dedupeBanner}
                </div>
              )}

              {uploadError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                  {uploadError}
                </div>
              )}

              {draft.pendingBlobs.length > 0 && (
                <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                  <span>
                    <strong className="tabular-nums">{draft.pendingBlobs.length}</strong> file(s)
                    queued offline in IndexedDB
                  </span>
                  <Button size="sm" variant="outline" onClick={() => void retryPendingUploads()}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </Button>
                </div>
              )}

              {draft.uploadedEvidence.length > 0 && (
                <div className="space-y-2.5">
                  {draft.uploadedEvidence.map((ev) => (
                    <EvidenceCard
                      key={ev._id}
                      evidence={ev}
                      onVoidDraft={handleVoidDraftEvidence}
                      isVoiding={voidEvidenceMutation.isPending}
                    />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* STEP 5: Signatures + Count Attestation + Driver Refusal / Absence Sheet */}
        {draft.step === 5 && (
          <div className="space-y-4">
            <SignaturePad
              label="Receiver Signature"
              attestationSummary={attestationBannerText}
              attestationHash={countHashFull || undefined}
              signatureHash={draft.receiverSigHash}
              signerName={draft.receiverSignerName}
              onSignerNameChange={(name) => setDraft((p) => ({ ...p, receiverSignerName: name }))}
              initialDataUrl={draft.receiverSigDataUrl}
              isUploaded={draft.receiverSigUploaded && !isSignatureStale}
              isUploading={savingSigRole === 'receiver'}
              isStale={isSignatureStale}
              onSaveSignature={(png) => void handleSaveSignature('receiver', png)}
            />

            <SignaturePad
              label="Driver Signature"
              attestationSummary={attestationBannerText}
              attestationHash={countHashFull || undefined}
              signatureHash={draft.driverSigHash}
              signerName={draft.driverSignerName}
              onSignerNameChange={(name) => setDraft((p) => ({ ...p, driverSignerName: name }))}
              initialDataUrl={draft.driverSigDataUrl}
              isUploaded={draft.driverSigUploaded && !isSignatureStale}
              isUploading={savingSigRole === 'driver'}
              isStale={isSignatureStale}
              onSaveSignature={(png) => void handleSaveSignature('driver', png)}
            />

            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Driver unavailable / refused to sign
                  </p>
                  <p className="text-xs text-slate-500">
                    Record a signed refusal or absence reason if the driver cannot sign.
                  </p>
                </div>
                {draft.driverRefused && !isSignatureStale && (
                  <StatusBadge
                    status="partial"
                    label={draft.driverStatus === 'absent' ? 'Driver Absent' : 'Refusal Recorded'}
                  />
                )}
              </div>

              {draft.driverRefused && draft.driverRefusalReason && !isSignatureStale && (
                <p className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                  Recorded reason: {draft.driverRefusalReason}
                </p>
              )}

              <Button
                type="button"
                variant="outline"
                className="min-h-[44px] w-full"
                onClick={() => {
                  setDriverStatusChoice(draft.driverStatus === 'absent' ? 'absent' : 'refused');
                  setRefusalError('');
                  setRefusalFormOpen(true);
                }}
              >
                {draft.driverRefused && !isSignatureStale
                  ? 'Update Driver Refusal / Absence'
                  : 'Record Refusal'}
              </Button>
            </div>

            {/* Accessible Bottom/Modal Sheet for Driver Refusal / Absence */}
            {refusalFormOpen && (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="driver-status-sheet-title"
                className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-3 backdrop-blur-xs sm:items-center"
              >
                <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
                  <div>
                    <h2
                      id="driver-status-sheet-title"
                      className="text-base font-semibold text-slate-900 dark:text-slate-50"
                    >
                      Record Driver Status
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Logged to the tamper-evident delivery ledger with current count attestation.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDriverStatusChoice('refused')}
                      className={`min-h-[44px] rounded-xl border px-3 text-xs font-semibold transition-colors ${
                        driverStatusChoice === 'refused'
                          ? 'border-indigo-600 bg-indigo-50 text-indigo-800 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-200'
                          : 'border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      Refused to Sign
                    </button>
                    <button
                      type="button"
                      onClick={() => setDriverStatusChoice('absent')}
                      className={`min-h-[44px] rounded-xl border px-3 text-xs font-semibold transition-colors ${
                        driverStatusChoice === 'absent'
                          ? 'border-indigo-600 bg-indigo-50 text-indigo-800 dark:border-indigo-500 dark:bg-indigo-950/60 dark:text-indigo-200'
                          : 'border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-300'
                      }`}
                    >
                      Driver Absent
                    </button>
                  </div>

                  <div>
                    <label
                      htmlFor="driver-reason-select"
                      className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Reason *
                    </label>
                    <select
                      id="driver-reason-select"
                      aria-label="Driver refusal or absence reason category"
                      value={draft.driverReasonCategory}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, driverReasonCategory: e.target.value }))
                      }
                      className="flex min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    >
                      <option value="">Select reason…</option>
                      {DRIVER_REFUSAL_REASON_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="driver-reason-note"
                      className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Note / Details
                    </label>
                    <Input
                      id="driver-reason-note"
                      value={driverNoteInput}
                      onChange={(e) => setDriverNoteInput(e.target.value)}
                      placeholder="Dock gate time, carrier ID, or inspection note…"
                      aria-label="Driver signature refusal note"
                    />
                  </div>

                  {refusalError && (
                    <p className="text-xs font-medium text-rose-600">{refusalError}</p>
                  )}

                  <div className="flex gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-[44px] flex-1"
                      onClick={() => setRefusalFormOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      className="min-h-[44px] flex-1"
                      disabled={refuseSignatureMutation.isPending}
                      onClick={() => void handleRefuseDriverSignature()}
                    >
                      {refuseSignatureMutation.isPending ? 'Saving…' : 'Confirm Driver Status'}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* STEP 6: Review & Submit */}
        {draft.step === 6 && selectedPO && (
          <Card>
            <CardHeader>
              <CardTitle>Review &amp; Submit Delivery</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">
                    Delivery / BOL Number (from supplier paperwork) *
                  </label>
                  <Input
                    value={draft.deliveryNo}
                    onChange={(e) => setDraft((p) => ({ ...p, deliveryNo: e.target.value }))}
                    placeholder="e.g. BOL-88412"
                    aria-label="Delivery / BOL Number"
                  />
                  {duplicateDeliveryWarn?.duplicateOnPo && (
                    <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                      Warning: This delivery number already exists on {selectedPO.poNumber}. Verify
                      you are not double-entering the same paperwork.
                    </p>
                  )}
                  {!duplicateDeliveryWarn?.duplicateOnPo &&
                    duplicateDeliveryWarn?.duplicateInOrg && (
                      <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                        Warning: Delivery number already exists in your organization.
                      </p>
                    )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-500">
                    Carrier (Optional)
                  </label>
                  <Input
                    value={draft.carrier}
                    onChange={(e) => setDraft((p) => ({ ...p, carrier: e.target.value }))}
                    placeholder="FreightLine Express"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">
                  Receiving Notes
                </label>
                <Input
                  value={draft.notes}
                  onChange={(e) => setDraft((p) => ({ ...p, notes: e.target.value }))}
                  placeholder="Dock observations, seal numbers…"
                />
              </div>

              {/* Line-by-line review cards (SKU on its own dedicated row so tokens never wrap mid-word) */}
              <div className="divide-y divide-slate-200/80 overflow-hidden rounded-2xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {selectedPO.lineItems.map((poItem) => {
                  const entry = draft.lines[poItem.sku];
                  const rcv = typeof entry?.receivedQty === 'number' ? entry.receivedQty : 0;
                  const dmg = entry?.damagedQty ?? 0;
                  return (
                    <div key={poItem.sku} className="space-y-1.5 bg-white p-3.5 dark:bg-slate-900">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                          {poItem.sku}
                        </span>
                        <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          {poItem.name}
                        </span>
                      </div>
                      <div
                        className={`grid gap-2 text-xs ${
                          !isBlindMode ? 'grid-cols-3' : 'grid-cols-2'
                        }`}
                      >
                        {!isBlindMode && (
                          <div className="rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950/60">
                            <span className="block text-[10px] text-slate-500">Ordered</span>
                            <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">
                              {poItem.orderedQty}
                            </span>
                          </div>
                        )}
                        <div className="rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950/60">
                          <span className="block text-[10px] text-slate-500">Received</span>
                          <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {rcv}
                          </span>
                        </div>
                        <div className="rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950/60">
                          <span className="block text-[10px] text-slate-500">Damaged</span>
                          <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">
                            {dmg}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Evidence & Signature summary ("X photos/documents + Y signature(s)") */}
              {(() => {
                const nonSigCount =
                  draft.uploadedEvidence.filter((e) => e.type !== 'signature' && !e.voidedAt)
                    .length + draft.pendingBlobs.length;
                const sigCount =
                  (draft.receiverSigUploaded ? 1 : 0) + (draft.driverSigUploaded ? 1 : 0);
                const flaggedCount = draft.uploadedEvidence.filter(
                  (e) => !e.voidedAt && e.suspiciousFlags.length > 0,
                ).length;

                return (
                  <div className="space-y-2 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 text-sm dark:border-slate-800 dark:bg-slate-950/60">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      {selectedPO.poNumber}
                      {!isBlindMode && ` · ${livePreview.label}`}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                        <span className="tabular-nums">{nonSigCount}</span>{' '}
                        {nonSigCount === 1 ? 'photo/document' : 'photos/documents'} +{' '}
                        <span className="tabular-nums">{sigCount}</span>{' '}
                        {sigCount === 1 ? 'signature' : 'signatures'}
                      </span>
                      {flaggedCount > 0 && (
                        <StatusBadge status="partial" label={`${flaggedCount} flagged`} />
                      )}
                      {draft.driverRefused && !isSignatureStale && (
                        <StatusBadge
                          status="partial"
                          label={
                            draft.driverStatus === 'absent' ? 'Driver absent' : 'Driver refused'
                          }
                        />
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Required Two-Option Delivery Completion Choice (NO default) */}
              <div
                role="radiogroup"
                aria-label="Delivery completion status"
                className="space-y-2.5"
              >
                <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Delivery Completion Status (required before submit) *
                </p>

                <label
                  className={`flex min-h-[56px] cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                    draft.deliveryCompletion === 'partial'
                      ? 'border-indigo-600 bg-indigo-50/70 dark:border-indigo-500 dark:bg-indigo-950/40'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="deliveryCompletion"
                    value="partial"
                    checked={draft.deliveryCompletion === 'partial'}
                    onChange={() => setDraft((p) => ({ ...p, deliveryCompletion: 'partial' }))}
                    className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
                  />
                  <div>
                    <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                      More deliveries expected
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      Shortages stay open for remaining shipments; only damage or overage disputes
                      immediately.
                    </span>
                  </div>
                </label>

                <label
                  className={`flex min-h-[56px] cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                    draft.deliveryCompletion === 'final'
                      ? 'border-indigo-600 bg-indigo-50/70 dark:border-indigo-500 dark:bg-indigo-950/40'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="deliveryCompletion"
                    value="final"
                    checked={draft.deliveryCompletion === 'final'}
                    onChange={() => setDraft((p) => ({ ...p, deliveryCompletion: 'final' }))}
                    className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
                  />
                  <div>
                    <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                      This is the final delivery
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      Closes expected units for this shipment and opens a shortage dispute if counts
                      fall short.
                    </span>
                  </div>
                </label>
              </div>

              {needsLowPhotoReason && (
                <div className="space-y-1.5 rounded-2xl border border-amber-200 bg-amber-50/80 p-3.5 dark:border-amber-900 dark:bg-amber-950/40">
                  <label
                    htmlFor="low-photo-reason"
                    className="block text-xs font-semibold text-amber-950 dark:text-amber-200"
                  >
                    Reason for fewer than {minDeliveryPhotos} delivery photo(s) (required by org
                    policy)
                  </label>
                  <Input
                    id="low-photo-reason"
                    value={draft.lowPhotoReason ?? ''}
                    onChange={(e) => setDraft((p) => ({ ...p, lowPhotoReason: e.target.value }))}
                    placeholder="e.g., Camera malfunction at dock gate 2; supervisor verified load"
                    className="min-h-[44px] bg-white dark:bg-slate-950"
                  />
                </div>
              )}

              {missingSubmitReasons.length > 0 && (
                <div
                  role="alert"
                  aria-live="polite"
                  className="space-y-1.5 rounded-2xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <p className="font-semibold">Complete before submitting:</p>
                  <ul className="list-disc space-y-1 pl-4">
                    {missingSubmitReasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </div>
              )}

              {submitError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                  {submitError}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </motion.div>

      {/* Bottom Wizard Navigation */}
      <div className="flex items-center justify-between gap-3 pt-2">
        <div className="flex gap-2">
          {draft.step > 1 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setDraft((p) => ({ ...p, step: Math.max(1, p.step - 1) }))}
            >
              <ChevronLeft className="h-4 w-4" />
              Back
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              onClick={() => void discardDraft()}
              aria-label="Reset wizard"
            >
              <Trash2 className="h-4 w-4" />
              Reset
            </Button>
          )}
        </div>

        {draft.step < 6 ? (
          <Button
            type="button"
            disabled={!canContinue}
            onClick={async () => {
              if (draft.step === 1 && selectedPO) {
                try {
                  await ensureServerDraft(selectedPO._id);
                } catch {
                  // Offline resilience: still let user advance
                }
              }
              setDraft((p) => ({ ...p, step: Math.min(6, p.step + 1) }));
            }}
          >
            Continue
            <ChevronRight className="h-4 w-4" />
          </Button>
        ) : (
          <Button type="button" disabled={!canSubmitFinal} onClick={() => void handleFinalSubmit()}>
            {submitMutation.isPending ? 'Submitting…' : 'Submit Delivery'}
          </Button>
        )}
      </div>
    </div>
  );
}
