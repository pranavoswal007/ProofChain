import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { buildDecodableJpegWithCurrentExif } from './fixtures/jpegFixtures';

const REAL_JPEG_WITH_EXIF = buildDecodableJpegWithCurrentExif('+05:30');

function assertNoSeriousOrCritical(
  results: Awaited<ReturnType<AxeBuilder['analyze']>>,
  routeLabel: string,
) {
  const seriousOrCritical = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    seriousOrCritical,
    `Axe serious/critical violations on ${routeLabel}: ${JSON.stringify(seriousOrCritical, null, 2)}`,
  ).toEqual([]);
}

async function signInAsManager(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Manager' }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Operations Overview' })).toBeVisible();
}

test.describe('Checkpoint 0 (0.7): Extended Axe Accessibility Audits (serious & critical fail)', () => {
  test('0.7: login page passes axe serious and critical checks', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    assertNoSeriousOrCritical(results, '/login');
  });

  test('0.7: disputes list page passes axe serious and critical checks', async ({ page }) => {
    await signInAsManager(page);
    await page.goto('/disputes');
    await expect(page.getByRole('heading', { name: 'Disputes', exact: true })).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    assertNoSeriousOrCritical(results, '/disputes');
  });

  test('0.7: public verify page passes axe serious and critical checks', async ({ page }) => {
    await page.goto('/verify/00000000000000000000000000000000');
    await expect(
      page.getByRole('heading', { name: 'ProofChain Public Pack Verification' }),
    ).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    assertNoSeriousOrCritical(results, '/verify/:packId');
  });

  test('0.7: receive shipment wizard steps 1-6 pass axe serious and critical checks', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsManager(page);
    await page.goto('/receive');

    // Step 1
    const poBtn = page.getByRole('button', { name: /PO-2026-1004/i });
    await expect(poBtn).toBeVisible();
    await page.waitForTimeout(350);
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Wizard Step 1');
    await poBtn.click();
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 2
    const qtyInput = page.locator('input[inputmode="numeric"]').first();
    await expect(qtyInput).toBeVisible();
    await page.waitForTimeout(300);
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Wizard Step 2');
    const count = await page.locator('input[inputmode="numeric"]').count();
    for (let i = 0; i < count; i += 1) {
      await page.locator('input[inputmode="numeric"]').nth(i).fill('10');
    }
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 3 (Damage)
    await expect(page.getByRole('heading', { name: /Damaged Units/i })).toBeVisible();
    await page.waitForTimeout(300);
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Wizard Step 3');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 4 (Evidence)
    await expect(page.getByRole('heading', { name: /Invoice & Delivery Photos/i })).toBeVisible();
    await page.getByTestId('upload-photo-input').setInputFiles({
      name: 'a11y-dock.jpg',
      mimeType: 'image/jpeg',
      buffer: REAL_JPEG_WITH_EXIF,
    });
    await expect(page.getByText('Metadata verified')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(300);
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Wizard Step 4');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 5 (Signatures)
    await expect(page.getByLabel('Receiver Signature signer name')).toBeVisible();
    await page.waitForTimeout(300);
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Wizard Step 5');

    await page.getByLabel('Receiver Signature signer name').fill('A11y Receiver');
    const canvas = page.getByLabel('Receiver Signature signature canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Receiver signature canvas not found');
    await page.mouse.move(box.x + 20, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 170, box.y + 85, { steps: 10 });
    await page.mouse.up();
    await page
      .getByRole('button', { name: /Confirm Signature|Update Signature/ })
      .first()
      .click();
    await expect(page.getByText('Signed', { exact: true }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Record Refusal' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Driver Absent' }).click();
    await dialog
      .getByLabel('Driver refusal or absence reason category')
      .selectOption('Driver unavailable / unattended dock drop');
    await dialog.getByLabel('Driver signature refusal note').fill('Driver departed before signoff');
    await dialog.getByRole('button', { name: 'Confirm Driver Status' }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 6 (Review)
    await expect(page.getByLabel('Delivery / BOL Number')).toBeVisible();
    await page.waitForTimeout(300);
    assertNoSeriousOrCritical(await new AxeBuilder({ page }).analyze(), 'Wizard Step 6');
  });
});
