import { AlertTriangle, ArrowRight, ClipboardList, PackageCheck, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useDisputes, usePurchaseOrders, useShipments } from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency, formatDate } from '@/lib/utils';

export function DashboardPage() {
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';
  const isSupplier = user?.role === 'Supplier';
  const isWarehouse = user?.role === 'Warehouse';
  const canSeePrices = !isWarehouse || Boolean(user?.warehouseCanSeePrices);
  const hideDisputesSection = isWarehouse || isSupplier;

  const posQuery = usePurchaseOrders({ page: 1, limit: 5 });
  const disputesQuery = useDisputes({ page: 1, limit: 5 }, !hideDisputesSection);
  const shipmentsQuery = useShipments({ page: 1, limit: 5 });

  const openDisputes = (disputesQuery.data?.items ?? []).filter((d) => d.status !== 'Resolved');
  const totalExposure = openDisputes.reduce((sum, d) => sum + (d.financialImpact ?? 0), 0);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Operations Overview
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Track inbound deliveries, evidence verification, and active vendor disputes.
          </p>
        </div>

        {!isSupplier && (
          <div className="flex flex-wrap gap-3">
            <Link to="/receive">
              <Button>
                <PackageCheck className="h-4 w-4" />
                Receive Shipment
              </Button>
            </Link>
            {(user?.role === 'Admin' || user?.role === 'Manager') && (
              <Link to="/purchase-orders/new">
                <Button variant="outline">
                  <Plus className="h-4 w-4" />
                  New PO
                </Button>
              </Link>
            )}
          </div>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
                Purchase Orders
              </span>
              <ClipboardList className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            </div>
            {posQuery.isLoading ? (
              <Skeleton className="mt-3 h-8 w-20" />
            ) : (
              <p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {posQuery.data?.pagination.total ?? 0}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
                Recorded Shipments
              </span>
              <PackageCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            {shipmentsQuery.isLoading ? (
              <Skeleton className="mt-3 h-8 w-20" />
            ) : (
              <p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {shipmentsQuery.data?.pagination.total ?? 0}
              </p>
            )}
          </CardContent>
        </Card>

        {canSeePrices && !hideDisputesSection && (
          <Card>
            <CardContent className="p-6">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-500 dark:text-slate-400">
                  Dispute Exposure
                </span>
                <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400" />
              </div>
              {disputesQuery.isLoading ? (
                <Skeleton className="mt-3 h-8 w-28" />
              ) : (
                <p className="mt-2 text-3xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                  {formatCurrency(totalExposure, currency)}
                </p>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Recent POs & Open Disputes */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {!isSupplier && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Recent Purchase Orders</CardTitle>
              <Link
                to="/purchase-orders"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                View all <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardHeader>
            <CardContent className="space-y-3">
              {posQuery.isLoading ? (
                <>
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </>
              ) : (posQuery.data?.items ?? []).length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">No purchase orders yet.</p>
              ) : (
                posQuery.data?.items.map((po) => (
                  <Link
                    key={po._id}
                    to={`/purchase-orders/${po._id}`}
                    className="flex items-center justify-between rounded-xl border border-slate-200/80 p-3.5 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {po.poNumber}
                      </p>
                      <p className="text-xs text-slate-500">
                        Due {formatDate(po.expectedDeliveryDate)}
                        {canSeePrices && po.totalValue !== undefined && (
                          <>
                            {' '}
                            ·{' '}
                            <span className="tabular-nums">
                              {formatCurrency(po.totalValue, currency)}
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                    <StatusBadge status={po.status} />
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        )}

        {!hideDisputesSection && (
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Active Disputes</CardTitle>
              <Link
                to="/disputes"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                View all <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </CardHeader>
            <CardContent className="space-y-3">
              {disputesQuery.isLoading ? (
                <>
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </>
              ) : (disputesQuery.data?.items ?? []).length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">
                  No active discrepancies. All deliveries matched.
                </p>
              ) : (
                disputesQuery.data?.items.map((dispute) => (
                  <Link
                    key={dispute._id}
                    to={`/disputes/${dispute._id}`}
                    className="flex items-center justify-between rounded-xl border border-slate-200/80 p-3.5 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                  >
                    <div className="min-w-0 pr-3">
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                        {dispute.reason}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {canSeePrices && dispute.financialImpact !== undefined && (
                          <>
                            Impact:{' '}
                            <span className="font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                              {formatCurrency(dispute.financialImpact, currency)}
                            </span>{' '}
                            ·{' '}
                          </>
                        )}
                        SLA {formatDate(dispute.slaDeadline)}
                      </p>
                    </div>
                    <StatusBadge status={dispute.status} />
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
