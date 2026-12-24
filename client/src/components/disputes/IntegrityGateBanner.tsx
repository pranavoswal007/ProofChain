import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAcknowledgeIntegrity } from '@/api/hooks';
import type { IntegrityStatusDTO } from '@/api/client';
import { useAuth } from '@/context/AuthContext';

interface IntegrityGateBannerProps {
  poId: string;
  poNumber?: string;
  disputeId?: string;
  integrity?: IntegrityStatusDTO | null;
}

export function IntegrityGateBanner({
  poId,
  poNumber,
  disputeId,
  integrity,
}: IntegrityGateBannerProps) {
  const { user } = useAuth();
  const [reason, setReason] = useState('');
  const [ackError, setAckError] = useState<string | null>(null);
  const ackMutation = useAcknowledgeIntegrity(poId, disputeId);

  if (!integrity || integrity.valid) return null;

  const isAdmin = user?.role === 'Admin';
  const isAcked = Boolean(integrity.acknowledged);

  const handleAcknowledge = async (e: React.FormEvent) => {
    e.preventDefault();
    setAckError(null);
    if (reason.trim().length < 5) {
      setAckError('Please enter an acknowledgement reason of at least 5 characters.');
      return;
    }
    try {
      await ackMutation.mutateAsync(reason.trim());
      setReason('');
    } catch (err) {
      setAckError(err instanceof Error ? err.message : 'Failed to record acknowledgement.');
    }
  };

  return (
    <div
      role="alert"
      data-testid="integrity-gate-banner"
      className="rounded-2xl border border-red-300 bg-red-50 p-4 text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-100"
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="flex items-start gap-3">
          {isAcked ? (
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-300" />
          ) : (
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-700 dark:text-red-300" />
          )}
          <div className="space-y-1 text-sm">
            <p className="font-semibold">
              {isAcked
                ? `Integrity Break Acknowledged (${poNumber ?? 'PO'})`
                : `Ledger Tamper Detected — Resolve & Evidence Pack Blocked`}
            </p>
            <p className="text-xs text-red-800 dark:text-red-200">
              {integrity.brokenAtIndex != null
                ? `Verification failed at sequence #${integrity.brokenAtIndex}. `
                : 'Hash chain verification failed. '}
              {integrity.reason ?? 'The PO ledger no longer matches its HMAC-SHA256 seal.'}
            </p>
            {isAcked && integrity.acknowledgementReason ? (
              <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                Admin acknowledgement recorded in audit security log: &ldquo;
                {integrity.acknowledgementReason}&rdquo;
              </p>
            ) : (
              <p className="text-xs text-red-800 dark:text-red-200">
                {isAdmin
                  ? 'Dispute resolution and Evidence Pack generation are blocked until you record a security acknowledgement below.'
                  : 'Dispute resolution and Evidence Pack generation are blocked until an Admin reviews and acknowledges this integrity alert.'}
              </p>
            )}
          </div>
        </div>

        <Link
          to={`/purchase-orders/${poId}`}
          className="inline-flex min-h-[36px] shrink-0 items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-900 hover:bg-red-100 dark:border-red-800 dark:bg-slate-900 dark:text-red-100 dark:hover:bg-red-900/40"
        >
          Inspect PO Ledger
        </Link>
      </div>

      {!isAcked && isAdmin && (
        <form
          onSubmit={handleAcknowledge}
          className="mt-3 flex flex-col gap-2 border-t border-red-200 pt-3 sm:flex-row sm:items-center dark:border-red-900/50"
        >
          <Input
            aria-label="Integrity acknowledgement reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Admin acknowledgement reason (min 5 chars, logged to security_events)..."
            className="min-h-[44px] flex-1 border-red-300 bg-white text-slate-900 dark:border-red-800 dark:bg-slate-950 dark:text-slate-100"
          />
          <Button
            type="submit"
            variant="danger"
            disabled={ackMutation.isPending}
            className="min-h-[44px] shrink-0"
          >
            {ackMutation.isPending ? 'Recording…' : 'Acknowledge Break'}
          </Button>
        </form>
      )}

      {ackError && (
        <p className="mt-2 text-xs font-medium text-red-800 dark:text-red-200">{ackError}</p>
      )}
    </div>
  );
}
