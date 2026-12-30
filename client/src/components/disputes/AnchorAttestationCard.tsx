import { AlertTriangle, Anchor, CheckCircle2, Clock, RefreshCw, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { usePOAnchorVerify, useTriggerAnchorNow } from '@/api/hooks';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { formatDateTimeOrgAndUtc } from '@/lib/utils';

export function AnchorAttestationCard({ poId, userRole }: { poId: string; userRole?: string }) {
  const verifyQuery = usePOAnchorVerify(poId, true);
  const anchorNowMut = useTriggerAnchorNow(poId);
  const [anchorActionMsg, setAnchorActionMsg] = useState<string | null>(null);
  const isAdmin = userRole === 'Admin';
  const data = verifyQuery.data;

  const statusTone =
    data?.status === 'verified'
      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-200'
      : data?.status === 'pending'
        ? 'border-amber-200 bg-amber-50/70 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200'
        : data?.status === 'unanchored'
          ? 'border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-200'
          : 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-200';

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <Anchor className="h-4 w-4 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
          <CardTitle className="text-base">External Merkle & Timestamp Anchor</CardTitle>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={verifyQuery.isFetching}
            onClick={() => void verifyQuery.refetch()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${verifyQuery.isFetching ? 'animate-spin' : ''}`} />
            Verify anchor
          </Button>
          {isAdmin && (
            <Button
              type="button"
              size="sm"
              disabled={anchorNowMut.isPending}
              onClick={async () => {
                setAnchorActionMsg(null);
                try {
                  const res = await anchorNowMut.mutateAsync();
                  setAnchorActionMsg(
                    res.anchored
                      ? `Sealed epoch #${res.epoch ?? 0} (${res.status ?? 'pending'}).`
                      : (res.reason ?? 'All PO heads already anchored.'),
                  );
                } catch (err) {
                  setAnchorActionMsg(
                    err instanceof Error ? err.message : 'Unable to trigger anchor batch',
                  );
                }
              }}
            >
              {anchorNowMut.isPending ? 'Anchoring…' : 'Anchor now'}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {verifyQuery.isLoading ? (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Checking external anchor batch & Ed25519 signature…
          </p>
        ) : data ? (
          <>
            <div
              role="status"
              aria-live="polite"
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-xs ${statusTone}`}
            >
              {data.status === 'verified' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : data.status === 'pending' ? (
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              ) : data.status === 'unanchored' ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold">
                  {data.status === 'verified' && data.anchoredSeq !== null && data.genTime
                    ? `Anchored through event #${data.anchoredSeq} at ${formatDateTimeOrgAndUtc(data.genTime).local} (${data.newerUnanchoredCount} newer events unanchored)`
                    : data.message}
                </p>
                {data.root && (
                  <p className="break-all font-mono text-[11px] opacity-90">
                    Epoch #{data.epoch ?? 0} · Key {data.keyId ?? '—'} · Root{' '}
                    {data.root.slice(0, 16)}…
                  </p>
                )}
              </div>
            </div>

            {anchorActionMsg && (
              <p className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
                {anchorActionMsg}
              </p>
            )}

            <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
              What this proves: the per-organization Merkle root and event hash through{' '}
              {data.anchoredSeq !== null ? `#${data.anchoredSeq}` : 'the latest anchor'} existed at
              the external timestamp authority&apos;s <span className="font-mono">genTime</span>.
              Events appended since the last anchor rely on the server HMAC chain until the next
              batch. Third parties verify packs offline via{' '}
              <span className="font-mono">npm run verify:pack</span> without server secrets.
            </p>
          </>
        ) : (
          <p className="text-xs text-slate-500">Unable to load external anchor verification.</p>
        )}
      </CardContent>
    </Card>
  );
}
