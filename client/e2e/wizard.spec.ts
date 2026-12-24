import { expect, test, type Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import {
  buildDecodableJpegNoExif,
  buildDecodableJpegWithCurrentExif,
} from './fixtures/jpegFixtures';

const SCREENSHOT_DIR = path.resolve(process.cwd(), '../docs/screenshots/390px');
const REAL_JPEG_NO_EXIF = buildDecodableJpegNoExif();
const REAL_JPEG_WITH_EXIF = buildDecodableJpegWithCurrentExif('+05:30');

async function snap(page: Page, filename: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(350);
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, filename),
    fullPage: false,
  });
}

async function signInAs(page: Page, roleLabel: 'Manager' | 'Warehouse') {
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
  await page.mouse.move(box.x + 170, box.y + 85, { steps: 12 });
  await page.mouse.up();
  await page
    .getByRole('button', { name: /Confirm Signature|Update Signature/ })
    .first()
    .click();
  await expect(page.getByText('Signed', { exact: true }).first()).toBeVisible();
}

async function recordDriverStatusViaSheet(
  page: Page,
  mode: 'Refused to Sign' | 'Driver Absent',
  category: string,
  note: string,
) {
  await page.getByRole('button', { name: /Record Refusal|Update Driver Refusal/i }).click();
  const dialog = page.getByRole('dialog', { name: /Record Driver Status/i });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: mode }).click();
  await dialog.getByLabel('Driver refusal or absence reason category').selectOption(category);
  await dialog.getByLabel('Driver signature refusal note').fill(note);
  await dialog.getByRole('button', { name: 'Confirm Driver Status' }).click();
  await expect(dialog).toBeHidden();
}

