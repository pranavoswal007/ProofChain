import { cn } from '@/lib/utils';

export type SemanticTone = 'matched' | 'partial' | 'discrepancy' | 'neutral';

const TONE_MAP: Record<string, SemanticTone> = {
  // PO statuses
  Received: 'matched',
  'Partially Received': 'partial',
  Closed: 'neutral',
  Open: 'neutral',
  'In Receiving': 'neutral',
  Draft: 'neutral',
  Cancelled: 'discrepancy',

  // Shipment statuses
  Matched: 'matched',
  Partial: 'partial',
  Discrepancy: 'discrepancy',
  'Pending Verification': 'neutral',

  // Dispute statuses
  Resolved: 'matched',
  'Supplier Notified': 'partial',
  'Supplier Responded': 'partial',
  'Under Review': 'partial',
  Escalated: 'discrepancy',

  // Evidence severities
  info: 'matched',
  warning: 'partial',
  critical: 'discrepancy',

  // Explicit semantic helpers
  matched: 'matched',
  partial: 'partial',
  discrepancy: 'discrepancy',
  shortage: 'discrepancy',
  damaged: 'discrepancy',
  overage: 'partial',
};

const TONE_CLASSES: Record<SemanticTone, string> = {
  matched:
    'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
  partial:
    'bg-amber-50 text-amber-800 border-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70',
  discrepancy:
    'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
  neutral:
    'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

const DOT_CLASSES: Record<SemanticTone, string> = {
  matched: 'bg-emerald-500',
  partial: 'bg-amber-500',
  discrepancy: 'bg-rose-500',
  neutral: 'bg-slate-400',
};

export function StatusBadge({
  status,
  tone,
  label,
  className,
}: {
  status: string;
  tone?: SemanticTone;
  label?: string;
  className?: string;
}) {
  const resolvedTone = tone ?? TONE_MAP[status] ?? 'neutral';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap',
        TONE_CLASSES[resolvedTone],
        className,
      )}
    >
      <span
        className={cn('h-1.5 w-1.5 rounded-full', DOT_CLASSES[resolvedTone])}
        aria-hidden="true"
      />
      {label ?? status}
    </span>
  );
}
