import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Formats integer minor currency units (e.g. paise for INR, cents for USD)
 * using Intl.NumberFormat.
 */
export function formatCurrency(minorUnits: number, currency = 'INR'): string {
  const locale = currency.toUpperCase() === 'INR' ? 'en-IN' : 'en-US';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format((minorUnits ?? 0) / 100);
}

/**
 * Parses a user-typed major currency string (e.g. "1,13,280" or "1,13,280.50") strictly using
 * string/integer arithmetic into integer minor units (paise/cents) — zero floating point math.
 */
export function parseMajorCurrencyToMinorUnits(raw: string): number {
  const cleaned = String(raw ?? '')
    .replace(/[₹$,\s]/g, '')
    .trim();
  if (!cleaned) return 0;
  const negative = cleaned.startsWith('-');
  if (negative) return 0;
  const match = cleaned.match(/^(\d+)(?:\.(\d*))?$/);
  if (!match) return 0;
  const wholePart = match[1] ?? '0';
  const fracRaw = match[2] ?? '';
  const fracPadded = (fracRaw + '000').slice(0, 3);
  const twoDigits = Number.parseInt(fracPadded.slice(0, 2), 10);
  const thirdDigit = Number.parseInt(fracPadded.slice(2, 3), 10);
  const wholeMinor = Number.parseInt(wholePart, 10) * 100;
  const roundedFrac = thirdDigit >= 5 ? twoDigits + 1 : twoDigits;
  return wholeMinor + roundedFrac;
}

/**
 * Formats integer minor units as a clean editable string with en-IN digit grouping (no currency symbol).
 */
export function formatMajorInputEnIn(minorUnits: number, currency = 'INR'): string {
  const locale = currency.toUpperCase() === 'INR' ? 'en-IN' : 'en-US';
  const whole = Math.floor(Math.max(0, minorUnits) / 100);
  const rem = Math.max(0, minorUnits) % 100;
  const grouped = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(whole);
  return rem === 0 ? grouped : `${grouped}.${String(rem).padStart(2, '0')}`;
}

export function formatDate(value?: string | Date | null): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatDateTime(value?: string | Date | null): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/**
 * Formats timestamp in the org timezone (default Asia/Kolkata) plus exact UTC string for tooltip hover.
 */
export function formatDateTimeOrgAndUtc(
  value?: string | Date | null,
  timezone = 'Asia/Kolkata',
): { local: string; utc: string } {
  if (!value) return { local: '—', utc: '—' };
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return { local: '—', utc: '—' };

  const local = new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(date);

  const utc = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(date);

  return { local, utc };
}

export function formatEvidenceDisplayName(ev: {
  filename?: string;
  signatureRole?: string | null;
  signatureRefused?: boolean;
  type?: string;
}): string {
  if (ev.signatureRole === 'driver' && ev.signatureRefused) {
    return 'Driver signature status';
  }
  if (ev.filename === 'driver-absent.json') {
    return 'Driver signature status';
  }
  return ev.filename ?? ev.type ?? 'Evidence file';
}
