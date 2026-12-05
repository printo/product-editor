import fs from 'node:fs';
import JSZip from 'jszip';
import { expect, test } from '@playwright/test';
import { newOrderId, rememberOrder } from './support/api';
import { signIn } from './support/auth';
import {
  LONG_PRODUCT_NAME, PHOTOS, addPhotos, cards, expectToolbarFits, layoutName, scrollPage, toolbarPlacement, withProductName,
} from './support/editor';

test.describe('dashboard (staff, signed in without a password)', () => {
  test.beforeEach(async ({ context }) => {
    await signIn(context, 'editor');
  });

  test('the dashboard lists templates and opens one in the editor', async ({ page }) => {
    await page.goto('/dashboard');
    const link = page.locator(`a[href="/editor/layout/${layoutName()}"]`).first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/editor/layout/${layoutName()}`));
    await expect(page.locator('input[type="file"][multiple]')).toBeAttached();
    const orderId = new URL(page.url()).searchParams.get('order_id');
    if (orderId) rememberOrder(orderId);
  });

  test('Download renders on the server and saves a ZIP with the print files', async ({ page }) => {
    test.skip(process.env.E2E_WORKERS === '0', 'No Celery worker is running, so a render cannot complete (see e2e/README.md).');
    const orderId = newOrderId();
    rememberOrder(orderId);
    await page.goto(`/editor/layout/${layoutName()}?order_id=${orderId}`);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Download' }).click();
    const options = page.getByRole('dialog', { name: 'Ready to Download?' });
    await expect(options).toBeVisible();
    await options.getByRole('checkbox').first().check();
    const download = page.waitForEvent('download', { timeout: 180_000 });
    await options.getByRole('button', { name: /ZIP Archive/ }).click();
    const file = await download;
    // The server's Content-Disposition name (layout + short job id) wins over the link's.
    const name = file.suggestedFilename();
    expect(name.startsWith(layoutName())).toBe(true);
    expect(name.slice(layoutName().length)).toMatch(/^(-[0-9a-f]{8})?\.zip$/);
    const zip = await JSZip.loadAsync(fs.readFileSync(await file.path()));
    const names = Object.keys(zip.files);
    expect(names.some((n) => /\.png$/i.test(n))).toBe(true);
  });

  test('Imposition builds print sheets and downloads them', async ({ page }) => {
    const orderId = newOrderId();
    rememberOrder(orderId);
    await page.goto(`/editor/layout/${layoutName()}?order_id=${orderId}`);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.square]);
    await expect(cards(page)).toHaveCount(2);
    await page.getByRole('button', { name: 'Download' }).click();
    const options = page.getByRole('dialog', { name: 'Ready to Download?' });
    await options.getByRole('checkbox').first().check();
    await options.getByRole('button', { name: /Imposition/ }).click();
    await expect(page.getByText('Sheet preview')).toBeVisible();
    const download = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByRole('button', { name: /^Download (\d+ )?print sheets?$/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBeTruthy();
    expect(fs.statSync(await file.path()).size).toBeGreaterThan(0);
  });

  test('the toolbar pins under the top bar while the page scrolls, and lets go at the top', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 600 });
    const orderId = newOrderId();
    rememberOrder(orderId);
    await page.goto(`/editor/layout/${layoutName()}?order_id=${orderId}`);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.landscape, PHOTOS.square]);
    await expect(cards(page)).toHaveCount(3);
    const header = (await page.locator('header').first().boundingBox())!;
    expect((await toolbarPlacement(page)).position).not.toBe('fixed');
    await scrollPage(page, 'bottom');
    await expect.poll(async () => (await toolbarPlacement(page)).position).toBe('fixed');
    // Directly under the bar, give or take the rounding of its measured height.
    expect(Math.abs((await toolbarPlacement(page)).top - (header.y + header.height))).toBeLessThanOrEqual(1);
    await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeInViewport();
    await scrollPage(page, 'top');
    await expect.poll(async () => (await toolbarPlacement(page)).position).not.toBe('fixed');
  });

  test('the toolbar fits from 768 to 1300 px once a photo is placed: nothing overlaps or is cut', async ({ page }) => {
    const orderId = newOrderId();
    rememberOrder(orderId);
    await withProductName(page, LONG_PRODUCT_NAME);
    await page.goto(`/editor/layout/${layoutName()}?order_id=${orderId}`);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByRole('heading', { name: LONG_PRODUCT_NAME })).toBeAttached();
    await expectToolbarFits(page);
  });

  test('the download options and the print-sheet window cover the top bar', async ({ page }) => {
    const orderId = newOrderId();
    rememberOrder(orderId);
    await page.goto(`/editor/layout/${layoutName()}?order_id=${orderId}`);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    const back = page.getByRole('button', { name: 'Back to layouts' });
    const box = (await back.boundingBox())!;
    // What a click on Back to Layouts would actually land on.
    const hitsBack = () => page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return !!el?.closest('header');
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(await hitsBack()).toBe(true);
    await page.getByRole('button', { name: 'Download', exact: true }).click();
    const options = page.getByRole('dialog', { name: 'Ready to Download?' });
    await expect(options).toBeVisible();
    expect(await hitsBack()).toBe(false);
    await options.getByRole('checkbox').first().check();
    await options.getByRole('button', { name: /Imposition/ }).click();
    await expect(page.getByRole('dialog', { name: 'Print settings' })).toBeVisible();
    expect(await hitsBack()).toBe(false);
  });

  test('the print-sheet window takes focus, keeps Tab inside, and Escape gives focus back to Download', async ({ page }) => {
    const orderId = newOrderId();
    rememberOrder(orderId);
    await page.goto(`/editor/layout/${layoutName()}?order_id=${orderId}`);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    const download = page.getByRole('button', { name: 'Download', exact: true });
    await download.click();
    const options = page.getByRole('dialog', { name: 'Ready to Download?' });
    await options.getByRole('checkbox').first().check();
    await options.getByRole('button', { name: /Imposition/ }).click();
    const sheets = page.getByRole('dialog', { name: 'Print settings' });
    const close = sheets.getByRole('button', { name: 'Close' });
    await expect(close).toBeFocused();
    // One sheet, so no sheet arrows: Close is the first control and Download the last.
    await page.keyboard.press('Shift+Tab');
    await expect(sheets.getByRole('button', { name: /^Download (\d+ )?print sheets?$/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sheets).toBeHidden();
    await expect(download).toBeFocused();
  });
});
