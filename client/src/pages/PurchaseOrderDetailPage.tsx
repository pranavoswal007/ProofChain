import {
  ArrowLeft,
  CheckCircle2,
  Lock,
  PackageCheck,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  useCloseReceiving,
  useCreateEvidencePack,
  useDisputes,
  usePOEvents,
  usePOEvidencePacks,
  usePOVerify,
  usePurchaseOrder,
  useRefreshPackAnchor,
  useShipments,
} from '@/api/hooks';
import { apiClient, type EvidencePackManifestDTO } from '@/api/client';
import { AnchorAttestationCard } from '@/components/disputes/AnchorAttestationCard';
import { IntegrityGateBanner } from '@/components/disputes/IntegrityGateBanner';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Skeleton } from '@/components/ui/Skeleton';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useAuth } from '@/context/AuthContext';
import { formatCurrency, formatDate, formatDateTime } from '@/lib/utils';

const ShipmentFillBox3D = lazy(() => import('@/components/three/ShipmentFillBox3D'));

export function PurchaseOrderDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const currency = user?.currency ?? 'INR';
  const poQuery = usePurchaseOrder(id);
  const canManage = user?.role === 'Admin' || user?.role === 'Manager';
  const isBlindWarehouse =
    user?.role === 'Warehouse' && Boolean(poQuery.data?.effectiveBlindReceiving);
  const shipmentsQuery = useShipments({ poId: id, limit: 50 });
  const eventsQuery = usePOEvents(id, Boolean(poQuery.data && !isBlindWarehouse));
  const verifyQuery = usePOVerify(id, canManage);
  const packsQuery = usePOEvidencePacks(id, canManage);
  const createPackMut = useCreateEvidencePack(id ?? '');
  const refreshPackAnchorMut = useRefreshPackAnchor(id ?? '');
  const [packVariant, setPackVariant] = useState<'internal' | 'shareable'>('internal');
  const [packError, setPackError] = useState<string | null>(null);
  const [manifestModal, setManifestModal] = useState<EvidencePackManifestDTO | null>(null);
  const disputesQuery = useDisputes({ limit: 50 }, canManage);
  const closeReceiving = useCloseReceiving(id ?? '');

  if (poQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-12 w-72" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  const po = poQuery.data;
  if (!po) {
    return (
      <Card>
        <CardContent className="p-8 text-center">
          <p className="text-sm text-slate-500">Purchase Order not found.</p>
          <Link to="/purchase-orders" className="mt-4 inline-block">
            <Button variant="outline">Back to Purchase Orders</Button>
          </Link>
        </CardContent>
      </Card>
    );
  }

  const shipments = shipmentsQuery.data?.items ?? [];
  const poDisputes = (disputesQuery.data?.items ?? []).filter((d) => {
    const dPoId =
      typeof d.poId === 'object' && d.poId !== null ? (d.poId as { _id: string })._id : d.poId;
    return dPoId === po._id;
  });

  const receivedBySku = new Map<string, { received: number; damaged: number }>();
  for (const s of shipments) {
    for (const li of s.lineItems) {
      const prev = receivedBySku.get(li.sku) ?? { received: 0, damaged: 0 };
      receivedBySku.set(li.sku, {
        received: prev.received + li.receivedQty,
        damaged: prev.damaged + (li.damagedQty ?? 0),
      });
    }
  }

  const isBlindForUser = user?.role === 'Warehouse' && Boolean(po.effectiveBlindReceiving);
  const canSeePrices = user?.role !== 'Warehouse' || Boolean(user?.warehouseCanSeePrices);
  const canClose =
    (user?.role === 'Admin' || user?.role === 'Manager') &&
    po.status !== 'Closed' &&
    po.status !== 'Cancelled';
  const canReceive =
    (user?.role === 'Admin' || user?.role === 'Manager' || user?.role === 'Warehouse') &&
    po.status !== 'Closed' &&
    po.status !== 'Cancelled';

  const supplierName =
    typeof po.supplierId === 'object' && po.supplierId !== null ? po.supplierId.name : 'Supplier';

  return (
    <div className="space-y-6">
      {canManage && (
        <IntegrityGateBanner poId={po._id} poNumber={po.poNumber} integrity={po.integrityStatus} />
      )}

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Link
            to="/purchase-orders"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
            aria-label="Back to Purchase Orders"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                {po.poNumber}
              </h1>
              <StatusBadge status={po.status} />
            </div>
            <p className="mt-0.5 text-sm text-slate-500">
              {supplierName} · Expected {formatDate(po.expectedDeliveryDate)}
              {canSeePrices && po.totalValue !== undefined && (
                <>
                  {' '}
                  ·{' '}
                  <span className="font-medium tabular-nums text-slate-700 dark:text-slate-300">
                    {formatCurrency(po.totalValue, currency)}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2.5">
          {canReceive && (
            <Link to={`/receive?poId=${po._id}`}>
              <Button>
                <PackageCheck className="h-4 w-4" />
                Receive Delivery
              </Button>
            </Link>
          )}
          {canClose && (
            <Button
              variant="outline"
              disabled={closeReceiving.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    'Close receiving on this PO? Any unreceived balance will trigger final discrepancy reconciliation.',
                  )
                ) {
                  closeReceiving.mutate(undefined);
                }
              }}
            >
              <Lock className="h-4 w-4" />
              {closeReceiving.isPending ? 'Closing…' : 'Close Receiving'}
            </Button>
          )}
        </div>
      </div>

      {/* Line Items Table */}
      <Card>
        <CardHeader>
          <CardTitle>
            {isBlindForUser ? 'Line Items (Blind Receiving)' : 'Ordered vs. Cumulative Received'}
          </CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 dark:border-slate-800">
                <th className="pb-3 pr-4">SKU</th>
                <th className="pb-3 pr-4">Item</th>
                {!isBlindForUser && <th className="pb-3 pr-4 text-right">Ordered</th>}
                <th className="pb-3 pr-4 text-right">Received</th>
                <th className="pb-3 pr-4 text-right">Damaged</th>
                {canSeePrices && !isBlindForUser && <th className="pb-3 text-right">Unit Price</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
              {po.lineItems.map((item) => {
                const counts = receivedBySku.get(item.sku) ?? { received: 0, damaged: 0 };
                return (
                  <tr key={item.sku}>
                    <td className="py-3.5 pr-4 font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {item.sku}
                    </td>
                    <td className="py-3.5 pr-4 text-slate-900 dark:text-slate-100">{item.name}</td>
                    {!isBlindForUser && (
                      <td className="py-3.5 pr-4 text-right font-semibold tabular-nums">
                        {item.orderedQty ?? '—'}
                      </td>
                    )}
                    <td className="py-3.5 pr-4 text-right tabular-nums">{counts.received}</td>
                    <td className="py-3.5 pr-4 text-right tabular-nums text-rose-600 dark:text-rose-400">
                      {counts.damaged}
                    </td>
                    {canSeePrices && !isBlindForUser && (
                      <td className="py-3.5 text-right tabular-nums">
                        {item.unitPrice === undefined
                          ? '—'
                          : formatCurrency(item.unitPrice, currency)}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Shipments */}
        <Card>
          <CardHeader>
            <CardTitle>Recorded Shipments ({shipments.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {shipments.length === 0 ? (
              <p className="text-sm text-slate-500">No deliveries recorded for this PO yet.</p>
            ) : (
              shipments.map((s) => (
                <div
                  key={s._id}
                  className="flex items-center justify-between rounded-xl border border-slate-200/80 p-3.5 dark:border-slate-800"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {s.deliveryNo}
                    </p>
                    <p className="text-xs text-slate-500">
                      Received {formatDateTime(s.receivedAt)}
                      {!isBlindForUser &&
                        ` · ${s.isFinalDelivery ? 'Final delivery' : 'Partial delivery'}`}
                    </p>
                  </div>
                  <StatusBadge status={s.status} />
                </div>
              ))
            )}

            {!isBlindForUser && user?.role !== 'Warehouse' && poDisputes.length > 0 && (
              <div className="pt-3">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Linked Disputes
                </p>
                {poDisputes.map((d) => (
                  <Link
                    key={d._id}
                    to={`/disputes/${d._id}`}
                    className="flex items-center justify-between rounded-xl border border-rose-200/70 bg-rose-50/40 p-3 text-sm transition-colors hover:bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/20"
                  >
                    {canSeePrices && d.financialImpact !== undefined ? (
                      <span className="font-medium text-rose-800 dark:text-rose-300">
                        Impact:{' '}
                        <span className="tabular-nums">
                          {formatCurrency(d.financialImpact, currency)}
                        </span>
                      </span>
                    ) : (
                      <span className="font-medium text-rose-800 dark:text-rose-300">
                        Open Dispute
                      </span>
                    )}
                    <StatusBadge status={d.status} />
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Verified Delivery Ledger */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Delivery Ledger Chain</CardTitle>
            {verifyQuery.data && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                  verifyQuery.data.valid
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                }`}
              >
                {verifyQuery.data.valid ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Verified ({verifyQuery.data.totalEvents} events)
                  </>
                ) : (
                  <>
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Tamper detected at #{verifyQuery.data.brokenAtIndex}
                  </>
                )}
              </span>
            )}
          </CardHeader>
          <CardContent className="max-h-96 space-y-2.5 overflow-y-auto">
            {isBlindForUser ? (
              <p className="text-sm text-slate-500">
                Ledger event details are restricted in blind receiving mode.
              </p>
            ) : (
              (eventsQuery.data ?? []).map((evt) => (
                <div
                  key={evt._id}
                  className="flex items-start gap-3 rounded-xl border border-slate-200/70 p-3 text-xs dark:border-slate-800"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        #{evt.seq} · {evt.type}
                      </span>
                      <span className="text-slate-400">{formatDateTime(evt.timestamp)}</span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
                      sha:{evt.hash.slice(0, 16)}…
                    </p>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Shipment 3D Fill Box — STRICTLY gated on server-provided fulfillmentSummary (omitted for blind/prices-hidden Warehouse) */}
      {po.fulfillmentSummary && (
        <Card>
          <CardHeader>
            <CardTitle>Fulfilment Volume Visual</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 items-center gap-6 sm:grid-cols-12">
            <div className="space-y-2 sm:col-span-6">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                <span className="tabular-nums font-semibold">
                  {po.fulfillmentSummary.receivedGoodUnits}
                </span>{' '}
                of{' '}
                <span className="tabular-nums font-semibold">
                  {po.fulfillmentSummary.orderedUnits}
                </span>{' '}
                good units received (
                <span className="tabular-nums font-semibold">
                  {Math.round(po.fulfillmentSummary.fillRatio * 100)}%
                </span>
                )
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Reflects cumulative non-damaged deliveries against Purchase Order baseline.
              </p>
            </div>
            <div className="sm:col-span-6">
              <Suspense fallback={<Skeleton className="h-40 w-full" />}>
                <ShipmentFillBox3D
                  fillRatio={po.fulfillmentSummary.fillRatio}
                  orderedUnits={po.fulfillmentSummary.orderedUnits}
                  receivedGoodUnits={po.fulfillmentSummary.receivedGoodUnits}
                />
              </Suspense>
            </div>
          </CardContent>
        </Card>
      )}

      {/* External Anchor Verification Card (Admin / Manager) */}
      {canManage && <AnchorAttestationCard poId={po._id} userRole={user?.role} />}

      {/* Evidence Packs Card (Admin / Manager) */}
      {canManage && (
        <Card>
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Tamper-Evident Evidence Packs (PDF & Manifest)</CardTitle>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
                Includes original-file SHA-256 manifest, attested ledger head, and public
                verification QR.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Evidence pack variant"
                value={packVariant}
                onChange={(e) => setPackVariant(e.target.value as 'internal' | 'shareable')}
                className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <option value="internal">Internal Audit (Full)</option>
                <option value="shareable">Shareable (Supplier-Safe Redacted)</option>
              </select>
              <Button
                type="button"
                size="sm"
                disabled={
                  createPackMut.isPending ||
                  Boolean(
                    po.integrityStatus &&
                    !po.integrityStatus.valid &&
                    !po.integrityStatus.acknowledged,
                  )
                }
                onClick={async () => {
                  setPackError(null);
                  try {
                    await createPackMut.mutateAsync(packVariant);
                  } catch (err) {
                    setPackError(err instanceof Error ? err.message : 'Unable to generate pack');
                  }
                }}
              >
                {createPackMut.isPending ? 'Generating…' : 'Generate Evidence Pack'}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {po.integrityStatus &&
              !po.integrityStatus.valid &&
              !po.integrityStatus.acknowledged && (
                <p className="text-xs font-medium text-rose-700 dark:text-rose-300">
                  Blocked: Ledger tamper must be acknowledged by an Admin before generating an
                  Evidence Pack.
                </p>
              )}
            {packError && (
              <p className="text-xs font-medium text-rose-700 dark:text-rose-300">{packError}</p>
            )}
            {(packsQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                No evidence packs generated for this Purchase Order yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {(packsQuery.data ?? []).map((p) => (
                  <div
                    key={p.packId}
                    className="flex flex-col gap-2.5 rounded-xl border border-slate-200/80 p-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                          Pack {p.packId.slice(0, 12)}…
                        </span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {p.variant}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            p.status === 'ready'
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : p.status === 'failed'
                                ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          }`}
                        >
                          {p.status}
                        </span>
                        {!p.integrityValid && (
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800 dark:bg-rose-950 dark:text-rose-200">
                            INTEGRITY CHECK FAILED STAMPED
                          </span>
                        )}
                      </div>
                      <p className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        Head seq #{p.attestedValidAtSeq}
                        {p.packSha256 ? ` · PDF sha256:${p.packSha256.slice(0, 14)}…` : ''}
                      </p>
                    </div>
                    {p.status === 'ready' && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            const blob = await apiClient.downloadEvidencePackPdf(po._id, p.packId);
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `ProofChain-${po.poNumber}-${p.variant}.pdf`;
                            a.click();
                            URL.revokeObjectURL(url);
                          }}
                        >
                          Download PDF
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            const manifest = await apiClient.getEvidencePackManifest(
                              po._id,
                              p.packId,
                            );
                            setManifestModal(manifest);
                          }}
                        >
                          Manifest JSON
                        </Button>
                        <Link
                          to={`/verify/${p.packId}${p.packSha256 ? `?hash=${p.packSha256}` : ''}`}
                          className="inline-flex min-h-[36px] items-center rounded-xl border border-indigo-200 bg-indigo-50 px-3 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200"
                        >
                          Verify Page →
                        </Link>
                        {p.anchorStatus !== 'anchored' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={refreshPackAnchorMut.isPending}
                            onClick={() => void refreshPackAnchorMut.mutateAsync(p.packId)}
                          >
                            {refreshPackAnchorMut.isPending
                              ? 'Refreshing…'
                              : 'Refresh anchor proof'}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {manifestModal && (
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    manifest.json ({manifestModal.files.length} files)
                  </span>
                  <button
                    type="button"
                    onClick={() => setManifestModal(null)}
                    className="text-xs font-medium text-slate-600 hover:underline dark:text-slate-300"
                  >
                    Close
                  </button>
                </div>
                <pre className="max-h-48 overflow-auto font-mono text-[11px] text-slate-800 dark:text-slate-200">
                  {JSON.stringify(manifestModal, null, 2)}
                </pre>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
