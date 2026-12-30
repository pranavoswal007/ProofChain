import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  ImageOff,
  KeyRound,
  Lock,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  Upload,
  WifiOff,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  SupplierApiError,
  supplierClient,
  type SupplierDisputeDTO,
  type SupplierTimelineItemDTO,
} from '@/api/supplierClient';
import { computeSlaDisplay, computeServerClockOffsetMs } from '@/lib/sla';
import {
  cn,
  formatCurrency,
  formatDateTimeOrgAndUtc,
  formatEvidenceDisplayName,
} from '@/lib/utils';

type PortalStage = 'booting' | 'needs_token' | 'active' | 'expired_or_revoked' | 'offline';
type SupplierAction =
  | 'acknowledge'
  | 'accept_liability'
  | 'contest'
  | 'propose_replacement'
  | 'propose_credit'
  | 'accept_resolution';

const CONTEST_REASONS = [
  { value: 'count_verified_at_dispatch', label: 'Count verified at dispatch' },
  { value: 'carrier_transit_damage', label: 'Damage occurred in third-party transit' },
  { value: 'packing_list_mismatch', label: 'Packing slip / SKU mismatch' },
  { value: 'quality_within_tolerance', label: 'Quality within contract tolerance' },
  { value: 'other', label: 'Other documented reason' },
] as const;

function parseFragmentToken(): string | null {
  const hash = window.location.hash;
  if (!hash || hash.length < 2) return null;
  const raw = hash.slice(1);
  if (raw.startsWith('token=')) {
    const params = new URLSearchParams(raw);
    return params.get('token');
  }
  return decodeURIComponent(raw);
}

