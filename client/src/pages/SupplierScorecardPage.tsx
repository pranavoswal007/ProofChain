import { ArrowLeft, HelpCircle, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useSupplierScorecard } from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { formatCurrency, formatDate } from '@/lib/utils';

export function SupplierScorecardPage() {
  const { id } = useParams();
  const scorecardQuery = useSupplierScorecard(id, undefined, Boolean(id));
  const [showFormula, setShowFormula] = useState(true);

  if (scorecardQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  const sc = scorecardQuery.data;
  if (!sc) {
    return (
      <Card>
        <CardContent className="p-8 text-center">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Supplier scorecard not found.
          </p>
          <Link to="/analytics" className="mt-4 inline-block">
            <Button variant="outline">Back to Analytics</Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  const componentList = Object.values(sc.components);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Link
            to="/analytics"
            aria-label="Back to Analytics"
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              {sc.supplierName}
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Closed POs: <span className="font-semibold tabular-nums">{sc.closedPosCount}</span> ·
              Baseline:{' '}
              <span className="font-semibold">
                {sc.baselineStatus === 'org_baseline_active'
                  ? 'Active Peer Baseline'
                  : 'No org baseline yet'}
              </span>
            </p>
          </div>
        </div>

        <Button type="button" size="sm" variant="outline" onClick={() => setShowFormula((v) => !v)}>
          <HelpCircle className="h-3.5 w-3.5" />
          {showFormula ? 'Hide formula guide' : 'How this score is calculated'}
        </Button>
      </div>

      {/* Top Score & Attribution Summary */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card>
          <CardContent className="p-6">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Composite Score (0–100)
            </p>
            {sc.insufficientData || sc.score === null ? (
              <div className="mt-2 space-y-1">
                <p className="text-xl font-semibold text-amber-800 dark:text-amber-300">
                  Insufficient data
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {sc.insufficientReason ?? `Requires at least ${sc.minClosedPos} closed POs.`}
                </p>
              </div>
            ) : (
              <p className="mt-2 text-4xl font-semibold tabular-nums text-indigo-700 dark:text-indigo-300">
                {sc.score.toFixed(1)}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Dispute Attribution Counts
            </p>
            <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
              <div>
                <p className="text-slate-600 dark:text-slate-400">Supplier Fault</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                  {sc.supplierFaultDisputesCount}
                </p>
              </div>
              <div>
                <p className="text-slate-600 dark:text-slate-400">Pending</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                  {sc.pendingAttributionCount}
                </p>
              </div>
              <div>
                <p className="text-slate-600 dark:text-slate-400">Excluded</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                  {sc.excludedDisputesCount}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Closed Volume Evaluated
            </p>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
              {sc.totalOrderedUnits.toLocaleString('en-IN')} units
            </p>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Shrinkage factor k={sc.shrinkageK} (peer threshold 5)
            </p>
          </CardContent>
        </Card>
      </div>

      {showFormula && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              How This Score Is Calculated
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
            <p>
              <strong>Single Attribution Rule:</strong> Only <em>Resolved</em> disputes with{' '}
              <span className="font-mono">faultParty = supplier</span> and resolution type not{' '}
              <span className="font-mono">rejected</span> affect the score. Rejected claims,
              carrier/internal/clean resolutions, and unresolved disputes (
              <em>Pending Attribution</em>) never penalize the vendor.
            </p>
            <p>
              <strong>Bayesian Shrinkage:</strong> Each component blends the vendor&apos;s raw score{' '}
              <span className="font-mono">x</span> with the organization&apos;s peer average{' '}
              <span className="font-mono">orgMean</span> using{' '}
              <span className="font-mono">(n * x + k * orgMean) / (n + k)</span> (k={sc.shrinkageK}
              ). Latency and cooperation shrink using their own observation counts{' '}
              <span className="font-mono">n_obs</span>. When fewer than 5 qualifying peers exist,
              shrinkage is skipped (&quot;No org baseline yet&quot;).
            </p>
            <p>
              <strong>Informational Only:</strong> Scores are visible to internal managers/admins
              only by default and never trigger automatic holds or account actions.
            </p>
          </CardContent>
        </Card>
      )}

      {/* Component Breakdown */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Component Breakdown</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {componentList.map((comp) => {
            const pct = comp.shrunkScore ?? comp.rawScore ?? 0;
            return (
              <div key={comp.key} className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {comp.label}{' '}
                    <span className="font-normal text-slate-600 dark:text-slate-400">
                      (weight {comp.effectiveWeight}% · base {comp.baseWeight}% · n=
                      {comp.observationCount})
                    </span>
                  </span>
                  {comp.available ? (
                    <span className="font-semibold tabular-nums text-indigo-700 dark:text-indigo-300">
                      Shrunk {comp.shrunkScore?.toFixed(1)} · Raw {comp.rawScore?.toFixed(1)}
                      {comp.orgMean !== null ? ` · Peer mean ${comp.orgMean.toFixed(1)}` : ''}
                    </span>
                  ) : (
                    <span className="text-slate-600 dark:text-slate-400">
                      Unavailable (renormalized out)
                    </span>
                  )}
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div
                    className={`h-full rounded-full ${
                      comp.available
                        ? pct >= 85
                          ? 'bg-emerald-500'
                          : pct >= 60
                            ? 'bg-indigo-600'
                            : 'bg-amber-500'
                        : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                    style={{ width: `${comp.available ? Math.max(2, Math.min(100, pct)) : 0}%` }}
                  />
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* Disputes History */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Closed PO Dispute Attribution Ledger</CardTitle>
        </CardHeader>
        <CardContent>
          {sc.disputes.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-600 dark:text-slate-400">
              No disputes recorded on closed Purchase Orders for this supplier.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300">
                    <th className="py-2 pr-4 font-semibold">PO</th>
                    <th className="py-2 pr-4 font-semibold">Status</th>
                    <th className="py-2 pr-4 font-semibold">Fault Party</th>
                    <th className="py-2 pr-4 font-semibold">Counts Against Score</th>
                    <th className="py-2 pr-4 text-right font-semibold">Impact</th>
                    <th className="py-2 text-right font-semibold">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {sc.disputes.map((d) => (
                    <tr key={d._id} className="border-b border-slate-100 dark:border-slate-800/70">
                      <td className="py-2.5 pr-4 font-medium">
                        <Link
                          to={`/disputes/${d._id}`}
                          className="text-indigo-700 hover:underline dark:text-indigo-300"
                        >
                          {d.poNumber}
                        </Link>
                      </td>
                      <td className="py-2.5 pr-4">
                        <StatusBadge status={d.status} />
                      </td>
                      <td className="py-2.5 pr-4 capitalize">{d.faultParty}</td>
                      <td className="py-2.5 pr-4">
                        {d.countsAgainstScore ? (
                          <span className="font-semibold text-rose-700 dark:text-rose-300">
                            Yes
                          </span>
                        ) : (
                          <span className="text-slate-600 dark:text-slate-400">
                            Excluded / Pending
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">
                        {formatCurrency(d.financialImpact, sc.currency)}
                      </td>
                      <td className="py-2.5 text-right text-slate-600 dark:text-slate-400">
                        {formatDate(d.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
