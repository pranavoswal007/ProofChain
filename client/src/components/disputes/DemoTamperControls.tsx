import { RotateCcw, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { demoApi } from '@/api/demoClient';
import { queryKeys } from '@/api/hooks';
import { Button } from '@/components/ui/Button';

/**
 * Rendered ONLY when __PROOFCHAIN_DEMO_MODE__=true (absent from production builds),
 * user is Admin, and PO is flagged isDemo=true.
 */
export function DemoTamperControls({
  poId,
  disputeId,
  isChainValid,
  onAfterMutate,
}: {
  poId: string;
  disputeId?: string;
  isChainValid?: boolean;
  onAfterMutate?: () => void;
}) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.poVerify(poId) }),
      qc.invalidateQueries({ queryKey: ['purchase-order-timeline', poId] }),
      ...(disputeId ? [qc.invalidateQueries({ queryKey: queryKeys.dispute(disputeId) })] : []),
    ]);
    onAfterMutate?.();
  };

  const handleTamper = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await demoApi.tamperDemoPO(poId);
      setConfirmOpen(false);
      await refreshAll();
      setMsg('Demo tampering injected via raw DB collection. Verify integrity to inspect.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Unable to simulate tampering');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await demoApi.restoreDemoPO(poId);
      await refreshAll();
      setMsg('Original ledger event restored from backup.');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Unable to restore backup');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-xl border border-amber-300/80 bg-amber-50/70 p-3 dark:border-amber-800/70 dark:bg-amber-950/30">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-amber-600 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-white uppercase">
            DEMO
          </span>
          <span className="text-xs font-medium text-amber-900 dark:text-amber-200">
            Admin tamper simulation (demo PO only)
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {isChainValid !== false && !confirmOpen && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmOpen(true)}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              Simulate tampering
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void handleRestore()}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Restore
          </Button>
        </div>
      </div>

      {confirmOpen && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white/80 p-2.5 text-xs dark:border-amber-800 dark:bg-slate-900/80">
          <span className="text-slate-700 dark:text-slate-200">
            This edits seq 0 via the raw collection to demonstrate hash verification failure.
            Proceed?
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={busy}
              onClick={() => void handleTamper()}
            >
              {busy ? 'Tampering…' : 'Confirm tamper'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {msg && <p className="mt-2 text-xs text-amber-900 dark:text-amber-200">{msg}</p>}
    </div>
  );
}
