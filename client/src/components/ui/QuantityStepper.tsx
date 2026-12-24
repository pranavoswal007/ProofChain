import { Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface QuantityStepperProps {
  value: number | '';
  onChange: (next: number | '') => void;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  placeholder?: string;
  className?: string;
}

export function QuantityStepper({
  value,
  onChange,
  min = 0,
  max = 999999,
  step = 1,
  label,
  placeholder = '—',
  className,
}: QuantityStepperProps) {
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const numericValue = typeof value === 'number' ? value : null;

  return (
    <div
      className={cn('inline-flex items-center gap-1.5', className)}
      role="group"
      aria-label={label}
    >
      <button
        type="button"
        onClick={() => onChange(numericValue === null ? min : clamp(numericValue - step))}
        disabled={numericValue === null || numericValue <= min}
        aria-label={`Decrease ${label}`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 active:bg-slate-200 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <Minus className="h-4 w-4" aria-hidden="true" />
      </button>

      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={value === '' ? '' : String(value)}
        placeholder={placeholder}
        role="spinbutton"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={numericValue ?? undefined}
        onChange={(e) => {
          const digits = e.target.value.replace(/[^0-9]/g, '');
          if (digits === '') {
            onChange('');
            return;
          }
          const parsed = Number.parseInt(digits, 10);
          onChange(Number.isNaN(parsed) ? '' : clamp(parsed));
        }}
        className="h-11 w-20 rounded-xl border border-slate-200 bg-white text-center text-base font-semibold tabular-nums text-slate-900 placeholder:text-slate-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50"
      />

      <button
        type="button"
        onClick={() => onChange(numericValue === null ? min : clamp(numericValue + step))}
        disabled={numericValue !== null && numericValue >= max}
        aria-label={`Increase ${label}`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-100 active:bg-slate-200 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
