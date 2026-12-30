import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  Copy,
  Link2,
  Lock,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '@/api/client';
import {
  useAddDisputeComment,
  useDispute,
  useDisputeOutbox,
  useDisputeTransition,
  useIssueMagicLink,
  usePOTimeline,
  usePOVerify,
  useProposeResolution,
  useReopenDispute,
  useResendDisputeOutbox,
  useResolveDispute,
  useRevokeMagicLinks,
  useShareDisputeComment,
  useShipmentEvidence,
} from '@/api/hooks';
import { AnchorAttestationCard } from '@/components/disputes/AnchorAttestationCard';
import { CommentComposer } from '@/components/disputes/CommentComposer';
import { EvidenceTimeline, type TimelineFilter } from '@/components/disputes/EvidenceTimeline';
import { IntegrityGateBanner } from '@/components/disputes/IntegrityGateBanner';
import { ResolutionDialog } from '@/components/disputes/ResolutionDialog';
import { SlaCountdownChip } from '@/components/disputes/SlaCountdownChip';
import { VerifyIntegrityPanel } from '@/components/disputes/VerifyIntegrityPanel';
import { AuthImage } from '@/components/ui/AuthImage';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';
import {
  cn,
  formatCurrency,
  formatDateTimeOrgAndUtc,
  formatEvidenceDisplayName,
} from '@/lib/utils';

const LIFECYCLE_STEPS = [
  'Open',
  'Supplier Notified',
  'Supplier Responded',
  'Under Review',
  'Resolved',
] as const;

const UNDER_REVIEW_REASONS = [
  { value: 'initial_triage', label: 'Initial discrepancy triage' },
  { value: 'evidence_audit', label: 'Audit photos & EXIF metadata' },
  { value: 'warehouse_recount', label: 'Verify warehouse physical recount' },
  { value: 'finance_hold_review', label: 'Review AP payment hold impact' },
  { value: 'supplier_follow_up', label: 'Follow up with supplier claims team' },
] as const;

