import type PDFDocumentType from 'pdfkit';

/**
 * Lazily loads `pdfkit` inside PDF generation handlers so non-PDF routes stay fast
 * and serverless cold boots do not trigger eager module loading.
 */
export async function createPdfDocument(
  options?: PDFKit.PDFDocumentOptions,
): Promise<PDFKit.PDFDocument> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const PDFDocument = require('pdfkit') as typeof PDFDocumentType;
  return new PDFDocument(options);
}