function SupplierEvidenceThumb({
  evidenceId,
  alt,
  mimeType,
  variant,
}: {
  evidenceId: string;
  alt: string;
  mimeType: string;
  variant?: 'preview' | 'original';
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const isNonImage = Boolean(mimeType && !mimeType.startsWith('image/'));

  useEffect(() => {
    if (isNonImage) return;
    let alive = true;
    let created: string | null = null;
    supplierClient
      .fetchEvidenceBlob(evidenceId, variant)
      .then((blob) => {
        if (!alive) return;
        created = URL.createObjectURL(blob);
        setBlobUrl(created);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });

    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [evidenceId, variant, isNonImage]);

  return (
    <div className="flex h-28 w-full items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
      {isNonImage ? (
        <FileText className="h-6 w-6" aria-label={alt} />
      ) : failed || !blobUrl ? (
        <ImageOff className="h-5 w-5" aria-label={alt} />
      ) : (
        <img
          src={blobUrl}
          alt={alt}
          loading="lazy"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

export function SupplierPortalApp() {
  const qc = useQueryClient();
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [stage, setStage] = useState<PortalStage>('booting');
  const [manualCode, setManualCode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Step-up UI state
  const [stepUpCode, setStepUpCode] = useState('');
  const [stepUpHint, setStepUpHint] = useState<string | null>(null);
  const [stepUpErr, setStepUpErr] = useState<string | null>(null);

  // Response form state
  const [action, setAction] = useState<SupplierAction>('acknowledge');
  const [responderName, setResponderName] = useState('');
  const [attested, setAttested] = useState(false);
  const [contestReasonCode, setContestReasonCode] = useState('count_verified_at_dispatch');
  const [message, setMessage] = useState('');
  const [replacementQty, setReplacementQty] = useState('1');
  const [promisedDate, setPromisedDate] = useState(
    new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
  );
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  // Counter-evidence upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [uploadOk, setUploadOk] = useState<string | null>(null);

  // Timeline state
  const [tlFilter, setTlFilter] = useState<'All' | 'Evidence' | 'Supplier'>('All');
  const [copiedHash, setCopiedHash] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  // Strip fragment BEFORE any other work, exchange token once (StrictMode-safe via ref), or resume live session on reload
  const bootPromiseRef = useRef<Promise<{ nextStage: PortalStage; errorMessage?: string }> | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!bootPromiseRef.current) {
      const fragmentToken = parseFragmentToken();
      if (fragmentToken) {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.search}`,
        );
      }
      bootPromiseRef.current = (async (): Promise<{
        nextStage: PortalStage;
        errorMessage?: string;
      }> => {
        try {
          if (fragmentToken) {
            await supplierClient.exchangeSession(fragmentToken);
          } else {
            await supplierClient.getDispute();
          }
          return { nextStage: 'active' };
        } catch (err) {
          if (err instanceof SupplierApiError) {
            if (err.status === 0 || err.code === 'NETWORK_ERROR') {
              return { nextStage: 'offline' };
            }
            if (fragmentToken) {
              return { nextStage: 'expired_or_revoked', errorMessage: err.message };
            }
            return { nextStage: 'needs_token' };
          }
          return { nextStage: 'needs_token' };
        }
      })();
    }

    let cancelled = false;
    void bootPromiseRef.current.then(({ nextStage, errorMessage }) => {
      if (cancelled) return;
      if (errorMessage) setAuthError(errorMessage);
      setStage(nextStage);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const disputeQuery = useQuery({
    queryKey: ['supplier-portal-dispute'],
    queryFn: () => supplierClient.getDispute(),
    enabled: stage === 'active',
    retry: false,
  });

  const timelineQuery = useQuery({
    queryKey: ['supplier-portal-timeline'],
    queryFn: () => supplierClient.getTimeline(),
    enabled: stage === 'active',
    retry: false,
  });

  const verifyQuery = useQuery({
    queryKey: ['supplier-portal-verify'],
    queryFn: () => supplierClient.verifyChain(),
    enabled: stage === 'active',
    retry: false,
  });

  useEffect(() => {
    const err = disputeQuery.error ?? timelineQuery.error;
    if (err instanceof SupplierApiError) {
      if (err.status === 401) setStage('expired_or_revoked');
      else if (err.status === 0) setStage('offline');
    }
  }, [disputeQuery.error, timelineQuery.error]);

  const exchangeMut = useMutation({
    mutationFn: (rawToken: string) => supplierClient.exchangeSession(rawToken),
    onSuccess: () => {
      setAuthError(null);
      setManualCode('');
      setStage('active');
      void qc.invalidateQueries({ queryKey: ['supplier-portal-dispute'] });
    },
    onError: (err) => {
      if (err instanceof SupplierApiError && err.status === 0) {
        setStage('offline');
        return;
      }
      setAuthError(err instanceof Error ? err.message : 'Invalid or expired access code.');
      setStage('expired_or_revoked');
    },
  });

  const stepUpReqMut = useMutation({
    mutationFn: () => supplierClient.requestStepUp(),
    onSuccess: (res) => {
      setStepUpErr(null);
      setStepUpHint(
        res.devCode
          ? `Verification code sent (sandbox code: ${res.devCode})`
          : 'A 6-digit verification code has been sent to your registered email.',
      );
    },
    onError: (err) => {
      setStepUpErr(err instanceof Error ? err.message : 'Unable to send verification code.');
    },
  });

  const stepUpVerMut = useMutation({
    mutationFn: (code: string) => supplierClient.verifyStepUp(code),
    onSuccess: () => {
      setStepUpErr(null);
      setStepUpHint('Step-up verified for this session.');
      setStepUpCode('');
      void qc.invalidateQueries({ queryKey: ['supplier-portal-dispute'] });
    },
    onError: (err) => {
      setStepUpErr(err instanceof Error ? err.message : 'Incorrect verification code.');
    },
  });

  const actionMut = useMutation({
    mutationFn: supplierClient.performAction,
    onSuccess: (updated: SupplierDisputeDTO) => {
      setActionErr(null);
      setActionSuccess('Response recorded on the verification ledger.');
      qc.setQueryData(['supplier-portal-dispute'], updated);
      void qc.invalidateQueries({ queryKey: ['supplier-portal-timeline'] });
    },
    onError: (err) => {
      if (err instanceof SupplierApiError && err.status === 401) {
        setStage('expired_or_revoked');
        return;
      }
      setActionErr(err instanceof Error ? err.message : 'Could not record response.');
    },
  });

  const uploadMut = useMutation({
    mutationFn: async (file: File) => {
      setUploadProgress(5);
      const mime = file.type;
      const evType: 'photo' | 'invoice' | 'document' =
        mime === 'application/pdf' ? 'document' : 'photo';
      return supplierClient.uploadCounterEvidenceWithProgress({ file, type: evType }, (pct) =>
        setUploadProgress(pct),
      );
    },
    onSuccess: (uploaded) => {
      setUploadErr(null);
      setUploadOk(`Uploaded ${uploaded.filename} (sha256:${uploaded.sha256.slice(0, 12)}…)`);
      setSelectedFile(null);
      void qc.invalidateQueries({ queryKey: ['supplier-portal-dispute'] });
      void qc.invalidateQueries({ queryKey: ['supplier-portal-timeline'] });
    },
    onError: (err) => {
      setUploadProgress(0);
      setUploadErr(
        err instanceof Error ? err.message : 'Upload failed — check file format and retry.',
      );
    },
  });

  const dispute = disputeQuery.data;
  const currency = dispute?.currency ?? 'INR';
  const offsetMs = computeServerClockOffsetMs(dispute?.serverNow);
  const slaDisplay = dispute?.slaDeadline ? computeSlaDisplay(dispute.slaDeadline, offsetMs) : null;

  const filteredTimeline = (timelineQuery.data?.items ?? []).filter(
    (item: SupplierTimelineItemDTO) => {
      if (tlFilter === 'Evidence') return item.type.startsWith('EVIDENCE_');
      if (tlFilter === 'Supplier') return item.type.startsWith('SUPPLIER_');
      return true;
    },
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <header className="border-b border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <span className="block text-sm font-semibold">ProofChain</span>
              <span className="block text-[11px] text-slate-500">Supplier Dispute Portal</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-6">
        {stage === 'booting' && (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
            Validating secure portal session…
          </div>
        )}

        {(stage === 'needs_token' || stage === 'expired_or_revoked') && (
          <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-5 w-5 text-indigo-600" aria-hidden="true" />
              <h1 className="text-lg font-semibold">
                {stage === 'expired_or_revoked'
                  ? 'Access Link Expired or Revoked'
                  : 'Enter Portal Access Code'}
              </h1>
            </div>
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
              {authError ??
                'Paste the opaque access token from your dispute notification link to open a secure scoped session.'}
            </p>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (manualCode.trim().length >= 16) {
                  exchangeMut.mutate(manualCode.trim());
                }
              }}
            >
              <label htmlFor="portal-access-code" className="block text-xs font-medium">
                Access code
              </label>
              <input
                id="portal-access-code"
                type="password"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="Paste your access token…"
                className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                disabled={exchangeMut.isPending || manualCode.trim().length < 16}
                className="flex min-h-[44px] w-full items-center justify-center rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {exchangeMut.isPending ? 'Verifying…' : 'Open Dispute Portal'}
              </button>
            </form>
          </div>
        )}

        {stage === 'offline' && (
          <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
            <WifiOff className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
            <h1 className="mt-3 text-lg font-semibold">You are offline</h1>
            <p className="mt-1 text-sm text-slate-500">
              Unable to reach the ProofChain verification server. Check your connection and retry.
            </p>
            <button
              type="button"
              onClick={() => {
                setStage('booting');
                void disputeQuery.refetch().then(() => setStage('active'));
              }}
              className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white"
            >
              <RefreshCw className="h-4 w-4" />
              Retry connection
            </button>
          </div>
        )}

        {stage === 'active' && dispute && (
          <>
            {/* Overview Card */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl font-semibold">
                      {dispute.poNumber}
                      {dispute.deliveryNo ? ` · ${dispute.deliveryNo}` : ''}
                    </h1>
                    <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                      {dispute.status}
                    </span>
                    {slaDisplay && (
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-xs font-medium',
                          slaDisplay.tone === 'discrepancy'
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                            : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
                        )}
                      >
                        {slaDisplay.label}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                    Vendor: {dispute.supplierName} · SLA{' '}
                    {formatDateTimeOrgAndUtc(dispute.slaDeadline).local}
                  </p>
                </div>

                {verifyQuery.data && (
                  <div
                    aria-live="polite"
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium',
                      verifyQuery.data.valid
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                        : 'bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300',
                    )}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {verifyQuery.data.valid ? 'Ledger attested valid' : 'Verification alert'}
                  </div>
                )}
              </div>

              <p className="mt-4 text-sm text-slate-700 dark:text-slate-300">{dispute.reason}</p>

              {/* Financial summary */}
              <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/50">
                <div>
                  <span className="block text-xs text-slate-600 dark:text-slate-300">
                    Claim Ex-Tax
                  </span>
                  <span className="text-base font-semibold tabular-nums">
                    {formatCurrency(dispute.financialSummary?.exTax ?? 0, currency)}
                  </span>
                </div>
                <div>
                  <span className="block text-xs text-slate-600 dark:text-slate-300">GST</span>
                  <span className="text-base font-semibold tabular-nums">
                    {formatCurrency(dispute.financialSummary?.taxTotal ?? 0, currency)}
                  </span>
                </div>
                <div>
                  <span className="block text-xs text-slate-600 dark:text-slate-300">
                    Total Claim Incl. Tax
                  </span>
                  <span className="text-base font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                    {formatCurrency(dispute.financialSummary?.inclTax ?? 0, currency)}
                  </span>
                </div>
              </div>

              {/* Line items */}
              <div className="mt-4 divide-y divide-slate-200/80 rounded-xl border border-slate-200/80 dark:divide-slate-800 dark:border-slate-800">
                {dispute.discrepancies.map((line) => (
                  <div
                    key={line.sku}
                    className="flex flex-col gap-1 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <span className="font-mono text-xs font-semibold">{line.sku}</span>
                      <span className="ml-2 text-xs text-slate-500">{line.name}</span>
                      <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                        Ordered {line.orderedQty} · Good {line.goodQty} · Damaged {line.damagedQty}
                      </p>
                    </div>
                    <span className="text-sm font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                      {formatCurrency(line.totalInclTax ?? line.financialImpact ?? 0, currency)}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {/* Step-up Verification if Required */}
            {dispute.stepUpRequired && !dispute.stepUpVerified && (
              <section className="rounded-2xl border border-amber-300 bg-amber-50/70 p-5 dark:border-amber-800 dark:bg-amber-950/30">
                <div className="flex items-start gap-2.5">
                  <Lock className="mt-0.5 h-5 w-5 text-amber-700 dark:text-amber-300" />
                  <div className="flex-1 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                        Additional 6-digit verification required
                      </h2>
                      <p className="text-xs text-amber-900/90 dark:text-amber-200">
                        Accepting liability or accepting a proposed resolution requires confirming a
                        6-digit step-up code.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={stepUpReqMut.isPending}
                        onClick={() => stepUpReqMut.mutate()}
                        className="min-h-[44px] rounded-xl bg-amber-700 px-3.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
                      >
                        {stepUpReqMut.isPending ? 'Sending…' : 'Send 6-digit code'}
                      </button>

                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={stepUpCode}
                        onChange={(e) => setStepUpCode(e.target.value)}
                        placeholder="6-digit code"
                        aria-label="Enter 6-digit verification code"
                        className="h-11 w-36 rounded-xl border border-amber-300 bg-white px-3 text-sm tabular-nums dark:border-amber-700 dark:bg-slate-900"
                      />

                      <button
                        type="button"
                        disabled={stepUpVerMut.isPending || !/^\d{6}$/.test(stepUpCode.trim())}
                        onClick={() => stepUpVerMut.mutate(stepUpCode.trim())}
                        className="min-h-[44px] rounded-xl border border-amber-700 px-3.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 dark:text-amber-100"
                      >
                        Verify code
                      </button>
                    </div>

                    {stepUpHint && (
                      <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                        {stepUpHint}
                      </p>
                    )}
                    {stepUpErr && (
                      <p
                        role="alert"
                        className="text-xs font-medium text-rose-700 dark:text-rose-300"
                      >
                        {stepUpErr}
                      </p>
                    )}
                  </div>
                </div>
              </section>
            )}

            {/* Supplier Response + Counter Evidence Grid */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {dispute.status !== 'Resolved' && (
                <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <h2 className="text-base font-semibold">Submit Response</h2>
                  <form
                    className="mt-4 space-y-3.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setActionSuccess(null);
                      setActionErr(null);
                      actionMut.mutate({
                        action,
                        responderName: responderName.trim(),
                        attested: true,
                        ...(action === 'contest' ? { contestReasonCode } : {}),
                        ...(message.trim() ? { message: message.trim() } : {}),
                        ...(action === 'propose_replacement'
                          ? {
                              replacementQty: Math.max(
                                1,
                                Number.parseInt(replacementQty || '1', 10),
                              ),
                              promisedDate: new Date(`${promisedDate}T00:00:00.000Z`).toISOString(),
                            }
                          : {}),
                      });
                    }}
                  >
                    <div>
                      <label htmlFor="sup-action" className="mb-1 block text-xs font-medium">
                        Response Action
                      </label>
                      <select
                        id="sup-action"
                        value={action}
                        onChange={(e) => setAction(e.target.value as SupplierAction)}
                        className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="acknowledge">Acknowledge receipt of dispute</option>
                        <option value="accept_liability">Accept discrepancy liability</option>
                        <option value="contest">Contest discrepancy with reason</option>
                        <option value="propose_replacement">Propose replacement shipment</option>
                        <option value="propose_credit">Propose credit note</option>
                        {dispute.proposedResolution && (
                          <option value="accept_resolution">
                            Accept buyer resolution proposal
                          </option>
                        )}
                      </select>
                    </div>

                    {action === 'contest' && (
                      <div>
                        <label
                          htmlFor="sup-contest-reason"
                          className="mb-1 block text-xs font-medium"
                        >
                          Contest Reason Code
                        </label>
                        <select
                          id="sup-contest-reason"
                          value={contestReasonCode}
                          onChange={(e) => setContestReasonCode(e.target.value)}
                          className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                        >
                          {CONTEST_REASONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {action === 'propose_replacement' && (
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="sup-rep-qty" className="mb-1 block text-xs font-medium">
                            Replacement Qty
                          </label>
                          <input
                            id="sup-rep-qty"
                            type="number"
                            min={1}
                            value={replacementQty}
                            onChange={(e) => setReplacementQty(e.target.value)}
                            className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                          />
                        </div>
                        <div>
                          <label htmlFor="sup-rep-date" className="mb-1 block text-xs font-medium">
                            Promised Dispatch Date
                          </label>
                          <input
                            id="sup-rep-date"
                            type="date"
                            value={promisedDate}
                            onChange={(e) => setPromisedDate(e.target.value)}
                            className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="sup-responder-name"
                        className="mb-1 block text-xs font-medium"
                      >
                        Your Full Name
                      </label>
                      <input
                        id="sup-responder-name"
                        required
                        minLength={2}
                        value={responderName}
                        onChange={(e) => setResponderName(e.target.value)}
                        placeholder="Authorized vendor representative"
                        className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label htmlFor="sup-message" className="mb-1 block text-xs font-medium">
                        Notes / Dispatch Reference
                      </label>
                      <textarea
                        id="sup-message"
                        rows={3}
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder="Provide dispatch slip numbers or explanation…"
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>

                    <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-700">
                      <input
                        type="checkbox"
                        checked={attested}
                        onChange={(e) => setAttested(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600"
                      />
                      <span>
                        I attest that I am authorized to respond on behalf of{' '}
                        <strong>{dispute.supplierName}</strong> and that this statement will be
                        permanently recorded.
                      </span>
                    </label>

                    {actionErr && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-xl bg-rose-50 p-3 text-xs text-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
                      >
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{actionErr}</span>
                      </div>
                    )}
                    {actionSuccess && (
                      <div
                        role="status"
                        className="rounded-xl bg-emerald-50 p-3 text-xs font-medium text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                      >
                        {actionSuccess}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={actionMut.isPending || !attested || responderName.trim().length < 2}
                      className="flex min-h-[44px] w-full items-center justify-center rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {actionMut.isPending ? 'Recording…' : 'Submit Attested Response'}
                    </button>
                  </form>
                </section>
              )}

              {/* Counter-evidence original-bytes uploader */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-base font-semibold">Upload Supporting Proof</h2>
                <p className="mt-1 text-xs text-slate-500">
                  Files are uploaded using original bytes for SHA-256 verification and cannot be
                  removed once submitted.
                </p>

                <div className="mt-4 space-y-3">
                  <label
                    htmlFor="supplier-counter-file"
                    className="flex min-h-[100px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:bg-slate-800/40"
                  >
                    <Upload className="h-5 w-5 text-indigo-600" aria-hidden="true" />
                    <span className="mt-2 text-xs font-medium">
                      {selectedFile
                        ? `${selectedFile.name} (${Math.ceil(selectedFile.size / 1024)} KB)`
                        : 'Select JPEG, PNG, HEIC, or PDF document (Max 25 MB)'}
                    </span>
                    <input
                      id="supplier-counter-file"
                      type="file"
                      accept="image/jpeg,image/png,image/heic,application/pdf"
                      className="sr-only"
                      onChange={(e) => {
                        setUploadErr(null);
                        setUploadOk(null);
                        const chosen = e.target.files?.[0] ?? null;
                        if (chosen && chosen.size > 25 * 1024 * 1024) {
                          setSelectedFile(null);
                          setUploadErr(
                            'File exceeds the 25 MB maximum upload limit. Please choose a smaller file.',
                          );
                          e.target.value = '';
                          return;
                        }
                        setSelectedFile(chosen);
                      }}
                    />
                  </label>

                  {uploadProgress > 0 && uploadProgress < 100 && (
                    <div className="space-y-1">
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div
                          className="h-full bg-indigo-600 transition-all"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        Uploading {uploadProgress}%…
                      </p>
                    </div>
                  )}

                  {uploadErr && (
                    <div
                      role="alert"
                      className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-200"
                    >
                      {uploadErr}
                    </div>
                  )}
                  {uploadOk && (
                    <div
                      role="status"
                      className="rounded-xl bg-emerald-50 p-3 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                    >
                      {uploadOk}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={!selectedFile || uploadMut.isPending}
                    onClick={() => {
                      if (selectedFile) uploadMut.mutate(selectedFile);
                    }}
                    className="flex min-h-[44px] w-full items-center justify-center rounded-xl border border-slate-200 bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:border-slate-700 dark:bg-indigo-600 dark:hover:bg-indigo-700"
                  >
                    {uploadMut.isPending
                      ? 'Uploading…'
                      : uploadErr
                        ? 'Retry Upload'
                        : 'Attach Proof to Dispute'}
                  </button>
                </div>
              </section>
            </div>

            {/* Shared Evidence Gallery */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-base font-semibold">
                Shared Evidence ({dispute.evidence.length})
              </h2>
              {dispute.evidence.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500">
                  No shared evidence files attached yet.
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {dispute.evidence.map((ev) => (
                    <div
                      key={ev._id}
                      className="rounded-2xl border border-slate-200/80 p-3 dark:border-slate-800"
                    >
                      <SupplierEvidenceThumb
                        evidenceId={ev._id}
                        alt={formatEvidenceDisplayName(ev)}
                        mimeType={ev.previewUrl ? 'image/jpeg' : ev.mimeType}
                        variant={ev.previewUrl ? 'preview' : 'original'}
                      />
                      <div className="mt-2.5 space-y-1">
                        <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                          {formatEvidenceDisplayName(ev)}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">
                          Uploaded by {ev.uploadedByLabel}
                        </p>
                        <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                          sha256:{ev.sha256.slice(0, 14)}…
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Shared Timeline */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-base font-semibold">Shared Dispute Timeline</h2>
                <div role="group" aria-label="Filter shared timeline" className="flex gap-2">
                  {(['All', 'Evidence', 'Supplier'] as const).map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      aria-pressed={tlFilter === chip}
                      onClick={() => setTlFilter(chip)}
                      className={cn(
                        'min-h-[36px] rounded-xl border px-3 text-xs font-medium',
                        tlFilter === chip
                          ? 'border-indigo-600 bg-indigo-600 text-white'
                          : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-300',
                      )}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4 space-y-3">
                {filteredTimeline.map((item) => {
                  const ts = formatDateTimeOrgAndUtc(item.timestamp);
                  return (
                    <article
                      key={item._id}
                      className="rounded-xl border border-slate-200/80 p-3.5 dark:border-slate-800"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium">
                          #{item.displayIndex} · {item.actorLabel}
                        </span>
                        <time
                          dateTime={item.timestamp}
                          title={`UTC: ${ts.utc}`}
                          className="text-slate-600 dark:text-slate-300"
                        >
                          {ts.local}
                        </time>
                      </div>
                      <p className="mt-1 text-sm">{item.summary}</p>
                      {item.body && (
                        <blockquote className="mt-2 rounded-lg border-l-2 border-indigo-400 bg-slate-50 px-3 py-1.5 text-xs dark:bg-slate-950/60">
                          {item.body}
                        </blockquote>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(item.shortHash);
                            setCopiedHash(item.shortHash);
                            window.setTimeout(() => setCopiedHash(null), 1500);
                          } catch {
                            // Ignored in non-HTTPS test context
                          }
                        }}
                        className="mt-2 inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
                      >
                        {copiedHash === item.shortHash ? (
                          <Check className="h-3 w-3 text-emerald-600" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {item.shortHash}
                      </button>
                    </article>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