test.describe('ProofChain Receive Shipment Wizard E2E (390x844 Mobile Role Matrix)', () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test('Manager: 500 ordered / 460 received with realistic photos, details expanders, refusal sheet, review layout, and dispute result', async ({
    page,
  }) => {
    await signInAs(page, 'Manager');
    await page.goto('/receive');

    // Step 1: Non-truncated stepper labels & prices visible for Manager
    for (const shortLabel of ['Select', 'Count', 'Damage', 'Evidence', 'Sign', 'Review']) {
      await expect(
        page.getByLabel('Receiving steps').getByText(shortLabel, { exact: true }),
      ).toBeVisible();
    }
    const poButton = page.getByRole('button', { name: /PO-2026-1004/i });
    await expect(poButton).toBeVisible();
    await expect(poButton).toContainText('₹');
    await poButton.click();
    await snap(page, 'manager-step1-select-po.png');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 2: Received qty starts empty, light & dark capture
    const qtyInput = page.getByRole('spinbutton', { name: 'IND-PMP-500 received quantity' });
    await expect(qtyInput).toBeVisible();
    await expect(qtyInput).toHaveValue('');
    await expect(qtyInput).toHaveAttribute('type', 'text');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();

    await qtyInput.fill('460');
    await expect(page.getByText(/Live preview: 40 short/i)).toBeVisible();
    await snap(page, 'manager-step2-count-light.png');

    await page.getByRole('button', { name: /Switch to dark mode/i }).click();
    await snap(page, 'manager-step2-count-dark.png');
    await page.getByRole('button', { name: /Switch to light mode/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 3: Damaged items
    await expect(page.getByRole('heading', { name: /Damaged Units/i })).toBeVisible();
    await snap(page, 'manager-step3-damaged.png');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 4: Upload BOTH realistic dock JPEG fixtures (with EXIF vs stripped) in light & dark mode
    await expect(page.getByRole('heading', { name: /Invoice & Delivery Photos/i })).toBeVisible();

    await page.getByTestId('upload-photo-input').setInputFiles({
      name: 'dock-pallet-exif.jpg',
      mimeType: 'image/jpeg',
      buffer: REAL_JPEG_WITH_EXIF,
    });
    await expect(page.getByText('dock-pallet-exif.jpg')).toBeVisible();

    await page.getByTestId('upload-photo-input').setInputFiles({
      name: 'dock-pallet-stripped.jpg',
      mimeType: 'image/jpeg',
      buffer: REAL_JPEG_NO_EXIF,
    });
    await expect(page.getByText('dock-pallet-stripped.jpg')).toBeVisible();

    await expect(page.getByText('Metadata verified')).toHaveCount(1);
    await expect(page.getByText('No camera metadata')).toHaveCount(1);
    await expect(page.getByText('TAKEN_BEFORE_PO')).toHaveCount(0);

    const imgs = page.locator('img');
    await expect(imgs).toHaveCount(2);
    for (const idx of [0, 1]) {
      await expect
        .poll(async () => imgs.nth(idx).evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBeGreaterThan(0);
    }

    await snap(page, 'manager-step4-evidence-light.png');
    await page.getByRole('button', { name: /Switch to dark mode/i }).click();
    await snap(page, 'manager-step4-evidence-dark.png');
    await page.getByRole('button', { name: /Switch to light mode/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 5: Receiver signature ("Signed", Details expander) + full-width Record Refusal sheet
    await expect(page.getByText(/Attesting count: 460 received, 0 damaged/i).first()).toBeVisible();
    await drawSignature(page, 'Receiver Signature', 'Devon Brooks');
    await expect(page.getByText(/Signed & hashed/i)).toHaveCount(0);
    await recordDriverStatusViaSheet(
      page,
      'Refused to Sign',
      'Driver declined to sign',
      'Carrier driver left dock prior to shortage sign-off',
    );
    await expect(page.getByText('Refusal Recorded')).toBeVisible();
    await snap(page, 'manager-step5-signatures.png');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 6: Review step ("2 photos/documents + 1 signature", plain-language blockers until filled)
    await expect(page.getByText(/2 photos\/documents \+ 1 signature/i)).toBeVisible();
    const deliveryNoInput = page.getByLabel('Delivery / BOL Number');
    await expect(deliveryNoInput).toHaveValue('');
    const submitBtn = page.getByRole('button', { name: 'Submit Delivery' });
    await expect(submitBtn).toBeDisabled();
    await expect(page.getByText('Complete before submitting:')).toBeVisible();

    await deliveryNoInput.fill('BOL-2026-3909');
    await page.getByRole('radio', { name: /This is the final delivery/i }).check();
    await expect(submitBtn).toBeEnabled();
    await expect(page.getByText('Complete before submitting:')).toHaveCount(0);

    await snap(page, 'manager-step6-review-light.png');
    await page.getByRole('button', { name: /Switch to dark mode/i }).click();
    await snap(page, 'manager-step6-review-dark.png');
    await page.getByRole('button', { name: /Switch to light mode/i }).click();

    await submitBtn.click();

    // Step 7: Discrepancy result, receipt reference, INR impact & Dispute link
    await expect(
      page.getByRole('heading', {
        name: /Discrepancy detected: 40 units short\. Dispute created/i,
      }),
    ).toBeVisible();
    await expect(page.getByText(/HMAC/i)).toHaveCount(0);
    await expect(page.getByText('Ledger Receipt Reference')).toBeVisible();
    await expect(page.getByText('₹80,000.00')).toBeVisible();
    await snap(page, 'manager-step7-result.png');

    await page.getByRole('link', { name: 'Open Dispute' }).click();
    await expect(page.getByRole('heading', { name: 'Dispute Summary' })).toBeVisible();
  });

  test('Warehouse (prices hidden): 300 then 200 partial deliveries with zero prices and driver absent status', async ({
    page,
  }) => {
    await signInAs(page, 'Warehouse');
    await page.goto('/receive');

    // Step 1: PO-2026-1005 visible with ordered unit count but ZERO ₹ currency price
    const poBtn = page.getByRole('button', { name: /PO-2026-1005/i });
    await expect(poBtn).toBeVisible();
    await expect(poBtn).not.toContainText('₹');
    await poBtn.click();
    await snap(page, 'warehouse-prices-hidden-step1.png');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 2: 300 of 500 partial
    await page.getByRole('spinbutton', { name: 'FST-NUT-500 received quantity' }).fill('300');
    await expect(page.getByText(/Live preview: 200 short/i)).toBeVisible();
    await snap(page, 'warehouse-prices-hidden-step2.png');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click(); // Step 3
    await page.getByRole('button', { name: 'Continue' }).click(); // Step 4

    // Step 5: Receiver signs + Driver Absent recorded via sheet
    await drawSignature(page, 'Receiver Signature', 'Carlos Rivera');
    await recordDriverStatusViaSheet(
      page,
      'Driver Absent',
      'Driver unavailable / unattended dock drop',
      'Night carrier drop at Bay 3',
    );
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 6: Review (prices never shown, driver absent badge shown)
    await expect(page.getByText('₹')).toHaveCount(0);
    await page.getByLabel('Delivery / BOL Number').fill('BOL-1005-A');
    await page
      .getByLabel(/Reason for fewer than/i)
      .fill('Night carrier bay drop verified by dock lead');
    await page.getByRole('radio', { name: /More deliveries expected/i }).check();
    await snap(page, 'warehouse-prices-hidden-step6.png');
    await page.getByRole('button', { name: 'Submit Delivery' }).click();

    await expect(page.getByRole('heading', { name: 'Partial Delivery Recorded' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Dispute' })).toHaveCount(0);
    await expect(page.getByText('₹')).toHaveCount(0);
    await snap(page, 'warehouse-prices-hidden-result.png');

    // Second delivery: remaining 200 -> Matched!
    await page.getByRole('button', { name: 'Receive Another' }).click();
    await page.getByRole('button', { name: /PO-2026-1005/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    const step2Input = page.getByRole('spinbutton', { name: 'FST-NUT-500 received quantity' });
    await expect(step2Input).toHaveValue('');
    await step2Input.fill('200');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await drawSignature(page, 'Receiver Signature', 'Carlos Rivera');
    await recordDriverStatusViaSheet(
      page,
      'Driver Absent',
      'Driver unavailable / unattended dock drop',
      'Follow-up pallet drop',
    );
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Delivery / BOL Number').fill('BOL-1005-B');
    await page
      .getByLabel(/Reason for fewer than/i)
      .fill('Follow-up delivery count verified cleanly');
    await page.getByRole('radio', { name: /This is the final delivery/i }).check();
    await page.getByRole('button', { name: 'Submit Delivery' }).click();

    await expect(page.getByRole('heading', { name: 'Matched — Delivery Verified' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Dispute' })).toHaveCount(0);
  });

  test('Warehouse (blind PO): hides ordered quantities, prices, and discrepancies across steps 1, 2, 6, and result', async ({
    page,
  }) => {
    await signInAs(page, 'Warehouse');
    await page.goto('/receive');

    // Step 1: Blind badge, zero ordered quantity (250) and zero price
    const blindBtn = page.getByRole('button', { name: /PO-2026-1006/i });
    await expect(blindBtn).toBeVisible();
    await expect(blindBtn).toContainText('Blind count');
    await expect(blindBtn).not.toContainText('250 units');
    await expect(blindBtn).not.toContainText('₹');
    await blindBtn.click();
    await snap(page, 'warehouse-blind-step1.png');
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 2: Blind message, no discrepancy preview
    await expect(page.getByText(/Blind receiving active/i)).toBeVisible();
    await page.getByRole('spinbutton', { name: 'BLN-VAL-250 received quantity' }).fill('210');
    await expect(page.getByText(/short|over/i)).toHaveCount(0);
    await snap(page, 'warehouse-blind-step2.png');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    await drawSignature(page, 'Receiver Signature', 'Carlos Rivera');
    await recordDriverStatusViaSheet(
      page,
      'Driver Absent',
      'Driver departed dock before inspection',
      'Blind dock drop',
    );
    await page.getByRole('button', { name: 'Continue' }).click();

    // Step 6: 2-column review (Received + Damaged only, no Ordered, no price)
    await expect(page.getByText('Ordered', { exact: true })).toHaveCount(0);
    await expect(page.getByText('₹')).toHaveCount(0);
    await page.getByLabel('Delivery / BOL Number').fill('BOL-BLIND-1');
    await page
      .getByLabel(/Reason for fewer than/i)
      .fill('Blind dock verification completed without photo');
    await page.getByRole('radio', { name: /This is the final delivery/i }).check();
    await snap(page, 'warehouse-blind-step6.png');
    await page.getByRole('button', { name: 'Submit Delivery' }).click();

    await expect(
      page.getByRole('heading', { name: /Delivery Recorded — Awaiting Manager Review/i }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Dispute' })).toHaveCount(0);
    await expect(page.getByText('₹')).toHaveCount(0);
    await snap(page, 'warehouse-blind-result.png');
  });

  test('invalidates signatures when counts change after signing and requires re-signing before submit', async ({
    page,
  }) => {
    await signInAs(page, 'Manager');
    await page.goto('/receive');

    await page.getByRole('button', { name: /PO-2026-1004/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('spinbutton', { name: 'IND-PMP-500 received quantity' }).fill('460');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    await drawSignature(page, 'Receiver Signature', 'Devon Brooks');
    await recordDriverStatusViaSheet(
      page,
      'Driver Absent',
      'Driver unavailable / unattended dock drop',
      'Initial attestation',
    );

    // Navigate back to Step 2 and alter count
    await page.getByRole('button', { name: /Step 2: Count/i }).click();
    await page.getByRole('spinbutton', { name: 'IND-PMP-500 received quantity' }).fill('455');

    // Return to Step 5 -> both signatures invalidated with "Counts changed, please re-sign"
    await page.getByRole('button', { name: /Step 5: Sign/i }).click();
    await expect(page.getByText(/Counts changed, please re-sign/i).first()).toBeVisible();
    await expect(page.getByText('Signed', { exact: true })).toHaveCount(0);

    // Step 6 Submit stays blocked with plain-language reason
    await page.getByRole('button', { name: /Step 6: Review/i }).click();
    await expect(page.getByText(/Counts changed after signing/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit Delivery' })).toBeDisabled();
  });

  test('real 401 on /auth/refresh keeps saved wizard draft & restores it after signing back in', async ({
    page,
  }) => {
    await signInAs(page, 'Manager');
    await page.goto('/receive');

    await page.getByRole('button', { name: /PO-2026-1004/i }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('spinbutton', { name: 'IND-PMP-500 received quantity' }).fill('470');

    // Simulate expired/invalidated server refresh session without explicit logout
    await page.route('**/api/v1/auth/refresh', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Expired' },
        }),
      });
    });

    await page.reload();
    await expect(page).toHaveURL(/\/login\?redirect=%2Freceive/);

    // Re-enable refresh & sign back in -> returns to /receive with draft restored
    await page.unroute('**/api/v1/auth/refresh');
    await page.getByRole('button', { name: 'Manager' }).click();
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/receive/);
    await expect(page.getByText(/Resume your draft/i)).toBeVisible();
    await expect(
      page.getByRole('spinbutton', { name: 'IND-PMP-500 received quantity' }),
    ).toHaveValue('470');
  });
});
