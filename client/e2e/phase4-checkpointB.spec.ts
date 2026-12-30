import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';

const ARTIFACT_DIR =
  '/Users/pranavoswal/.gemini/antigravity/brain/d434b384-11f8-4b4c-8b29-3c246436fdea/screenshots/phase4';

function ensureScreenshotDir() {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
}

function assertNoSeriousOrCritical(
  results: Awaited<ReturnType<AxeBuilder['analyze']>>,
  label: string,
) {
  const failing = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    failing,
    `Axe serious/critical violations on ${label}: ${JSON.stringify(failing, null, 2)}`,
  ).toEqual([]);
}

async function setTheme(page: Page, mode: 'light' | 'dark') {
  await page.evaluate((m) => {
    localStorage.setItem('proofchain-theme', m);
    document.documentElement.classList.toggle('dark', m === 'dark');
  }, mode);
  await page.waitForTimeout(150);
}

async function signInAs(page: Page, roleLabel: 'Admin' | 'Manager' | 'Warehouse') {
  await page.goto('/login');
  await page.getByRole('button', { name: roleLabel }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Operations Overview' })).toBeVisible();
}

test.describe('Phase 4 Checkpoint B: Landing, 3D Gates, Analytics, Scorecard, Anchoring & Screenshots', () => {
  test.beforeAll(() => {
    ensureScreenshotDir();
  });

  test('B4/B5: landing page renders cleanly at / and honors reduced-motion, Save-Data, and no-WebGL fallbacks', async ({
    browser,
  }) => {
    // 1. Standard desktop + mobile light & dark captures + axe
    const ctxNormal = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctxNormal.newPage();
    await page.goto('/');
    await expect(
      page.getByRole('heading', { name: /Know exactly what arrived at the dock/i }),
    ).toBeVisible();
    await expect(page.getByText(/What ProofChain proves/i)).toBeVisible();
    await expect(
      page.locator('[data-testid="hero-3d-canvas"], [data-testid="hero-3d-fallback"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'landing-1280-light.png') });
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Landing 1280 light');

    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'landing-1280-dark.png') });
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Landing 1280 dark');

    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'landing-390-light.png') });
    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'landing-390-dark.png') });
    await ctxNormal.close();

    // 2. prefers-reduced-motion forces static fallback
    const ctxReduced = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      reducedMotion: 'reduce',
    });
    const pageReduced = await ctxReduced.newPage();
    await pageReduced.goto('/');
    await expect(pageReduced.getByTestId('hero-3d-fallback')).toBeVisible({ timeout: 10_000 });
    await expect(pageReduced.getByTestId('hero-3d-canvas')).toHaveCount(0);
    await ctxReduced.close();

    // 3. Save-Data header / navigator.connection.saveData forces static fallback
    const ctxSaveData = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctxSaveData.addInitScript(() => {
      Object.defineProperty(navigator, 'connection', {
        configurable: true,
        value: { saveData: true },
      });
    });
    const pageSave = await ctxSaveData.newPage();
    await pageSave.goto('/');
    await expect(pageSave.getByTestId('hero-3d-fallback')).toBeVisible({ timeout: 10_000 });
    await expect(pageSave.getByTestId('hero-3d-canvas')).toHaveCount(0);
    await ctxSaveData.close();

    // 4. Missing WebGL context falls back cleanly
    const ctxNoGl = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await ctxNoGl.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
          return null;
        }
        return origGetContext.apply(this, [type, ...(args as [])]);
      };
    });
    const pageNoGl = await ctxNoGl.newPage();
    await pageNoGl.goto('/');
    await expect(pageNoGl.getByTestId('hero-3d-fallback')).toBeVisible({ timeout: 10_000 });
    await ctxNoGl.close();
  });

  test('Amendment 14: authenticated user visiting / redirects to /dashboard and /supplier, /verify/:packId & deep links still work', async ({
    page,
  }) => {
    await signInAs(page, 'Manager');
    await page.goto('/');
    await expect(page).toHaveURL(/\/dashboard/);

    // Old deep links remain intact
    await page.goto('/purchase-orders');
    await expect(page.getByRole('heading', { name: 'Purchase Orders' })).toBeVisible();
    await page.goto('/receive');
    await expect(page.getByRole('button', { name: /PO-2026-1001/i })).toBeVisible();

    // Public verify & isolated supplier portal still work
    await page.goto('/verify/00000000000000000000000000000000');
    await expect(
      page.getByRole('heading', { name: 'ProofChain Public Pack Verification' }),
    ).toBeVisible();
    await page.goto('/supplier');
    await expect(page.getByRole('heading', { name: /Enter Portal Access Code/i })).toBeVisible();
  });

  test('B1/B2/B9: Analytics dashboard, filters, chart table toggle, supplier scorecard, axe checks, and screenshots', async ({
    page,
  }) => {
    await signInAs(page, 'Admin');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/analytics');

    await expect(
      page.getByRole('heading', { name: 'Analytics & Vendor Performance' }),
    ).toBeVisible();
    await expect(page.getByText('Open Disputes')).toBeVisible();
    await expect(page.getByText('Money at Risk (Payment Holds)')).toBeVisible();
    await expect(page.getByText('Fulfilment Accuracy (Closed POs)')).toBeVisible();

    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'analytics-1280-light.png') });
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Analytics 1280 light');

    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'analytics-1280-dark.png') });
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Analytics 1280 dark');

    // Accessible chart -> Data table toggle
    await page.getByRole('button', { name: 'Data table' }).click();
    await expect(page.getByText(/Disputes over time data table/i)).toBeAttached();

    // Navigate to first Supplier Scorecard
    await setTheme(page, 'light');
    await page
      .getByRole('link', { name: /View scorecard/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/analytics\/suppliers\//);
    await expect(page.getByText('How This Score Is Calculated')).toBeVisible();
    await expect(page.getByText('Component Breakdown')).toBeVisible();

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'scorecard-1280-light.png') });
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Scorecard 1280 light');
    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'scorecard-1280-dark.png') });
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Scorecard 1280 dark');

    // 390px mobile screenshots for Analytics & Scorecard
    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'scorecard-390-light.png') });
    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'scorecard-390-dark.png') });

    await page.goto('/analytics');
    await expect(page.getByText('Open Disputes')).toBeVisible();
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'analytics-390-light.png') });
    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'analytics-390-dark.png') });
  });

  test('B3/B6: Admin triggers Anchor now, inspects Anchoring card + Shipment 3D box with text equivalent & screenshots', async ({
    page,
  }) => {
    await signInAs(page, 'Admin');
    await page.goto('/purchase-orders');
    await page.getByRole('link', { name: /PO-2026-1007/i }).click();

    await expect(page.getByText('External Merkle & Timestamp Anchor')).toBeVisible();
    await page.getByRole('button', { name: 'Anchor now' }).click();
    await expect(page.getByText(/Sealed epoch|All PO heads already anchored/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(/Anchored through event #/i)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/verification failed/i)).toHaveCount(0);

    await expect(page.getByText('Fulfilment Volume Visual')).toBeVisible();
    await expect(page.getByText(/good units received/i)).toBeVisible();
    await expect(
      page
        .locator('[data-testid="shipment-3d-canvas"], [data-testid="shipment-3d-fallback"]')
        .first(),
    ).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 800 });
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'po-anchoring-3d-1280-light.png') });
    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'po-anchoring-3d-1280-dark.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'po-anchoring-3d-390-light.png') });
    await setTheme(page, 'dark');
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'po-anchoring-3d-390-dark.png') });
  });

  test('Amendment 13: Warehouse (prices-hidden & blind PO) never receives fillRatio, never requests 3D chunk, and cannot access /analytics', async ({
    page,
  }) => {
    await signInAs(page, 'Warehouse');

    const requestedScripts: string[] = [];
    const leakedRatioResponses: string[] = [];

    page.on('request', (req) => {
      if (req.url().includes('/assets/') || req.url().includes('/src/components/three')) {
        requestedScripts.push(req.url());
      }
    });
    page.on('response', async (res) => {
      const url = res.url();
      if (url.includes('/api/v1/') && res.headers()['content-type']?.includes('application/json')) {
        const txt = await res.text().catch(() => '');
        if (txt.includes('fillRatio') || txt.includes('fulfillmentSummary')) {
          leakedRatioResponses.push(`${url}: ${txt.slice(0, 120)}`);
        }
      }
    });

    // Direct URL attempt to /analytics -> blocked visually
    await page.goto('/analytics');
    await expect(page.getByText(/Analytics & Vendor Performance/i)).toHaveCount(0);

    // Open both blind PO (PO-2026-1006) and normal prices-hidden PO (PO-2026-1001)
    await page.goto('/purchase-orders');
    await page.getByRole('link', { name: /PO-2026-1006/i }).click();
    await expect(page.getByText(/Line Items \(Blind Receiving\)/i)).toBeVisible();
    await expect(page.getByText('Fulfilment Volume Visual')).toHaveCount(0);
    await expect(page.getByTestId('shipment-3d-canvas')).toHaveCount(0);
    await expect(page.getByTestId('shipment-3d-fallback')).toHaveCount(0);

    await page.goto('/purchase-orders');
    await page.getByPlaceholder('Search PO# or SKU…').fill('PO-2026-1001');
    await page.getByRole('link', { name: /PO-2026-1001/i }).click();
    await expect(page.getByText(/Ordered vs\. Cumulative Received/i)).toBeVisible();
    await expect(page.getByText('Fulfilment Volume Visual')).toHaveCount(0);
    await expect(page.getByTestId('shipment-3d-canvas')).toHaveCount(0);
    await expect(page.getByTestId('shipment-3d-fallback')).toHaveCount(0);

    expect(leakedRatioResponses).toEqual([]);
    const threeRequests = requestedScripts.filter(
      (u) => u.includes('ShipmentFillBox3D') || u.includes('three-vendor'),
    );
    expect(threeRequests).toEqual([]);
  });
});
