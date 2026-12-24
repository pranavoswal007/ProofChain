/* global process, console */
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

const ROOT_DIR = path.resolve(process.cwd(), '..');
const SCREENSHOTS_ROOT = path.join(ROOT_DIR, 'docs/screenshots');
const OUTPUT_PDF = path.join(ROOT_DIR, 'docs/proofchain-screenshots.pdf');

function collectPngs(dir, sectionLabel) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort()
    .map((name) => {
      const fullPath = path.join(dir, name);
      const b64 = fs.readFileSync(fullPath).toString('base64');
      return {
        section: sectionLabel,
        name,
        relativePath: path.relative(ROOT_DIR, fullPath),
        dataUrl: `data:image/png;base64,${b64}`,
      };
    });
}

async function main() {
  const phase3 = collectPngs(
    path.join(SCREENSHOTS_ROOT, 'phase3'),
    'Phase 3 (Disputes, Timeline, Verify & Supplier Portal)',
  );
  const phase2 = collectPngs(
    path.join(SCREENSHOTS_ROOT, '390px'),
    'Phase 2 (390px Mobile Receive Shipment Wizard Role Matrix)',
  );

  const items = [...phase3, ...phase2];
  if (items.length === 0) {
    throw new Error('No screenshots found under docs/screenshots');
  }

  const tocRows = items
    .map(
      (item, idx) =>
        `<tr>
          <td style="padding:4px 8px;border-bottom:1px solid #e2e8f0;color:#64748b;font-variant-numeric:tabular-nums;">${idx + 1}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #e2e8f0;font-weight:500;color:#0f172a;">${item.name}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #e2e8f0;color:#475569;">${item.section}</td>
        </tr>`,
    )
    .join('');

  const slides = items
    .map(
      (item, idx) => `
      <section class="page">
        <header class="page-head">
          <div>
            <div class="section-tag">${item.section}</div>
            <h2>${idx + 1}. ${item.name}</h2>
          </div>
          <div class="meta">${item.relativePath}</div>
        </header>
        <div class="frame">
          <img src="${item.dataUrl}" alt="${item.name}" />
        </div>
      </section>`,
    )
    .join('\n');

  const html = `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <title>ProofChain Screenshots Export</title>
      <style>
        @page { size: A4; margin: 12mm; }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
          color: #0f172a;
          background: #ffffff;
        }
        .cover {
          min-height: 265mm;
          display: flex;
          flex-direction: column;
          justify-content: flex-start;
          page-break-after: always;
          padding: 4mm 0;
        }
        .brand {
          display: inline-block;
          background: #4f46e5;
          color: #ffffff;
          font-weight: 700;
          font-size: 11px;
          letter-spacing: 0.06em;
          text-transform: uppercase;
          padding: 4px 10px;
          border-radius: 6px;
        }
        h1 { margin: 12px 0 4px; font-size: 24px; font-weight: 700; }
        .subtitle { margin: 0 0 16px; color: #475569; font-size: 13px; }
        table { width: 100%; border-collapse: collapse; font-size: 10px; }
        th {
          text-align: left;
          padding: 6px 8px;
          background: #f8fafc;
          border-bottom: 2px solid #cbd5e1;
          color: #334155;
        }
        .page {
          height: 268mm;
          display: flex;
          flex-direction: column;
          page-break-after: always;
        }
        .page:last-child { page-break-after: auto; }
        .page-head {
          display: flex;
          justify-content: space-between;
          align-items: flex-end;
          border-bottom: 1px solid #e2e8f0;
          padding-bottom: 6px;
          margin-bottom: 10px;
        }
        .section-tag {
          font-size: 10px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: #4f46e5;
        }
        .page-head h2 {
          margin: 2px 0 0;
          font-size: 14px;
          font-weight: 600;
          color: #0f172a;
        }
        .meta {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 10px;
          color: #64748b;
        }
        .frame {
          flex: 1;
          min-height: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 10px;
          padding: 8px;
        }
        .frame img {
          max-width: 100%;
          max-height: 100%;
          width: auto;
          height: auto;
          object-fit: contain;
          border-radius: 6px;
          box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
        }
      </style>
    </head>
    <body>
      <section class="cover">
        <div><span class="brand">ProofChain</span></div>
        <h1>UI & Role-Matrix Screenshots Pack</h1>
        <p class="subtitle">
          Generated ${new Date().toISOString()} · ${items.length} total screenshots
          (${phase3.length} Phase 3 · ${phase2.length} Phase 2 Mobile Wizard)
        </p>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Screenshot</th>
              <th>Suite</th>
            </tr>
          </thead>
          <tbody>${tocRows}</tbody>
        </table>
      </section>
      ${slides}
    </body>
  </html>`;

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.pdf({
      path: OUTPUT_PDF,
      format: 'A4',
      printBackground: true,
      margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' },
    });
  } finally {
    await browser.close();
  }

  const stat = fs.statSync(OUTPUT_PDF);
  console.log(
    `[PDF] Exported ${items.length} screenshots to ${OUTPUT_PDF} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
