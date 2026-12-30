import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { buildDecodableJpegNoExif } from './fixtures/jpegFixtures';

const REAL_JPEG_NO_EXIF = buildDecodableJpegNoExif();

test.describe('Production Preview Security, Headers & Core Flow E2E', () => {
  test('serves strict CSP, no-referrer, noindex, no-store, and frame-ancestors headers cleanly', async ({
    request,
  }) => {
    const mainRes = await request.get('/');
    expect(mainRes.status()).toBe(200);
    expect(mainRes.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(mainRes.headers()['x-frame-options']).toBe('DENY');

    const supRes = await request.get('/portal/dispute');
    expect(supRes.status()).toBe(200);
    expect(supRes.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(supRes.headers()['referrer-policy']).toBe('no-referrer');
    expect(supRes.headers()['x-robots-tag']).toContain('noindex');
    expect(supRes.headers()['cache-control']).toContain('no-store');
  });

  test('disables DEMO tamper UI and /api/v1/demo/tamper endpoint (404) in production mode', async ({
    page,
    request,
  }) => {
    const apiRes = await request.post('/api/v1/demo/tamper', {
      data: { poId: '000000000000000000000000' },
    });
    expect(apiRes.status()).toBe(404);

    await page.goto('/login');
    await page.getByLabel('Email').fill('admin@proofchain.demo');
    await page.getByLabel('Password').fill('DemoPass123!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Operations Overview' })).toBeVisible();

    await page.goto('/disputes');
    await page
      .getByRole('link', { name: /PO-2026-1007/i })
      .first()
      .click();
    await expect(page.getByText('Lifecycle & Discrepancies')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Simulate tampering' })).toHaveCount(0);
    await page.waitForTimeout(300);

    const axeResult = await new AxeBuilder({ page }).analyze();
    expect(
      axeResult.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'),
    ).toEqual([]);
  });

  test('Service Worker offline reload preserves cached non-secret identity & realistic IDB photo, then uploads on reconnect', async ({
    page,
    context,
  }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('warehouse@proofchain.demo');
    await page.getByLabel('Password').fill('DemoPass123!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Operations Overview' })).toBeVisible();

    await page.goto('/receive');
    await expect(page.getByRole('button', { name: /PO-2026-1001/i })).toBeVisible();

    await page.evaluate(async () => {
      await navigator.serviceWorker?.ready;
    });
    const swCachedUrls = await page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      for (const name of names) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        urls.push(...reqs.map((r) => new URL(r.url).pathname));
      }
      return urls;
    });
    expect(swCachedUrls).not.toContain('/');
    expect(
      swCachedUrls.some((u) => /three-vendor|HeroChain3D|ShipmentFillBox3D|LandingPage/i.test(u)),
    ).toBe(false);
    await page.reload();
    await expect(page.getByRole('button', { name: /PO-2026-1001/i })).toBeVisible();

    await page.getByRole('button', { name: /PO-2026-1001/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('spinbutton', { name: 'IND-VLV-500 received quantity' }).fill('25');
    await page.getByRole('spinbutton', { name: 'IND-GSK-200 received quantity' }).fill('0');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    await context.setOffline(true);
    await page.getByTestId('upload-photo-input').setInputFiles({
      name: 'offline-pallet.jpg',
      mimeType: 'image/jpeg',
      buffer: REAL_JPEG_NO_EXIF,
    });
    await expect(page.getByText(/1 file\(s\) queued offline in IndexedDB/i)).toBeVisible();

    const storedStrings = await page.evaluate(() => JSON.stringify(localStorage));
    expect(storedStrings).not.toMatch(/eyJ[a-zA-Z0-9_-]+\./);

    await page.reload();
    await expect(page.getByText(/Offline mode/i)).toBeVisible();
    await expect(page.getByText(/Resume your draft/i)).toBeVisible();
    await page.getByRole('button', { name: 'Continue Draft' }).click();
    await expect(page.getByText(/1 file\(s\) queued offline in IndexedDB/i)).toBeVisible();

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByText('offline-pallet.jpg')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/1 file\(s\) queued offline in IndexedDB/i)).toHaveCount(0);

    await page.getByRole('button', { name: /Step 1: Select/i }).click();
    await page.getByRole('button', { name: 'Reset' }).click();
  });
});
