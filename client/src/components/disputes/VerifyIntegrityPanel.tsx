import { motion, useReducedMotion } from 'framer-motion';
import { CheckCircle2, HelpCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import { lazy, Suspense } from 'react';
import type { TimelineItemDTO, VerifyChainDTO } from '@/api/client';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { useAuth } from '@/context/AuthContext';

const DemoTamperLazy = __PROOFCHAIN_DEMO_MODE__
  ? lazy(() => import('./DemoTamperControls').then((m) => ({ default: m.DemoTamperControls })))
  : null;

export function VerifyIntegrityPanel({
  poId,
  disputeId,
  isDemoPo,
  verifyData,
  isFetching,
  onVerify,
  timelineItems,
}: {
  poId: string;
  disputeId?: string;
  isDemoPo?: boolean;
  verifyData?: VerifyChainDTO;
  isFetching: boolean;
  onVerify: () => void;
  timelineItems?: TimelineItemDTO[];
}) {
  const { user } = useAuth();
  const shouldReduceMotion = useReducedMotion();

  const offendingEvent =
    verifyData && !verifyData.valid && verifyData.brokenAtIndex !== null
      ? timelineItems?.find((t) => t.seq === verifyData.brokenAtIndex)
      : undefined;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="text-base">Verify Integrity</CardTitle>
        <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={onVerify}>
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          Verify now
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <div aria-live="polite" aria-atomic="true">
          {!verifyData ? (
            <p className="text-sm text-slate-500">Click verify to audit the HMAC-SHA256 ledger.</p>
          ) : verifyData.valid ? (
            <motion.div
              key={`valid-${verifyData.totalEvents}`}
              initial={shouldReduceMotion ? false : { opacity: 0.4, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-3.5 dark:border-emerald-800/70 dark:bg-emerald-950/30"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2
                  className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-emerald-900 dark:text-emerald-100">
                    Chain verified intact
                  </p>
                  <p className="mt-0.5 text-xs text-emerald-800/90 tabular-nums dark:text-emerald-300">
                    {verifyData.totalEvents} sequential events verified with zero gaps or edits.
                  </p>
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key={`broken-${verifyData.brokenAtIndex ?? 'x'}`}
              initial={shouldReduceMotion ? false : { opacity: 0.4, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 dark:border-rose-800 dark:bg-rose-950/40"
            >
              <div className="flex items-start gap-2.5">
                <ShieldAlert
                  className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400"
                  aria-hidden="true"
                />
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-rose-900 dark:text-rose-100">
                    Tampering detected at seq #{verifyData.brokenAtIndex}
                  </p>
                  {verifyData.reason && (
                    <p className="text-xs text-rose-800 dark:text-rose-300">{verifyData.reason}</p>
                  )}
                  {offendingEvent && (
                    <div className="mt-2 rounded-lg border border-rose-200 bg-white/80 p-2 text-xs dark:border-rose-900 dark:bg-slate-900/70">
                      <p className="font-mono font-semibold text-rose-800 dark:text-rose-300">
                        seq #{offendingEvent.seq} · {offendingEvent.type}
                      </p>
                      <p className="mt-0.5 text-slate-600 dark:text-slate-400">
                        {offendingEvent.summary} ({offendingEvent.shortHash})
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </div>

        <details className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-300">
          <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
            <HelpCircle className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            What this proves & what it does not prove
          </summary>
          <div className="mt-2.5 space-y-2 leading-relaxed">
            <p>
              <strong className="text-slate-900 dark:text-slate-100">What this proves:</strong>{' '}
              Every event on this purchase order is linked sequentially and signed with a
              server-side HMAC key. Anyone without the server secret cannot alter, reorder, or
              delete any record without breaking verification at that exact index.
            </p>
            <p>
              <strong className="text-slate-900 dark:text-slate-100">
                What this does not prove:
              </strong>{' '}
              Because the ledger uses a server-held HMAC key rather than a public blockchain or
              third-party timestamping authority, a party holding both database write access AND the
              server secret could recompute hashes. External anchoring is planned for Phase 4.
            </p>
          </div>
        </details>

        {__PROOFCHAIN_DEMO_MODE__ &&
          DemoTamperLazy &&
          user?.role === 'Admin' &&
          Boolean(isDemoPo) && (
            <Suspense fallback={null}>
              <DemoTamperLazy
                poId={poId}
                disputeId={disputeId}
                isChainValid={verifyData?.valid}
                onAfterMutate={onVerify}
              />
            </Suspense>
          )}
      </CardContent>
    </Card>
  );
}
