import { AlertTriangle, BarChart3, CheckCircle2, Info, ShieldCheck, Table2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  useAnalyticsAnomalies,
  useAnalyticsOverview,
  useAnalyticsSuppliers,
  useDismissAnalyticsAnomaly,
} from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency } from '@/lib/utils';

function useReducedMotionPreferred(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

function AnimatedNumber({ value, formatter }: { value: number; formatter: (n: number) => string }) {
  const reducedMotion = useReducedMotionPreferred();
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    if (reducedMotion) {
      setDisplay(value);
      return;
    }
    const startVal = display;
    const diff = value - startVal;
    if (diff === 0) return;
    const duration = 260;
    const startTs = performance.now();
    let raf = 0;
    const step = (ts: number) => {
      const p = Math.min(1, (ts - startTs) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(Math.round(startVal + diff * eased));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, reducedMotion]);

  return <span className="tabular-nums">{formatter(display)}</span>;
}

export function AnalyticsPage() {
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [showChartTable, setShowChartTable] = useState(false);
  const [includeDismissed, setIncludeDismissed] = useState(false);
  const [dismissTarget, setDismissTarget] = useState<string | null>(null);
  const [dismissReason, setDismissReason] = useState('');
  const [dismissErr, setDismissErr] = useState<string | null>(null);

  const filterParams = {
    ...(fromDate ? { from: new Date(`${fromDate}T00:00:00.000Z`).toISOString() } : {}),
    ...(toDate ? { to: new Date(`${toDate}T23:59:59.999Z`).toISOString() } : {}),
    ...(supplierId ? { supplierId } : {}),
  };

  const overviewQuery = useAnalyticsOverview(filterParams, true);
  const suppliersQuery = useAnalyticsSuppliers(
    {
      ...(fromDate ? { from: new Date(`${fromDate}T00:00:00.000Z`).toISOString() } : {}),
      ...(toDate ? { to: new Date(`${toDate}T23:59:59.999Z`).toISOString() } : {}),
    },
    true,
  );
  const anomaliesQuery = useAnalyticsAnomalies({ includeDismissed }, true);
  const dismissMut = useDismissAnalyticsAnomaly();

  const ov = overviewQuery.data;
  const suppliers = suppliersQuery.data ?? [];
  const anomalies = anomaliesQuery.data?.anomalies ?? [];
  const staffPatterns = anomaliesQuery.data?.staffPatterns;

  const handleDismiss = async (anomalyKey: string) => {
    setDismissErr(null);
    if (dismissReason.trim().length < 5) {
      setDismissErr(
        'Please provide at least 5 characters explaining why you dismissed this indicator.',
      );
      return;
    }
    try {
      await dismissMut.mutateAsync({ anomalyKey, reason: dismissReason.trim() });
      setDismissTarget(null);
      setDismissReason('');
    } catch (err) {
      setDismissErr(err instanceof Error ? err.message : 'Unable to dismiss indicator');
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Analytics & Vendor Performance
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Fulfilment accuracy, dispute financial exposure, Bayesian supplier scorecards, and
            operational anomaly indicators.
          </p>
        </div>

        {/* Date & Supplier Filters */}
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label
              htmlFor="analytics-from"
              className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              From
            </label>
            <Input
              id="analytics-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-10 w-36 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="analytics-to"
              className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              To
            </label>
            <Input
              id="analytics-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-10 w-36 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="analytics-supplier"
              className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
            >
              Supplier
            </label>
            <select
              id="analytics-supplier"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">All suppliers</option>
              {suppliers.map((s) => (
                <option key={s.supplierId} value={s.supplierId}>
                  {s.supplierName}
                </option>
              ))}
            </select>
          </div>
          {(fromDate || toDate || supplierId) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setFromDate('');
                setToDate('');
                setSupplierId('');
              }}
            >
              Reset
            </Button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {overviewQuery.isLoading ? (
          Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-28 w-full" />)
        ) : ov ? (
          <>
            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Open Disputes
                </p>
                <p className="mt-2 text-2xl font-semibold text-slate-900 dark:text-slate-50">
                  <AnimatedNumber value={ov.openDisputes} formatter={(n) => String(n)} />
                </p>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Out of {ov.totalDisputes} total
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Money at Risk (Payment Holds)
                </p>
                <p className="mt-2 text-2xl font-semibold text-rose-700 dark:text-rose-300">
                  <AnimatedNumber
                    value={ov.moneyAtRiskMinor}
                    formatter={(n) => formatCurrency(n, ov.currency || currency)}
                  />
                </p>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Disputed incl-tax hold total
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Fulfilment Accuracy (Closed POs)
                </p>
                <p className="mt-2 text-2xl font-semibold text-emerald-700 dark:text-emerald-300">
                  {ov.fulfilmentAccuracyPct !== null
                    ? `${ov.fulfilmentAccuracyPct}%`
                    : 'No closed POs'}
                </p>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Across {ov.closedPosCount} closed POs
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Avg Supplier Response Time
                </p>
                <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                  {ov.avgSupplierResponseHours !== null ? `${ov.avgSupplierResponseHours}h` : '—'}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Avg Dispute Resolution Time
                </p>
                <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                  {ov.avgResolutionHours !== null ? `${ov.avgResolutionHours}h` : '—'}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  SLA Breaches
                </p>
                <p className="mt-2 text-2xl font-semibold text-amber-700 dark:text-amber-300">
                  <AnimatedNumber value={ov.slaBreachCount} formatter={(n) => String(n)} />
                </p>
              </CardContent>
            </Card>
          </>
        ) : null}
      </div>

      {/* Disputes Over Time Chart + Top Problematic SKUs */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <BarChart3 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                Disputes Over Time ({ov?.timezone ?? 'Asia/Kolkata'})
              </CardTitle>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowChartTable((v) => !v)}
            >
              <Table2 className="h-3.5 w-3.5" />
              {showChartTable ? 'Chart view' : 'Data table'}
            </Button>
          </CardHeader>
          <CardContent>
            {overviewQuery.isLoading ? (
              <Skeleton className="h-64 w-full" />
            ) : !ov || ov.disputesOverTime.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-600 dark:text-slate-400">
                No disputes recorded in the selected date window.
              </p>
            ) : showChartTable ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Disputes over time data table</caption>
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300">
                      <th className="py-2 pr-4 font-semibold">Date ({ov.timezone})</th>
                      <th className="py-2 pr-4 font-semibold">Disputes</th>
                      <th className="py-2 text-right font-semibold">Impact</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ov.disputesOverTime.map((b) => (
                      <tr
                        key={b.date}
                        className="border-b border-slate-100 dark:border-slate-800/70"
                      >
                        <td className="py-2 pr-4 font-mono">{b.date}</td>
                        <td className="py-2 pr-4 tabular-nums">{b.count}</td>
                        <td className="py-2 text-right tabular-nums">
                          {formatCurrency(b.totalImpactMinor, ov.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="h-64 w-full" role="region" aria-label="Disputes over time bar chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={ov.disputesOverTime}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#cbd5e1" opacity={0.4} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="count" name="Disputes" fill="#4f46e5" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle className="text-base">Top Problematic SKUs</CardTitle>
          </CardHeader>
          <CardContent>
            {overviewQuery.isLoading ? (
              <Skeleton className="h-64 w-full" />
            ) : !ov || ov.topProblematicSkus.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-600 dark:text-slate-400">
                No SKU discrepancies in this window.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {ov.topProblematicSkus.slice(0, 6).map((item) => (
                  <li
                    key={item.sku}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 p-3 text-xs dark:border-slate-800"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900 dark:text-slate-100">
                        {item.sku}
                      </p>
                      <p className="truncate text-slate-600 dark:text-slate-400">
                        {item.name} · {item.disputeCount} dispute
                        {item.disputeCount === 1 ? '' : 's'}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                        {item.discrepancyQty} units
                      </p>
                      <p className="tabular-nums text-slate-600 dark:text-slate-400">
                        {formatCurrency(item.totalImpactMinor, ov.currency)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Supplier Ranking */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Supplier Scorecards</CardTitle>
        </CardHeader>
        <CardContent>
          {suppliersQuery.isLoading ? (
            <Skeleton className="h-44 w-full" />
          ) : suppliers.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-600 dark:text-slate-400">
              No suppliers configured yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                    <th className="py-2.5 pr-4 font-semibold">Supplier</th>
                    <th className="py-2.5 pr-4 font-semibold">Score (0–100)</th>
                    <th className="py-2.5 pr-4 font-semibold">Closed POs</th>
                    <th className="py-2.5 pr-4 font-semibold">Supplier Fault Disputes</th>
                    <th className="py-2.5 text-right font-semibold">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliers.map((sup) => (
                    <tr
                      key={sup.supplierId}
                      className="border-b border-slate-100 dark:border-slate-800/70"
                    >
                      <td className="py-3 pr-4 font-medium text-slate-900 dark:text-slate-100">
                        {sup.supplierName}
                      </td>
                      <td className="py-3 pr-4 tabular-nums">
                        {sup.insufficientData || sup.score === null ? (
                          <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            Insufficient data
                          </span>
                        ) : (
                          <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                            {sup.score.toFixed(1)}
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-4 tabular-nums text-slate-700 dark:text-slate-300">
                        {sup.closedPosCount}
                      </td>
                      <td className="py-3 pr-4 tabular-nums text-slate-700 dark:text-slate-300">
                        {sup.supplierFaultDisputesCount}
                      </td>
                      <td className="py-3 text-right">
                        <Link
                          to={`/analytics/suppliers/${sup.supplierId}`}
                          className="inline-flex min-h-[36px] items-center rounded-xl border border-slate-200 px-3 text-xs font-medium text-indigo-700 hover:bg-indigo-50 dark:border-slate-700 dark:text-indigo-300 dark:hover:bg-slate-800"
                        >
                          View scorecard →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Anomaly Indicators */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              Operational Anomaly Indicators
            </CardTitle>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              Neutral threshold-based flags for operational follow-up (never automated penalties).
            </p>
          </div>
          <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={includeDismissed}
              onChange={(e) => setIncludeDismissed(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
            />
            Show dismissed indicators
          </label>
        </CardHeader>
        <CardContent className="space-y-3">
          {anomaliesQuery.isLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : anomalies.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/20 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              No active threshold anomalies detected in the last 90 days.
            </div>
          ) : (
            anomalies.map((a) => (
              <div
                key={a.anomalyKey}
                className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/60 p-4 text-xs dark:border-slate-800 dark:bg-slate-950/40"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          a.severity === 'warning'
                            ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200'
                            : 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {a.type}
                      </span>
                      {a.dismissed && (
                        <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          Dismissed
                        </span>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {a.summary}
                    </p>
                    <p className="text-slate-600 dark:text-slate-300">{a.explanation}</p>
                    {a.dismissReason && (
                      <p className="text-[11px] italic text-slate-600 dark:text-slate-400">
                        Dismiss reason: {a.dismissReason}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1">
                      {a.evidenceLinks.map((lnk) => (
                        <Link
                          key={lnk}
                          to={lnk}
                          className="font-medium text-indigo-700 hover:underline dark:text-indigo-300"
                        >
                          Inspect record →
                        </Link>
                      ))}
                    </div>
                  </div>

                  {!a.dismissed && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setDismissTarget(a.anomalyKey);
                        setDismissReason('');
                        setDismissErr(null);
                      }}
                    >
                      Dismiss
                    </Button>
                  )}
                </div>

                {dismissTarget === a.anomalyKey && (
                  <div className="mt-2 space-y-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
                    <label
                      htmlFor={`dismiss-${a.anomalyKey}`}
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Audit reason for dismissal (min 5 chars)
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id={`dismiss-${a.anomalyKey}`}
                        value={dismissReason}
                        onChange={(e) => setDismissReason(e.target.value)}
                        placeholder="e.g., Supplier changed master carton weight…"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={dismissMut.isPending}
                        onClick={() => void handleDismiss(a.anomalyKey)}
                      >
                        Confirm Dismiss
                      </Button>
                    </div>
                    {dismissErr && (
                      <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
                        {dismissErr}
                      </p>
                    )}
                  </div>
                )}
              </div>
            ))
          )}

          {staffPatterns && staffPatterns.length > 0 && (
            <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 text-xs dark:border-indigo-900 dark:bg-indigo-950/20">
              <p className="flex items-center gap-1.5 font-semibold text-indigo-900 dark:text-indigo-200">
                <ShieldCheck className="h-4 w-4" />
                Admin-Only Aggregated Process Patterns
              </p>
              <ul className="mt-2 space-y-1 text-indigo-900 dark:text-indigo-200">
                {staffPatterns.map((sp) => (
                  <li key={sp.actorId}>
                    <Info className="mr-1 inline h-3.5 w-3.5" />
                    Operator ID <span className="font-mono">{sp.actorId.slice(0, 10)}</span>:{' '}
                    {sp.count} low-photo deliveries — {sp.note}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
