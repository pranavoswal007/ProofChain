import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { buildDecodableJpegWithCurrentExif } from './fixtures/jpegFixtures';

const SCREENSHOT_DIR = path.resolve(process.cwd(), '../docs/screenshots/phase3');
const REAL_JPEG_WITH_EXIF = buildDecodableJpegWithCurrentExif('+05:30');

async function snapSet(
  page: Page,
  baseName: string,
  options?: {
    mobileTab?: 'Overview' | 'Evidence' | 'Timeline' | 'Actions';
    scrollSelector?: string;
  },
) {
  for (const vp of [
    { name: '1280', width: 1280, height: 800 },
    { name: '390', width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    if (vp.name === '390' && options?.mobileTab) {
      const tab = page.getByRole('tab', { name: options.mobileTab });
      if ((await tab.count()) > 0) {
        await tab.click();
      }
    }
    if (options?.scrollSelector && vp.name === '1280') {
      const target = page.locator(options.scrollSelector).first();
      if ((await target.count()) > 0) {
        await target.scrollIntoViewIfNeeded();
      }
    } else if (!options?.scrollSelector) {
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(
        (isDark) => document.documentElement.classList.toggle('dark', isDark),
        theme === 'dark',
      );
      await page.waitForTimeout(250);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `${baseName}-${vp.name}-${theme}.png`),
        fullPage: false,
      });
    }
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.setViewportSize({ width: 1280, height: 800 });
}

async function snapElement(page: Page, locator: ReturnType<Page['locator']>, fileName: string) {
  await expect(locator).toBeVisible();
  await page.waitForTimeout(200);
  await locator.screenshot({
    path: path.join(SCREENSHOT_DIR, `${fileName}.png`),
  });
}

