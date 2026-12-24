import { useVirtualizer } from '@tanstack/react-virtual';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileWarning,
  Lock,
  MessageSquare,
  Package,
  ShieldAlert,
  Truck,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { EvidenceDTO, TimelineItemDTO } from '@/api/client';
import { AuthImage } from '@/components/ui/AuthImage';
import { cn, formatDateTimeOrgAndUtc, formatEvidenceDisplayName } from '@/lib/utils';

export type TimelineFilter = 'All' | 'Evidence' | 'Supplier' | 'Internal';

function getEventIcon(type: string) {
  if (type.startsWith('EVIDENCE_') || type === 'DRIVER_SIGNATURE_REFUSED') return Camera;
  if (type.startsWith('SUPPLIER_')) return Truck;
  if (type === 'COMMENT_ADDED') return MessageSquare;
  if (type.startsWith('SLA_') || type === 'DELIVERY_WINDOW_PASSED_NOTICE') return Clock;
  if (type.startsWith('PAYMENT_HOLD')) return Lock;
  if (type === 'DISPUTE_RESOLVED') return CheckCircle2;
  if (type === 'DISPUTE_ESCALATED') return ShieldAlert;
  if (type === 'DISPUTE_OPENED') return FileWarning;
  return Package;
}

function matchesFilter(item: TimelineItemDTO, filter: TimelineFilter): boolean {
  if (filter === 'All') return true;
  if (filter === 'Evidence') {
    return item.type.startsWith('EVIDENCE_') || item.type === 'DRIVER_SIGNATURE_REFUSED';
  }
  if (filter === 'Supplier') {
    return item.type.startsWith('SUPPLIER_') || item.visibility === 'shared';
  }
  if (filter === 'Internal') {
    return item.visibility === 'internal';
  }
  return true;
}

