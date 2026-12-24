import { AlertTriangle, ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiClient } from '@/api/client';
import { useDisputes, useSuppliers } from '@/api/hooks';
import { SlaCountdownChip } from '@/components/disputes/SlaCountdownChip';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency } from '@/lib/utils';

const STATUS_OPTIONS = [
  '',
  'Open',
  'Supplier Notified',
  'Supplier Responded',
  'Under Review',
  'Escalated',
  'Resolved',
] as const;

export function DisputesPage() {
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';
  const canSeePrices = user?.role !== 'Warehouse' || Boolean(user?.warehouseCanSeePrices);

  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);

  const suppliersQuery = useSuppliers({ page: 1, limit: 100 });
  const query = useDisputes({
    page,
    limit: 20,
    ...(status ? { status } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(overdueOnly ? { overdueOnly: true } : {}),
  });

  const items = query.data?.items ?? [];
  const pagination = query.data?.pagination;
  const serverNow = query.data?.serverNow;

  if (
    query.error instanceof ApiError &&
    (query.error.status === 403 || query.error.status === 401)
  ) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-sm text-slate-600 dark:text-slate-300">
          {query.error.message || 'Dispute access is restricted for your role.'}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Disputes
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Automated discrepancy claims, supplier portal responses, payment holds, and SLA timers.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={async () => {
              const blob = await apiClient.downloadDiscrepancyReport({
                format: 'csv',
                ...(status ? { status } : {}),
                ...(supplierId ? { supplierId } : {}),
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `proofchain-discrepancies-${new Date().toISOString().slice(0, 10)}.csv`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            Export CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={async () => {
              const blob = await apiClient.downloadDiscrepancyReport({
                format: 'pdf',
                ...(status ? { status } : {}),
                ...(supplierId ? { supplierId } : {}),
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `proofchain-discrepancies-${new Date().toISOString().slice(0, 10)}.pdf`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            Export PDF
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          <div className="flex-1">
            <label htmlFor="dispute-filter-status" className="sr-only">
              Filter by status
            </label>
            <select
              id="dispute-filter-status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s || 'all'} value={s}>
                  {s ? s : 'All statuses'}
                </option>
              ))}
            </select>
          </div>

          <div className="flex-1">
            <label htmlFor="dispute-filter-supplier" className="sr-only">
              Filter by supplier
            </label>
            <select
              id="dispute-filter-supplier"
              value={supplierId}
              onChange={(e) => {
                setSupplierId(e.target.value);
                setPage(1);
              }}
              className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">All suppliers</option>
              {(suppliersQuery.data?.items ?? []).map((sup) => (
                <option key={sup._id} value={sup._id}>
                  {sup.name}
                </option>
              ))}
            </select>
          </div>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3.5 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={overdueOnly}
              onChange={(e) => {
                setOverdueOnly(e.target.checked);
                setPage(1);
              }}
              className="h-4 w-4 rounded border-slate-300 text-indigo-600"
            />
            Overdue SLA only
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {query.isLoading ? (
            <div className="space-y-3 p-6">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <AlertTriangle className="h-8 w-8 text-slate-400" aria-hidden="true" />
              <h2 className="mt-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
                No disputes match these filters
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Discrepancies detected during receiving appear here automatically.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
              {items.map((d) => {
                const poObj = typeof d.poId === 'object' && d.poId !== null ? d.poId : undefined;
                const supObj =
                  typeof d.supplierId === 'object' && d.supplierId !== null
                    ? d.supplierId
                    : undefined;
                const inclTax =
                  d.financialImpactInclTax && d.financialImpactInclTax > 0
                    ? d.financialImpactInclTax
                    : d.financialImpact;

                return (
                  <Link
                    key={d._id}
                    to={`/disputes/${d._id}`}
                    className="flex flex-col gap-3 p-4 transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between sm:px-6 dark:hover:bg-slate-800/40"
                  >
                    <div className="min-w-0 space-y-1.5 pr-4">
                      <div className="flex flex-wrap items-center gap-2">
                        {poObj?.poNumber && (
                          <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {poObj.poNumber}
                          </span>
                        )}
                        <StatusBadge status={d.status} />
                        <SlaCountdownChip
                          slaDeadline={d.slaDeadline}
                          serverNow={serverNow}
                          disputeStatus={d.status}
                        />
                        {poObj?.paymentHold?.active && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            Hold active
                          </span>
                        )}
                      </div>
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                        {supObj?.name ? `${supObj.name} · ` : ''}
                        {d.reason}
                      </p>
                    </div>
                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      {canSeePrices && d.financialImpact !== undefined && (
                        <div className="text-right">
                          <span className="block text-base font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                            {formatCurrency(inclTax, currency)}
                          </span>
                          {(d.taxTotal ?? 0) > 0 && (
                            <span className="block text-[11px] text-slate-500 tabular-nums">
                              incl. GST ({formatCurrency(d.financialImpact, currency)} ex-tax)
                            </span>
                          )}
                        </div>
                      )}
                      <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                        Open →
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {pagination && pagination.totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">
            Page {pagination.page} of {pagination.totalPages} ({pagination.total} disputes)
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!pagination.hasPrev}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
              Prev
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!pagination.hasNext}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