export function DisputeDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';
  const canSeePrices = user?.role !== 'Warehouse' || Boolean(user?.warehouseCanSeePrices);
  const canManage = user?.role === 'Admin' || user?.role === 'Manager';

  const disputeQuery = useDispute(id, canManage);
  const dispute = disputeQuery.data;

  const shipmentId =
    dispute?.shipmentId && typeof dispute.shipmentId === 'object'
      ? (dispute.shipmentId as { _id?: string })._id
      : typeof dispute?.shipmentId === 'string'
        ? dispute.shipmentId
        : undefined;

  const poObj =
    dispute?.poId && typeof dispute.poId === 'object'
      ? (dispute.poId as {
          _id?: string;
          poNumber?: string;
          totalValue?: number;
          isDemo?: boolean;
          paymentHold?: {
            active?: boolean;
            heldAmount?: number;
            reason?: string;
          };
        })
      : undefined;
  const poId = poObj?._id ?? (typeof dispute?.poId === 'string' ? dispute.poId : undefined);
  const supObj =
    dispute?.supplierId && typeof dispute.supplierId === 'object'
      ? (dispute.supplierId as { name?: string; email?: string })
      : undefined;

  const evidenceQuery = useShipmentEvidence(shipmentId);
  const timelineQuery = usePOTimeline(poId, { limit: 100 });
  const verifyQuery = usePOVerify(poId, canManage);
  const outboxQuery = useDisputeOutbox(id, canManage);

  const transitionMut = useDisputeTransition(id ?? '', poId);
  const proposeMut = useProposeResolution(id ?? '', poId);
  const resolveMut = useResolveDispute(id ?? '', poId);
  const reopenMut = useReopenDispute(id ?? '', poId);
  const commentMut = useAddDisputeComment(id ?? '', poId);
  const shareCommentMut = useShareDisputeComment(id ?? '', poId);
  const issueLinkMut = useIssueMagicLink(id ?? '', poId);
  const resendOutboxMut = useResendDisputeOutbox(id ?? '', poId);
  const revokeLinkMut = useRevokeMagicLinks(id ?? '', poId);

  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>('All');
  const [mobileTab, setMobileTab] = useState<'Overview' | 'Evidence' | 'Timeline' | 'Actions'>(
    'Overview',
  );
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );
  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 1024);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [resolutionModal, setResolutionModal] = useState<'propose' | 'resolve' | null>(null);
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [underReviewReason, setUnderReviewReason] = useState<string>('initial_triage');
  const [reopenReason, setReopenReason] = useState<string>('');
  const [showReopenBox, setShowReopenBox] = useState(false);
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  if (
    disputeQuery.error instanceof ApiError &&
    (disputeQuery.error.status === 403 || disputeQuery.error.status === 401)
  ) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-sm text-slate-600 dark:text-slate-300">
          {disputeQuery.error.message || 'Dispute access is restricted for your role.'}
        </CardContent>
      </Card>
    );
  }

  if (disputeQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (!dispute) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-sm text-slate-500">
          Dispute not found.
        </CardContent>
      </Card>
    );
  }

  const evidenceList = evidenceQuery.data ?? [];
  const evidenceMap = new Map(evidenceList.map((e) => [e._id, e]));
  const nonSigCount = evidenceList.filter((e) => e.type !== 'signature' && !e.voidedAt).length;
  const sigCount = evidenceList.filter((e) => e.type === 'signature' && !e.voidedAt).length;
  const flaggedCount = evidenceList.filter(
    (e) => !e.voidedAt && (e.suspiciousFlags ?? []).length > 0,
  ).length;

  const heldAmount =
    poObj?.paymentHold?.active && poObj.paymentHold.heldAmount
      ? poObj.paymentHold.heldAmount
      : dispute.financialImpactInclTax && dispute.financialImpactInclTax > 0
        ? dispute.financialImpactInclTax
        : dispute.financialImpact;
  const poTotalValue = poObj?.totalValue;
  const payableBalance =
    poTotalValue !== undefined ? Math.max(0, poTotalValue - heldAmount) : undefined;

  const handleConcurrencyError = async (err: unknown) => {
    if (err instanceof ApiError && err.status === 409) {
      setConflictBanner(
        'Someone else changed this dispute. Latest status and version have been refreshed — your draft inputs were kept.',
      );
      await disputeQuery.refetch();
      return true;
    }
    return false;
  };

  const handleTransition = async (to: 'Under Review' | 'Escalated', reasonCode?: string) => {
    setConflictBanner(null);
    setActionError(null);
    try {
      await transitionMut.mutateAsync({
        to,
        expectedVersion: dispute.version ?? 0,
        ...(reasonCode ? { reasonCode } : {}),
      });
    } catch (err) {
      const wasConflict = await handleConcurrencyError(err);
      if (!wasConflict) {
        setActionError(err instanceof Error ? err.message : 'Unable to update dispute');
      }
    }
  };

  const handleReopen = async () => {
    if (reopenReason.trim().length < 5) {
      setActionError('Enter at least 5 characters for the reopen reason.');
      return;
    }
    setConflictBanner(null);
    setActionError(null);
    try {
      await reopenMut.mutateAsync({
        reason: reopenReason.trim(),
        expectedVersion: dispute.version ?? 0,
      });
      setReopenReason('');
      setShowReopenBox(false);
    } catch (err) {
      const wasConflict = await handleConcurrencyError(err);
      if (!wasConflict) {
        setActionError(err instanceof Error ? err.message : 'Unable to reopen dispute');
      }
    }
  };

  const handleIssuePortalLink = async () => {
    setActionError(null);
    try {
      const issued = await issueLinkMut.mutateAsync();
      setIssuedUrl(issued.portalPath || issued.portalUrl || issued.magicLinkUrl || null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to issue supplier portal link');
    }
  };

  const handleCopyPortalLink = async () => {
    if (!issuedUrl) return;
    try {
      await navigator.clipboard.writeText(issuedUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard blocked in headless browser; ignored cleanly
    }
  };

  const currentStepIndex = LIFECYCLE_STEPS.indexOf(
    dispute.status as (typeof LIFECYCLE_STEPS)[number],
  );
  const integrityBlocked = Boolean(
    dispute.integrityStatus &&
    !dispute.integrityStatus.valid &&
    !dispute.integrityStatus.acknowledged,
  );

  return (
    <div className="space-y-6">
      {poId && (
        <IntegrityGateBanner
          poId={poId}
          poNumber={poObj?.poNumber}
          disputeId={dispute._id}
          integrity={dispute.integrityStatus}
        />
      )}

      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <Link
            to="/disputes"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300"
            aria-label="Back to Disputes"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
                {poObj?.poNumber ? `${poObj.poNumber} · Dispute Summary` : 'Dispute Summary'}
              </h1>
              <StatusBadge status={dispute.status} />
              <SlaCountdownChip
                slaDeadline={dispute.slaDeadline}
                serverNow={dispute.serverNow}
                disputeStatus={dispute.status}
              />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-slate-600 dark:text-slate-300">
              <span>
                {supObj?.name ? `${supObj.name} · ` : ''}
                Deadline {formatDateTimeOrgAndUtc(dispute.slaDeadline).local}
              </span>
              <details className="text-xs text-slate-600 dark:text-slate-300">
                <summary className="cursor-pointer font-medium hover:underline">Details</summary>
                <span className="mt-1 inline-block font-mono text-[11px]">
                  Dispute ID: {dispute._id} · v{dispute.version ?? 0}
                </span>
              </details>
            </div>
          </div>
        </div>

        {poId && (
          <Link
            to={`/purchase-orders/${poId}`}
            className="text-sm font-medium text-indigo-700 hover:underline dark:text-indigo-300"
          >
            View Purchase Order →
          </Link>
        )}
      </div>

      {/* Mobile Tab Navigation (390px) */}
      <div
        role="tablist"
        aria-label="Dispute sections"
        className="sticky top-16 z-10 grid grid-cols-4 gap-1 rounded-2xl border border-slate-200 bg-white/95 p-1 shadow-xs backdrop-blur-sm lg:hidden dark:border-slate-800 dark:bg-slate-900/95"
      >
        {(['Overview', 'Evidence', 'Timeline', 'Actions'] as const).map((tab) => {
          const selected = mobileTab === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setMobileTab(tab)}
              className={cn(
                'min-h-[40px] rounded-xl px-2 text-xs font-semibold transition-colors',
                selected
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800',
              )}
            >
              {tab}
            </button>
          );
        })}
      </div>

      {conflictBanner && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm font-medium text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-200"
        >
          {conflictBanner}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
        >
          {actionError}
        </div>
      )}

      {/* Two-column desktop layout, single column mobile */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Main Column */}
        <div className="space-y-6 lg:col-span-7">
          {/* Status Stepper + Summary + Financial Impact */}
          <Card className={cn(mobileTab !== 'Overview' && 'hidden lg:block')}>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>Lifecycle & Discrepancies</CardTitle>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  <Camera className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  {nonSigCount} photos/docs · {sigCount} signatures · {flaggedCount} flags
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-5">
              {/* Status stepper (never truncates, clearly reflects Escalated state) */}
              <ol
                aria-label="Dispute lifecycle progress"
                className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6"
              >
                {[...LIFECYCLE_STEPS, 'Escalated'].map((step, idx) => {
                  const isEsc = step === 'Escalated';
                  const completed =
                    !isEsc && (currentStepIndex > idx || dispute.status === 'Resolved');
                  const active = dispute.status === step;
                  return (
                    <li
                      key={step}
                      className={cn(
                        'rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors',
                        active && isEsc
                          ? 'border-rose-600 bg-rose-50 text-rose-900 dark:border-rose-500 dark:bg-rose-950/60 dark:text-rose-200'
                          : active
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200'
                            : completed
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-200'
                              : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300',
                      )}
                    >
                      <span className="block text-[10px] opacity-80">
                        {isEsc ? 'SLA Alert' : `Step ${idx + 1}`}
                      </span>
                      <span className="block whitespace-normal leading-tight">{step}</span>
                    </li>
                  );
                })}
              </ol>

              <p className="text-sm text-slate-700 dark:text-slate-200">{dispute.reason}</p>

              {/* Financial & Payment Hold Summary */}
              {canSeePrices && (
                <div className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-950/50">
                  <div>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">
                      Disputed ex-tax
                    </span>
                    <span className="mt-0.5 block text-base font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatCurrency(dispute.financialImpact, currency)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-xs text-slate-600 dark:text-slate-300">
                      Incl. GST
                    </span>
                    <span className="mt-0.5 block text-base font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                      {formatCurrency(
                        dispute.financialImpactInclTax && dispute.financialImpactInclTax > 0
                          ? dispute.financialImpactInclTax
                          : dispute.financialImpact,
                        currency,
                      )}
                    </span>
                  </div>
                  <div>
                    <span className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                      <Lock className="h-3 w-3" aria-hidden="true" />
                      {poObj?.paymentHold?.active ? 'Held / Payable' : 'Payment Hold'}
                    </span>
                    {poObj?.paymentHold?.active ? (
                      <span className="mt-0.5 block text-xs font-medium tabular-nums text-slate-800 dark:text-slate-200">
                        <span className="text-rose-700 dark:text-rose-300">
                          {formatCurrency(heldAmount, currency)}
                        </span>
                        {payableBalance !== undefined && (
                          <> / {formatCurrency(payableBalance, currency)} payable</>
                        )}
                      </span>
                    ) : (
                      <span className="mt-0.5 block text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        Cleared / No hold
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Per-line Ordered / Good / Damaged Bars */}
              <div className="divide-y divide-slate-200/80 rounded-2xl border border-slate-200/80 dark:divide-slate-800 dark:border-slate-800">
                {(dispute.discrepancies ?? []).map((item) => {
                  const ordered = Math.max(item.orderedQty ?? 0, item.receivedQty ?? 0, 1);
                  const goodPct = Math.min(100, Math.round(((item.goodQty ?? 0) / ordered) * 100));
                  const dmgPct = Math.min(
                    100 - goodPct,
                    Math.round(((item.damagedQty ?? 0) / ordered) * 100),
                  );

                  return (
                    <div key={item.sku} className="space-y-2.5 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {item.sku}
                          </span>
                          <span className="text-xs text-slate-600 dark:text-slate-400">
                            {item.name}
                          </span>
                          <StatusBadge status={item.classification ?? 'shortage'} />
                        </div>
                        {canSeePrices && item.financialImpact !== undefined && (
                          <span className="text-sm font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                            {formatCurrency(item.totalInclTax ?? item.financialImpact, currency)}
                          </span>
                        )}
                      </div>

                      <div
                        className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
                        role="img"
                        aria-label={`${item.sku}: ${item.goodQty} good, ${item.damagedQty} damaged of ${item.orderedQty} ordered`}
                      >
                        <div className="flex h-full">
                          <div className="bg-emerald-500" style={{ width: `${goodPct}%` }} />
                          <div className="bg-rose-500" style={{ width: `${dmgPct}%` }} />
                        </div>
                      </div>

                      <p className="text-xs text-slate-500 tabular-nums">
                        Ordered {item.orderedQty} · Received {item.receivedQty} · Good{' '}
                        {item.goodQty} · Damaged {item.damagedQty}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Action bar */}
              <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-200/80 pt-4 dark:border-slate-800">
                {dispute.status === 'Open' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor="under-review-reason" className="sr-only">
                      Reason code for Under Review
                    </label>
                    <select
                      id="under-review-reason"
                      value={underReviewReason}
                      onChange={(e) => setUnderReviewReason(e.target.value)}
                      className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      {UNDER_REVIEW_REASONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={transitionMut.isPending}
                      onClick={() => void handleTransition('Under Review', underReviewReason)}
                    >
                      {transitionMut.isPending ? 'Updating…' : 'Move to Under Review'}
                    </Button>
                  </div>
                )}

                {dispute.status !== 'Resolved' && (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setResolutionModal('propose')}
                    >
                      Propose Resolution
                    </Button>
                    <Button
                      type="button"
                      disabled={integrityBlocked}
                      title={
                        integrityBlocked
                          ? 'Blocked until Admin acknowledges ledger tamper alert'
                          : undefined
                      }
                      onClick={() => setResolutionModal('resolve')}
                    >
                      Resolve Dispute
                    </Button>
                    {dispute.status !== 'Escalated' && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={transitionMut.isPending}
                        onClick={() => void handleTransition('Escalated')}
                      >
                        <AlertTriangle className="h-4 w-4 text-amber-600" />
                        Escalate
                      </Button>
                    )}
                  </>
                )}

                {dispute.status === 'Resolved' && user?.role === 'Admin' && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowReopenBox((prev) => !prev)}
                  >
                    <RotateCcw className="h-4 w-4" />
                    Reopen Dispute
                  </Button>
                )}
              </div>

              {showReopenBox && user?.role === 'Admin' && (
                <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
                  <label
                    htmlFor="admin-reopen-reason"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Admin Reopen Reason (required)
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="admin-reopen-reason"
                      value={reopenReason}
                      onChange={(e) => setReopenReason(e.target.value)}
                      placeholder="e.g., Replacement shipment arrived incomplete"
                    />
                    <Button
                      type="button"
                      disabled={reopenMut.isPending}
                      onClick={() => void handleReopen()}
                    >
                      {reopenMut.isPending ? 'Reopening…' : 'Confirm Reopen'}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Attached Evidence */}
          <Card className={cn(mobileTab !== 'Evidence' && 'hidden lg:block')}>
            <CardHeader>
              <CardTitle>Shipment Evidence ({evidenceList.length})</CardTitle>
            </CardHeader>
            <CardContent>
              {evidenceQuery.isLoading ? (
                <Skeleton className="h-32 w-full" />
              ) : evidenceList.length === 0 ? (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  No evidence attached to this shipment.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {evidenceList.map((ev) => (
                    <div
                      key={ev._id}
                      className="overflow-hidden rounded-2xl border border-slate-200/80 bg-slate-50/50 p-3 dark:border-slate-800 dark:bg-slate-950/50"
                    >
                      <AuthImage
                        src={ev.previewUrl ?? ev.url}
                        alt={formatEvidenceDisplayName(ev)}
                        mimeType={ev.previewUrl ? 'image/jpeg' : ev.mimeType}
                        eager
                        className="h-36 w-full"
                      />
                      <div className="mt-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                            {formatEvidenceDisplayName(ev)}
                          </span>
                          <StatusBadge status={ev.severity} />
                        </div>
                        <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                          sha256:{ev.sha256.slice(0, 14)}…
                        </p>
                        {(ev.suspiciousFlags ?? []).map((f) => (
                          <div
                            key={`${ev._id}-${f.code}`}
                            className="flex items-start gap-1.5 rounded-lg bg-amber-50 p-2 text-[11px] text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
                          >
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{f.message}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* PO Evidence & Audit Timeline */}
          <Card className={cn(mobileTab !== 'Timeline' && 'hidden lg:block')}>
            <CardHeader>
              <CardTitle>Evidence & Audit Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <EvidenceTimeline
                items={timelineQuery.data?.items ?? []}
                evidenceMap={evidenceMap}
                isLoading={timelineQuery.isLoading}
                canSeeInternal
                filter={timelineFilter}
                onFilterChange={setTimelineFilter}
                initialVisibleCount={isMobileViewport ? 5 : undefined}
                onShareComment={async (noteId) => {
                  await shareCommentMut.mutateAsync(noteId);
                }}
                sharingNoteId={shareCommentMut.isPending ? shareCommentMut.variables : null}
              />
            </CardContent>
          </Card>
        </div>

        {/* Right Sidebar Column */}
        <div
          className={cn('space-y-6 lg:col-span-5', mobileTab !== 'Actions' && 'hidden lg:block')}
        >
          {/* Notify Supplier / Magic Portal Link & Encrypted Outbox */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Link2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Notify Supplier (Portal Link)
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Issues a scoped, 7-day fragment portal link (`#token=...`). Issuing or resending
                automatically revokes any prior link for this dispute.
              </p>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={issueLinkMut.isPending}
                  onClick={() => void handleIssuePortalLink()}
                >
                  <Send className="h-3.5 w-3.5" />
                  {issueLinkMut.isPending
                    ? 'Issuing…'
                    : dispute.status === 'Open'
                      ? 'Notify supplier'
                      : 'Issue new link'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={resendOutboxMut.isPending}
                  onClick={async () => {
                    setActionError(null);
                    try {
                      const issued = await resendOutboxMut.mutateAsync();
                      setIssuedUrl(
                        issued.portalPath || issued.portalUrl || issued.magicLinkUrl || null,
                      );
                    } catch (err) {
                      setActionError(
                        err instanceof Error ? err.message : 'Unable to resend supplier email',
                      );
                    }
                  }}
                >
                  {resendOutboxMut.isPending ? 'Resending…' : 'Resend email'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={revokeLinkMut.isPending}
                  onClick={() => void revokeLinkMut.mutateAsync()}
                >
                  Revoke active links
                </Button>
              </div>

              {(outboxQuery.data ?? []).length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    Email Delivery Log
                  </p>
                  {(outboxQuery.data ?? []).slice(0, 3).map((row) => (
                    <div
                      key={row._id}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="text-slate-700 dark:text-slate-300">
                        {row.template} ({row.status})
                      </span>
                      <span className="text-slate-600 dark:text-slate-300">
                        {row.sentAt
                          ? `Sent ${formatDateTimeOrgAndUtc(row.sentAt).local}`
                          : (row.lastError ?? 'Queued')}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {issuedUrl && (
                <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 dark:border-indigo-900 dark:bg-indigo-950/30">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Active portal URL ready
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyPortalLink()}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-indigo-700 shadow-xs hover:bg-indigo-50 dark:bg-slate-900 dark:text-indigo-300"
                    >
                      {copiedLink ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy link
                        </>
                      )}
                    </button>
                  </div>
                  <p className="break-all font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    {issuedUrl}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Verify Ledger Integrity + Optional Demo Controls */}
          {poId && (
            <>
              <VerifyIntegrityPanel
                poId={poId}
                disputeId={dispute._id}
                isDemoPo={Boolean(poObj?.isDemo)}
                verifyData={verifyQuery.data}
                isFetching={verifyQuery.isFetching}
                onVerify={() => void verifyQuery.refetch()}
                timelineItems={timelineQuery.data?.items}
              />
              <AnchorAttestationCard poId={poId} userRole={user?.role} />
            </>
          )}

          {/* Comment Composer */}
          <CommentComposer
            isSubmitting={commentMut.isPending}
            error={commentError}
            onSubmit={async (payload) => {
              setCommentError(null);
              try {
                await commentMut.mutateAsync(payload);
              } catch (err) {
                setCommentError(err instanceof Error ? err.message : 'Unable to post comment');
                throw err;
              }
            }}
          />
        </div>
      </div>

      {resolutionModal && (
        <ResolutionDialog
          open={Boolean(resolutionModal)}
          mode={resolutionModal}
          dispute={dispute}
          poTotalValue={poTotalValue}
          heldAmount={heldAmount}
          currency={currency}
          userRole={user?.role ?? 'Manager'}
          conflictMessage={conflictBanner}
          isSubmitting={proposeMut.isPending || resolveMut.isPending}
          error={actionError}
          onClose={() => setResolutionModal(null)}
          onSubmit={async (payload) => {
            setConflictBanner(null);
            setActionError(null);
            try {
              if (payload.mode === 'propose') {
                await proposeMut.mutateAsync({
                  type: payload.type,
                  amount: payload.amount,
                  taxRateBps: payload.taxRateBps,
                  replacementQty: payload.replacementQty,
                  promisedDate: payload.promisedDate,
                  overrideReason: payload.overrideReason,
                  notes: payload.notes,
                  expectedVersion: payload.expectedVersion,
                });
              } else {
                await resolveMut.mutateAsync({
                  type: payload.type,
                  faultParty: payload.faultParty,
                  amount: payload.amount,
                  taxRateBps: payload.taxRateBps,
                  supplierAgreed: payload.supplierAgreed,
                  ...(payload.managerAttested
                    ? {
                        managerAttested: true,
                        managerAttestationReason: payload.managerAttestationReason,
                      }
                    : {}),
                  replacementQty: payload.replacementQty,
                  promisedDate: payload.promisedDate,
                  overrideReason: payload.overrideReason,
                  closingNote: payload.notes,
                  expectedVersion: payload.expectedVersion,
                });
              }
              setResolutionModal(null);
            } catch (err) {
              const wasConflict = await handleConcurrencyError(err);
              if (!wasConflict) {
                setActionError(err instanceof Error ? err.message : 'Failed to save resolution');
              }
            }
          }}
        />
      )}
    </div>
  );
}