export function EvidenceTimeline({
  items,
  evidenceMap,
  isLoading,
  timezone = 'Asia/Kolkata',
  canSeeInternal = true,
  filter: controlledFilter,
  onFilterChange,
  initialVisibleCount,
  onShareComment,
  sharingNoteId,
}: {
  items: TimelineItemDTO[];
  evidenceMap?: Map<string, EvidenceDTO>;
  isLoading?: boolean;
  timezone?: string;
  canSeeInternal?: boolean;
  filter?: TimelineFilter;
  onFilterChange?: (f: TimelineFilter) => void;
  initialVisibleCount?: number;
  onShareComment?: (noteId: string) => Promise<void>;
  sharingNoteId?: string | null;
}) {
  const [localFilter, setLocalFilter] = useState<TimelineFilter>('All');
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [showAll, setShowAll] = useState<boolean>(false);
  const scrollParentRef = useRef<HTMLDivElement | null>(null);
  const shouldReduceMotion = useReducedMotion();

  const filter = controlledFilter ?? localFilter;
  const setFilter = onFilterChange ?? setLocalFilter;

  const filterChips: TimelineFilter[] = canSeeInternal
    ? ['All', 'Evidence', 'Supplier', 'Internal']
    : ['All', 'Evidence', 'Supplier'];

  const filtered = useMemo(
    () => items.filter((item) => matchesFilter(item, filter)),
    [items, filter],
  );

  const visibleItems = useMemo(() => {
    if (
      initialVisibleCount &&
      initialVisibleCount > 0 &&
      !showAll &&
      filtered.length > initialVisibleCount
    ) {
      return filtered.slice(0, initialVisibleCount);
    }
    return filtered;
  }, [filtered, initialVisibleCount, showAll]);

  const shouldVirtualize = visibleItems.length > 50;

  const rowVirtualizer = useVirtualizer({
    count: visibleItems.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 112,
    overscan: 8,
    enabled: shouldVirtualize,
  });

  const handleCopyHash = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHash(hash);
      window.setTimeout(() => setCopiedHash((prev) => (prev === hash ? null : prev)), 1800);
    } catch {
      // Clipboard blocked in non-HTTPS test context; ignored cleanly
    }
  };

  const renderTimelineRow = (item: TimelineItemDTO, idx: number) => {
    const Icon = getEventIcon(item.type);
    const ts = formatDateTimeOrgAndUtc(item.timestamp, timezone);
    const ev = item.evidenceId ? evidenceMap?.get(item.evidenceId) : undefined;
    const animateEntry = !shouldReduceMotion && idx < 20;

    const cardContent = (
      <article
        tabIndex={0}
        aria-label={`Sequence ${item.seq}: ${item.summary}`}
        className="group relative flex gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-800 dark:bg-slate-900/90"
      >
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
          <Icon className="h-4 w-4" aria-hidden="true" />
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                #{item.seq}
              </span>
              <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                {item.actorLabel}
              </span>
              {canSeeInternal && (
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase',
                    item.visibility === 'shared'
                      ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200'
                      : 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
                  )}
                >
                  {item.visibility}
                </span>
              )}
            </div>

            <time
              dateTime={item.timestamp}
              title={`UTC: ${ts.utc}`}
              className="cursor-help text-xs text-slate-600 underline decoration-slate-400 decoration-dotted underline-offset-2 dark:text-slate-300"
            >
              {ts.local}
            </time>
          </div>

          <p className="text-sm text-slate-800 dark:text-slate-200">{item.summary}</p>

          {item.body && (
            <blockquote className="rounded-xl border-l-2 border-indigo-400 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-950/60 dark:text-slate-300">
              {item.body}
            </blockquote>
          )}

          {ev && (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <AuthImage
                src={ev.previewUrl ?? ev.url}
                alt={ev.filename}
                mimeType={ev.previewUrl ? 'image/jpeg' : ev.mimeType}
                className="h-14 w-14"
              />
              <div className="min-w-0 space-y-1">
                <p className="truncate text-xs font-medium text-slate-700 dark:text-slate-200">
                  {formatEvidenceDisplayName(ev)}
                </p>
                {canSeeInternal && (ev.suspiciousFlags ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {ev.suspiciousFlags.map((flag) => (
                      <span
                        key={`${ev._id}-${flag.code}`}
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[10px] font-medium',
                          flag.severity === 'critical'
                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                            : 'bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
                        )}
                      >
                        {flag.code}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => void handleCopyHash(item.shortHash)}
              aria-label={`Copy event hash ${item.shortHash}`}
              className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {copiedHash === item.shortHash ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  {item.shortHash}
                </>
              )}
            </button>
            {(() => {
              const noteId = (item as TimelineItemDTO & { payload?: { noteId?: string } }).payload
                ?.noteId;
              if (
                !canSeeInternal ||
                item.visibility !== 'internal' ||
                item.type !== 'COMMENT_ADDED' ||
                !noteId ||
                !onShareComment
              ) {
                return null;
              }
              return (
                <button
                  type="button"
                  disabled={sharingNoteId === noteId}
                  onClick={() => void onShareComment(noteId)}
                  className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200 dark:hover:bg-indigo-900/50"
                >
                  {sharingNoteId === noteId ? 'Sharing…' : 'Share with supplier'}
                </button>
              );
            })()}
          </div>
        </div>
      </article>
    );

    if (!animateEntry) {
      return <div key={item._id}>{cardContent}</div>;
    }

    return (
      <motion.div
        key={item._id}
        initial={{ y: 6 }}
        animate={{ y: 0 }}
        transition={{ duration: 0.16, ease: 'easeOut', delay: Math.min(idx * 0.015, 0.15) }}
      >
        {cardContent}
      </motion.div>
    );
  };

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Filter timeline events" className="flex flex-wrap gap-2">
        {filterChips.map((chip) => {
          const active = filter === chip;
          return (
            <button
              key={chip}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(chip)}
              className={cn(
                'min-h-[40px] rounded-xl border px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600',
                active
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800',
              )}
            >
              {chip}
            </button>
          );
        })}
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
          <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        </div>
      ) : filtered.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500 dark:border-slate-800">
          No ledger events match the selected filter.
        </p>
      ) : shouldVirtualize ? (
        <div
          ref={scrollParentRef}
          className="max-h-[540px] overflow-y-auto pr-1"
          aria-label="Virtualized evidence timeline"
        >
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: 'relative',
              width: '100%',
            }}
          >
            {rowVirtualizer.getVirtualItems().map((vItem) => {
              const item = visibleItems[vItem.index]!;
              return (
                <div
                  key={vItem.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${vItem.start}px)`,
                  }}
                  className="pb-3"
                >
                  {renderTimelineRow(item, vItem.index)}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map((item, idx) => renderTimelineRow(item, idx))}
        </div>
      )}

      {initialVisibleCount && initialVisibleCount > 0 && filtered.length > initialVisibleCount && (
        <div className="pt-1 text-center">
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {showAll ? 'Show latest 5 events' : `View all (${filtered.length} events)`}
          </button>
        </div>
      )}
    </div>
  );
}
