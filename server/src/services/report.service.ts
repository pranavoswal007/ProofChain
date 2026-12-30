import { Dispute, Organization } from '../models';
import { createPdfDocument } from '../utils/pdfLoader';

/**
 * Protects CSV text cells against spreadsheet formula injection (=, +, -, @, tab, CR)
 * per OWASP CSV Injection guidelines, while preserving numeric cells (including negative numbers)
 * as unprefixed numbers. Applies RFC-4180 quoting where needed.
 */
export function sanitizeCsvCell(raw: string | number | null | undefined): string {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? String(raw) : '';
  }
  const str = raw === null || raw === undefined ? '' : String(raw);
  const trimmedLeading = str.replace(/^ +/, '');
  const safe =
    str.length > 0 && /^[=+\-@\t\r]/.test(str)
      ? `'${str}`
      : trimmedLeading.length > 0 && /^[=+\-@\t\r]/.test(trimmedLeading)
        ? `'${str}`
        : str;

  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function formatMinorUnitsEnIn(minorUnits: number, currency = 'INR'): string {
  const major = (minorUnits ?? 0) / 100;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(major);
  return `${currency.toUpperCase()} ${formatted}`;
}

export interface DiscrepancyReportFilter {
  orgId: string;
  fromDate?: Date;
  toDate?: Date;
  supplierId?: string;
  status?: string;
}

async function queryReportDisputes(filter: DiscrepancyReportFilter) {
  const query: Record<string, unknown> = { orgId: filter.orgId };
  if (filter.supplierId) query.supplierId = filter.supplierId;
  if (filter.status) query.status = filter.status;
  if (filter.fromDate || filter.toDate) {
    const createdRange: Record<string, Date> = {};
    if (filter.fromDate) createdRange.$gte = filter.fromDate;
    if (filter.toDate) createdRange.$lte = filter.toDate;
    query.createdAt = createdRange;
  }

  const [org, disputes] = await Promise.all([
    Organization.findById(filter.orgId).select('name settings.currency settings.timezone').lean(),
    Dispute.find(query)
      .populate('poId', 'poNumber totalValue paymentHold')
      .populate('supplierId', 'name')
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
  ]);

  return {
    orgName: org?.name ?? 'ProofChain Organization',
    currency: org?.settings?.currency ?? 'INR',
    timezone: org?.settings?.timezone ?? 'Asia/Kolkata',
    disputes,
  };
}

export async function generateDiscrepancyReportCsv(
  filter: DiscrepancyReportFilter,
): Promise<Buffer> {
  const { currency, disputes } = await queryReportDisputes(filter);

  const headers = [
    'Dispute ID',
    'PO Number',
    'Supplier',
    'Status',
    'Ex-Tax Amount',
    'Tax Amount',
    'Incl-Tax Amount',
    'Ex-Tax Impact',
    'Tax Total',
    'Incl-Tax Impact',
    'SLA Deadline (UTC)',
    'Reason',
  ];

  const rows: string[] = [headers.map(sanitizeCsvCell).join(',')];

  for (const d of disputes) {
    const poObj = d.poId as { poNumber?: string } | null;
    const supObj = d.supplierId as { name?: string } | null;
    const inclTax =
      d.financialImpactInclTax && d.financialImpactInclTax > 0
        ? d.financialImpactInclTax
        : d.financialImpact;

    rows.push(
      [
        d._id.toString(),
        poObj?.poNumber ?? 'N/A',
        supObj?.name ?? 'Unknown Supplier',
        d.status,
        Number(((d.financialImpact ?? 0) / 100).toFixed(2)),
        Number(((d.taxTotal ?? 0) / 100).toFixed(2)),
        Number(((inclTax ?? 0) / 100).toFixed(2)),
        formatMinorUnitsEnIn(d.financialImpact, currency),
        formatMinorUnitsEnIn(d.taxTotal ?? 0, currency),
        formatMinorUnitsEnIn(inclTax, currency),
        d.slaDeadline.toISOString(),
        d.reason,
      ]
        .map(sanitizeCsvCell)
        .join(','),
    );
  }

  // UTF-8 BOM for clean Microsoft Excel ingestion
  const csvString = `\uFEFF${rows.join('\r\n')}\r\n`;
  return Buffer.from(csvString, 'utf8');
}

export async function generateDiscrepancyReportPdf(
  filter: DiscrepancyReportFilter,
): Promise<Buffer> {
  const { orgName, currency, disputes } = await queryReportDisputes(filter);
  const doc = await createPdfDocument({ margin: 44, size: 'A4', bufferPages: true });

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).fillColor('#0f172a').text('ProofChain Discrepancy Report');
    doc.moveDown(0.3);
    doc
      .fontSize(10)
      .fillColor('#475569')
      .text(
        `Organization: ${orgName}  |  Generated: ${new Date().toISOString()}  |  Total Disputes: ${disputes.length}`,
      );
    doc.moveDown(1);

    const totalExTax = disputes.reduce((sum, d) => sum + d.financialImpact, 0);
    const totalInclTax = disputes.reduce(
      (sum, d) =>
        sum +
        (d.financialImpactInclTax && d.financialImpactInclTax > 0
          ? d.financialImpactInclTax
          : d.financialImpact),
      0,
    );

    doc
      .fontSize(11)
      .fillColor('#1e293b')
      .text(`Aggregate Ex-Tax Claim: ${formatMinorUnitsEnIn(totalExTax, currency)}`)
      .text(`Aggregate Incl-Tax Claim: ${formatMinorUnitsEnIn(totalInclTax, currency)}`);
    doc.moveDown(1);

    for (const d of disputes) {
      const poObj = d.poId as { poNumber?: string } | null;
      const supObj = d.supplierId as { name?: string } | null;
      const inclTax =
        d.financialImpactInclTax && d.financialImpactInclTax > 0
          ? d.financialImpactInclTax
          : d.financialImpact;

      doc
        .fontSize(11)
        .fillColor('#0f172a')
        .text(
          `${poObj?.poNumber ?? d.poId.toString()}  —  ${d.status}  (${supObj?.name ?? 'Supplier'})`,
        );
      doc
        .fontSize(9.5)
        .fillColor('#334155')
        .text(
          `Impact: ${formatMinorUnitsEnIn(inclTax, currency)} (ex-tax: ${formatMinorUnitsEnIn(d.financialImpact, currency)})  |  SLA: ${d.slaDeadline.toISOString()}`,
        )
        .text(`Summary: ${d.reason}`);
      doc.moveDown(0.6);

      if (doc.y > 740) {
        doc.addPage();
      }
    }

    doc.end();
  });
}
