import { Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { computeSlaDisplay, computeServerClockOffsetMs } from '@/lib/sla';

/**
 * Live SLA countdown calibrated strictly against server `serverNow` offset (never raw device clock).
 */
export function SlaCountdownChip({
  slaDeadline,
  serverNow,
  disputeStatus,
}: {
  slaDeadline: string;
  serverNow?: string;
  disputeStatus?: string;
}) {
  const [tickNow, setTickNow] = useState(() => Date.now());
  const offsetMs = computeServerClockOffsetMs(serverNow);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTickNow(Date.now());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  if (disputeStatus === 'Resolved') {
    return (
      <div className="inline-flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300">
        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
        <span>SLA closed</span>
      </div>
    );
  }

  const sla = computeSlaDisplay(slaDeadline, offsetMs, tickNow);

  return (
    <div className="inline-flex items-center gap-2" aria-live="polite" aria-atomic="true">
      <StatusBadge status={sla.tone} label={sla.label} />
    </div>
  );
}
