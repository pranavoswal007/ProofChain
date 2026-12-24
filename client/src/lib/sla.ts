/**
 * Computes clock offset between server time (`serverNow` ISO) and client Date.now().
 * Always add this offset when calculating live SLA remaining/overdue state.
 */
export function computeServerClockOffsetMs(serverNowIso?: string | null): number {
  if (!serverNowIso) return 0;
  const serverMs = Date.parse(serverNowIso);
  if (Number.isNaN(serverMs)) return 0;
  return serverMs - Date.now();
}

export interface SlaStatusDisplay {
  overdue: boolean;
  label: string;
  tone: 'matched' | 'partial' | 'discrepancy';
  diffMs: number;
}

function formatDurationCompact(absMs: number): string {
  const totalMinutes = Math.max(1, Math.floor(absMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}

export function computeSlaDisplay(
  slaDeadlineIso: string,
  clockOffsetMs: number,
  clientNowMs: number = Date.now(),
): SlaStatusDisplay {
  const deadlineMs = Date.parse(slaDeadlineIso);
  if (Number.isNaN(deadlineMs)) {
    return { overdue: false, label: 'SLA pending', tone: 'partial', diffMs: 0 };
  }

  const effectiveNowMs = clientNowMs + clockOffsetMs;
  const diffMs = deadlineMs - effectiveNowMs;

  if (diffMs < 0) {
    const overdueStr = formatDurationCompact(Math.abs(diffMs));
    return {
      overdue: true,
      label: `Overdue by ${overdueStr}`,
      tone: 'discrepancy',
      diffMs,
    };
  }

  const remainingStr = formatDurationCompact(diffMs);
  const isUrgent = diffMs < 24 * 60 * 60 * 1000;
  return {
    overdue: false,
    label: `${remainingStr} left`,
    tone: isUrgent ? 'partial' : 'matched',
    diffMs,
  };
}

/**
 * Mirrors server integer-only half-up per-line GST calculation in minor units.
 */
export function computeClientLineGstHalfUp(exTaxMinor: number, taxRateBps: number): number {
  if (exTaxMinor <= 0 || taxRateBps <= 0) return 0;
  return Math.floor((exTaxMinor * taxRateBps + 5000) / 10000);
}

export function computeClientTaxBreakdown(
  lines: Array<{ sku?: string; financialImpact?: number }>,
  taxRateBps: number,
) {
  let totalExTax = 0;
  let taxTotal = 0;
  for (const line of lines) {
    const ex = Math.max(0, Math.round(line.financialImpact ?? 0));
    const tax = computeClientLineGstHalfUp(ex, taxRateBps);
    totalExTax += ex;
    taxTotal += tax;
  }
  return {
    totalExTax,
    taxTotal,
    totalInclTax: totalExTax + taxTotal,
  };
}