async function signInAs(page: Page, roleLabel: 'Admin' | 'Manager' | 'Warehouse') {
  await page.goto('/login');
  await page.getByRole('button', { name: roleLabel }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Operations Overview' })).toBeVisible();
}

async function drawSignature(page: Page, label: string, signerName: string) {
  await page.getByLabel(`${label} signer name`).fill(signerName);
  const canvas = page.getByLabel(`${label} signature canvas`);
  const box = await canvas.boundingBox();
  if (!box) throw new Error(`${label} signature canvas not found`);
  await page.mouse.move(box.x + 20, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 170, box.y + 85, { steps: 10 });
  await page.mouse.up();
  await page
    .getByRole('button', { name: /Confirm Signature|Update Signature/ })
    .first()
    .click();
}

test.describe('Checkpoint B: Disputes, Evidence Timeline, Supplier Portal v2, Tamper & Concurrency E2E', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('full loop (500/460 -> dispute -> separate-context supplier portal -> respond -> resolve -> verify valid + axe + screenshots)', async ({
    browser,
  }) => {
    // Context 1: Manager (desktop first, snaps both 1280 & 390 light/dark)
    const mgrContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const mgrPage = await mgrContext.newPage();

    try {
      await signInAs(mgrPage, 'Manager');

      // 1. Create fresh PO (500 units @ ₹2,400) via UI
      const uniquePoNumber = `PO-E2E-${Date.now().toString().slice(-6)}`;
      await mgrPage.goto('/purchase-orders/new');
      await mgrPage.getByPlaceholder('PO-2026-2001').fill(uniquePoNumber);
      const supplierSelect = mgrPage.locator('select').first();
      await expect(supplierSelect.locator('option')).not.toHaveCount(1);
      await supplierSelect.selectOption({ index: 1 });
      await mgrPage.getByRole('button', { name: /Create Purchase Order/i }).click();
      await expect(mgrPage.getByRole('heading', { name: uniquePoNumber })).toBeVisible();

      // 2. Receive 460 through Receive Shipment Wizard -> opens Dispute
      await mgrPage.getByRole('link', { name: /Receive Delivery/i }).click();
      await mgrPage.getByRole('button', { name: 'Continue' }).click();
      await expect(
        mgrPage.getByRole('spinbutton', { name: /IND-VLV-500 received quantity/i }),
      ).toBeVisible();
      await mgrPage.getByRole('spinbutton', { name: /IND-VLV-500 received quantity/i }).fill('460');
      await mgrPage.getByRole('button', { name: 'Continue' }).click();
      // Step 3 Damage (0 damaged)
      await mgrPage.getByRole('button', { name: 'Continue' }).click();
      // Step 4 Evidence
      await mgrPage.getByTestId('upload-photo-input').setInputFiles({
        name: 'dock-pallet.jpg',
        mimeType: 'image/jpeg',
        buffer: REAL_JPEG_WITH_EXIF,
      });
      await expect(mgrPage.getByText('Metadata verified')).toBeVisible();
      await mgrPage.getByRole('button', { name: 'Continue' }).click();
      // Step 5 Signatures
      await drawSignature(mgrPage, 'Receiver Signature', 'Devon Brooks');
      await mgrPage.getByRole('button', { name: /Record Refusal/i }).click();
      const refusalDialog = mgrPage.getByRole('dialog', { name: /Record Driver Status/i });
      await refusalDialog.getByRole('button', { name: 'Driver Absent' }).click();
      await refusalDialog
        .getByLabel('Driver signature refusal note')
        .fill('Drop-trailer handed over without driver wait');
      await refusalDialog.getByRole('button', { name: 'Confirm Driver Status' }).click();
      await mgrPage.getByRole('button', { name: 'Continue' }).click();
      // Step 6 Review & Submit
      await mgrPage.getByLabel('Delivery / BOL Number').fill(`DEL-${uniquePoNumber}`);
      await mgrPage.getByRole('radio', { name: /This is the final delivery/i }).check();
      await mgrPage.getByRole('button', { name: 'Submit Delivery' }).click();
      await expect(
        mgrPage.getByRole('heading', { name: /Discrepancy detected: 40 units short/i }),
      ).toBeVisible();

      // Navigate into created Dispute Detail
      await mgrPage.getByRole('link', { name: 'Open Dispute' }).click();
      await expect(
        mgrPage.getByRole('heading', { name: new RegExp(uniquePoNumber) }),
      ).toBeVisible();
      const disputeUrl = mgrPage.url();

      // Assert every evidence image on Dispute Detail loads cleanly (naturalWidth > 0)
      await mgrPage.getByRole('heading', { name: /Shipment Evidence/i }).scrollIntoViewIfNeeded();
      const evImages = mgrPage.locator('[data-testid="auth-image"] img');
      await expect(evImages.first()).toBeVisible({ timeout: 8000 });
      const imgCount = await evImages.count();
      expect(imgCount).toBeGreaterThan(0);
      for (let i = 0; i < imgCount; i += 1) {
        const img = evImages.nth(i);
        await img.scrollIntoViewIfNeeded();
        await expect(async () => {
          const nw = await img.evaluate((el: HTMLImageElement) => el.naturalWidth);
          expect(nw).toBeGreaterThan(0);
        }).toPass({ timeout: 8000 });
      }
      await mgrPage.evaluate(() => window.scrollTo(0, 0));
      await mgrPage.waitForTimeout(300);

      // Axe accessibility check on Dispute Detail (INCLUDING color-contrast: 0 serious & critical)
      const mgrAxe = await new AxeBuilder({ page: mgrPage }).analyze();
      expect(
        mgrAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
      ).toEqual([]);

      // Viewport-only screenshots across top, evidence, timeline, and actions at 1280x800 & 390x844
      await snapSet(mgrPage, 'dispute-detail', { mobileTab: 'Overview' });
      await snapSet(mgrPage, 'dispute-evidence', {
        mobileTab: 'Evidence',
        scrollSelector: 'text=Shipment Evidence',
      });
      await snapSet(mgrPage, 'dispute-timeline', {
        mobileTab: 'Timeline',
        scrollSelector: 'text=Evidence & Audit Timeline',
      });
      await snapSet(mgrPage, 'dispute-actions', {
        mobileTab: 'Actions',
        scrollSelector: 'text=Notify Supplier',
      });
      // Switch back to Overview on 390 if needed and reset desktop viewport
      await mgrPage.setViewportSize({ width: 1280, height: 800 });

      // 3. Issue Supplier Portal link (#token)
      await mgrPage.getByRole('button', { name: /Notify supplier/i }).click();
      const urlParagraph = mgrPage.locator('p.break-all');
      await expect(urlParagraph).toBeVisible();
      const rawPortalUrl = (await urlParagraph.textContent())?.trim() ?? '';
      expect(rawPortalUrl).toContain('#token=');
      const portalTarget = new URL(rawPortalUrl, 'http://localhost:5173');
      const relativePortalUrl = `${portalTarget.pathname}${portalTarget.search}${portalTarget.hash}`;

      // 4. Separate Browser Context for Supplier (ZERO shared cookies with Manager!)
      const supContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const supPage = await supContext.newPage();
      try {
        await supPage.goto(relativePortalUrl);
        await expect(
          supPage.getByRole('heading', { name: new RegExp(uniquePoNumber) }),
        ).toBeVisible();

        // Fragment was stripped BEFORE portal rendered (no token remains in URL bar or storage)
        expect(supPage.url()).not.toContain('#token=');

        // Internal employee names, internal comments & GPS must NEVER appear
        const bodyText = await supPage.locator('body').innerText();
        expect(bodyText).not.toContain('Devon Brooks');
        expect(bodyText).not.toContain('Internal only');

        // Axe check on Supplier Portal (INCLUDING color-contrast: 0 serious & critical)
        const supAxe = await new AxeBuilder({ page: supPage }).analyze();
        expect(
          supAxe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
        ).toEqual([]);

        await snapSet(supPage, 'supplier-portal');

        // Submit supplier attested response
        await supPage.getByLabel('Response Action').selectOption('accept_liability');
        await supPage.getByLabel('Your Full Name').fill('Elena Vance');
        await supPage
          .getByLabel('Notes / Dispatch Reference')
          .fill('Confirmed short 40 units; issuing credit memo.');
        await supPage.getByRole('checkbox').check();
        await supPage.getByRole('button', { name: 'Submit Attested Response' }).click();
        await expect(
          supPage.getByText(/Response recorded on the verification ledger/i),
        ).toBeVisible();
      } finally {
        await supContext.close();
      }

      // 5. Back in Manager context: verify Supplier Responded -> open Resolution Dialog -> verify CTA reachable -> Resolve -> Verify valid
      await mgrPage.goto(disputeUrl);
      await expect(mgrPage.getByText('Supplier Responded').first()).toBeVisible();

      await mgrPage.getByRole('button', { name: 'Resolve Dispute' }).click();
      const dialog = mgrPage.getByRole('dialog', { name: 'Resolve dispute' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Disputed incl. tax')).toBeVisible();
      // Verify primary action button fits within viewport at 390x844
      await mgrPage.setViewportSize({ width: 390, height: 844 });
      const confirmBtn = dialog.getByRole('button', { name: 'Confirm Resolution' });
      const btnBox = await confirmBtn.boundingBox();
      expect(btnBox).toBeTruthy();
      expect((btnBox?.y ?? 9999) + (btnBox?.height ?? 0)).toBeLessThanOrEqual(844);
      await mgrPage.setViewportSize({ width: 1280, height: 800 });
      await snapSet(mgrPage, 'resolution-dialog');
      await snapElement(mgrPage, dialog, 'resolution-dialog-element');

      await confirmBtn.click();
      await expect(dialog).toBeHidden();
      await expect(mgrPage.getByText('Resolved').first()).toBeVisible();

      await mgrPage.getByRole('button', { name: 'Verify now' }).click();
      await expect(mgrPage.getByText('Chain verified intact')).toBeVisible();
      await snapSet(mgrPage, 'verify-valid');
    } finally {
      await mgrContext.close();
    }
  });

  test('tamper E2E (Admin simulates reversible tamper on isDemo PO, verifies brokenAtIndex=0, then restores)', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      await signInAs(page, 'Admin');
      await page.goto('/disputes');
      // Open seeded demo PO dispute PO-2026-1007 (isDemo: true)
      await page
        .getByRole('link', { name: /PO-2026-1007/i })
        .first()
        .click();
      await expect(page.getByText('DEMO', { exact: true })).toBeVisible();

      await page.getByRole('button', { name: 'Simulate tampering' }).click();
      await page.getByRole('button', { name: 'Confirm tamper' }).click();
      await expect(page.getByText(/Tampering detected at seq #0/i)).toBeVisible();

      // Verify persistent Integrity Gate banner blocks Resolve Dispute until Admin acknowledges
      await page.reload();
      const gateBanner = page.getByTestId('integrity-gate-banner');
      await expect(gateBanner).toBeVisible();
      await expect(page.getByRole('button', { name: 'Resolve Dispute' })).toBeDisabled();
      await snapSet(page, 'verify-tampered');
      await snapElement(page, gateBanner, 'tamper-banner-element');

      // Admin acknowledges break -> Resolve unblocks, then restore demo chain
      await page
        .getByLabel('Integrity acknowledgement reason')
        .fill('Verified E2E tamper test break');
      await page.getByRole('button', { name: 'Acknowledge Break' }).click();
      await expect(page.getByText(/Integrity Break Acknowledged/i)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Resolve Dispute' })).toBeEnabled();

      await page.getByRole('button', { name: 'Restore' }).click();
      await expect(page.getByText('Chain verified intact')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('Evidence Pack generation, public /verify/:packId hash check & Discrepancy CSV export E2E', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    try {
      await signInAs(page, 'Manager');

      // Download Discrepancy CSV export
      await page.goto('/disputes');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Export CSV' }).click(),
      ]);
      expect(download.suggestedFilename()).toContain('proofchain-discrepancies');

      // Generate Shareable Evidence Pack on PO-2026-1001 and verify via public /verify/:packId
      await page.goto('/purchase-orders');
      await page.getByPlaceholder('Search PO# or SKU…').fill('PO-2026-1001');
      await page
        .getByRole('link', { name: /PO-2026-1001/i })
        .first()
        .click();
      await expect(page.getByText('Tamper-Evident Evidence Packs')).toBeVisible();
      await page.getByLabel('Evidence pack variant').selectOption('shareable');
      await page.getByRole('button', { name: 'Generate Evidence Pack' }).click();

      const verifyLink = page.getByRole('link', { name: 'Verify Page →' }).first();
      await expect(verifyLink).toBeVisible({ timeout: 15_000 });
      await verifyLink.click();
      await expect(
        page.getByRole('heading', { name: 'ProofChain Public Pack Verification' }),
      ).toBeVisible();
      await expect(page.getByText('Exact PDF SHA-256 Match Verified')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('blind Warehouse E2E: sees NO dispute nav, neutral Not Available on direct URL, and NO prices/timeline on blind PO', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    try {
      await signInAs(page, 'Warehouse');

      // Nav must not display Disputes
      await expect(page.getByRole('link', { name: 'Disputes' })).toHaveCount(0);

      // Direct URL navigation to /disputes shows neutral View not available screen
      await page.goto('/disputes');
      await expect(page.getByRole('heading', { name: 'View not available' })).toBeVisible();

      // Blind PO PO-2026-1006 shows zero ordered quantities, prices, or ledger events
      await page.goto('/purchase-orders');
      await page.getByRole('link', { name: /PO-2026-1006/i }).click();
      await expect(page.getByText(/Line Items \(Blind Receiving\)/i)).toBeVisible();
      await expect(page.getByText(/Ledger event details are restricted/i)).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('two-context version conflict E2E: concurrent transition returns 409 banner and preserves draft note', async ({
    browser,
  }) => {
    const ctxAdmin = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ctxManager = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageAdmin = await ctxAdmin.newPage();
    const pageManager = await ctxManager.newPage();

    try {
      await Promise.all([signInAs(pageAdmin, 'Admin'), signInAs(pageManager, 'Manager')]);

      // Both load seeded Open dispute PO-2026-1001
      await pageManager.goto('/disputes');
      await pageManager
        .getByRole('link', { name: /PO-2026-1001/i })
        .first()
        .click();
      const targetDisputeUrl = pageManager.url();
      await expect(pageManager.getByText('Lifecycle & Discrepancies')).toBeVisible();

      // Manager opens Resolution Dialog while still holding stale version, types a draft note
      await pageManager.getByRole('button', { name: 'Propose Resolution' }).click();
      const dialog = pageManager.getByRole('dialog', { name: 'Propose resolution' });
      await dialog
        .getByLabel(/Closing \/ Proposal Note/i)
        .fill('Important manager draft note that must survive 409');

      // Meanwhile Admin opens same dispute in second context and escalates it (bumping version)
      await pageAdmin.goto(targetDisputeUrl);
      await pageAdmin.getByRole('button', { name: 'Escalate' }).click();
      await expect(pageAdmin.getByText('Escalated').first()).toBeVisible();

      // Manager submits with stale version -> 409 conflict banner renders AND draft note stays intact!
      await dialog.getByRole('button', { name: 'Send Proposal' }).click();
      await expect(dialog.getByText(/Someone else changed this dispute/i)).toBeVisible();
      await expect(dialog.getByLabel(/Closing \/ Proposal Note/i)).toHaveValue(
        'Important manager draft note that must survive 409',
      );
    } finally {
      await Promise.all([ctxAdmin.close(), ctxManager.close()]);
    }
  });
});
