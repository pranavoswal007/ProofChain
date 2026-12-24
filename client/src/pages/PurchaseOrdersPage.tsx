import { ClipboardList, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { usePurchaseOrders } from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency, formatDate } from '@/lib/utils';

const STATUS_TABS = ['All', 'Open', 'Partially Received', 'Received', 'Closed'] as const;

export function PurchaseOrdersPage() {
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';
  const canSeePrices = user?.role !== 'Warehouse' || Boolean(user?.warehouseCanSeePrices);
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const query = usePurchaseOrders({
    page,
    limit: 10,
    status: statusFilter === 'All' ? undefined : statusFilter,
    search: search.trim() || undefined,
  });

  const canCreate = user?.role === 'Admin' || user?.role === 'Manager';
  const items = query.data?.items ?? [];
  const pagination = query.data?.pagination;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Purchase Orders
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage supplier orders, track partial receiving, and verify ledger integrity.
          </p>
        </div>

        {canCreate && (
          <Link to="/purchase-orders/new">
            <Button>
              <Plus className="h-4 w-4" />
              Create PO
            </Button>
          </Link>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setStatusFilter(tab);
                setPage(1);
              }}
              className={`min-h-[36px] rounded-xl px-3 text-xs font-medium transition-colors ${
                statusFilter === tab
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search PO# or SKU…"
            className="pl-9"
          />
        </div>
      </div>

      {/* List */}
      <Card>
        <CardContent className="p-0">
          {query.isLoading ? (
            <div className="space-y-3 p-6">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500 dark:bg-slate-800">
                <ClipboardList className="h-6 w-6" />
              </div>
              <h3 className="mt-4 text-sm font-semibold text-slate-900 dark:text-slate-100">
                No purchase orders found
              </h3>
              <p className="mt-1 max-w-sm text-sm text-slate-500">
                Try clearing your filters or create a new purchase order to begin tracking
                deliveries.
              </p>
              {canCreate && (
                <Link to="/purchase-orders/new" className="mt-4">
                  <Button size="sm">Create Purchase Order</Button>
                </Link>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-200/80 dark:divide-slate-800">
              {items.map((po) => {
                const supplierName =
                  typeof po.supplierId === 'object' && po.supplierId !== null
                    ? po.supplierId.name
                    : 'Supplier';
                const isPoBlind =
                  user?.role === 'Warehouse' &&
                  Boolean(po.effectiveBlindReceiving ?? user?.blindReceiving);
                const totalUnits = po.lineItems.reduce((s, li) => s + (li.orderedQty ?? 0), 0);

                return (
                  <Link
                    key={po._id}
                    to={`/purchase-orders/${po._id}`}
                    className="flex flex-col gap-3 p-4 transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between sm:px-6 dark:hover:bg-slate-800/40"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2.5">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {po.poNumber}
                        </span>
                        <StatusBadge status={po.status} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {supplierName} · {po.lineItems.length} SKU
                        {po.lineItems.length === 1 ? '' : 's'}
                        {!isPoBlind && totalUnits > 0 && (
                          <>
                            {' '}
                            (<span className="tabular-nums">{totalUnits}</span> units)
                          </>
                        )}{' '}
                        · Expected {formatDate(po.expectedDeliveryDate)}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      {isPoBlind ? (
                        <span className="text-xs font-semibold text-slate-500">Blind PO</span>
                      ) : canSeePrices && po.totalValue !== undefined ? (
                        <span className="text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {formatCurrency(po.totalValue, currency)}
                        </span>
                      ) : null}
                      <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                        Inspect →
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
            Page <span className="tabular-nums">{pagination.page}</span> of{' '}
            <span className="tabular-nums">{pagination.totalPages}</span> (
            <span className="tabular-nums">{pagination.total}</span> total)
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!pagination.hasPrev}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!pagination.hasNext}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
