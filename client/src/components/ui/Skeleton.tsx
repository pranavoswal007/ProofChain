import { cn } from '@/lib/utils';

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        'pc-skeleton-shimmer rounded-xl bg-slate-200/70 dark:bg-slate-800/70',
        className,
      )}
    />
  );
}
