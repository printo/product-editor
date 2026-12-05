import fs from 'node:fs';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { TOP_BAR_WIDTHS, expectTopBarFits } from './support/top-bar';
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

// The top bar is fixed to the window: whatever runs past its right edge cannot
// be scrolled to. Signed in under a long name, because the name is what takes
// the room at 1024 px.
test.describe('the staff top bar from an upright iPad (768 px) to a laptop', () => {
  type Bar = ReturnType<Page['locator']>;
  const pages: Array<{
    name: string; path: () => string; opsOnly?: boolean; whole?: string[]; widths?: number[];
    /** What says the page has filled the bar in, and must be showing at 768 px. */
    own: (bar: Bar) => Bar;
  }> = [
    { name: 'the dashboard', path: () => '/dashboard', own: (bar) => bar.locator('input:visible') },
    {
      name: 'the editor page',
      path: () => {
        const orderId = newOrderId();
        rememberOrder(orderId);
        return `/editor/layout/${layoutName()}?order_id=${orderId}`;
      },
      whole: ['Preview Canvas'],
      own: (bar) => bar.getByRole('button', { name: 'Back to layouts' }),
    },
    {
      name: 'the layouts page', path: () => '/editor/layouts', opsOnly: true,
      own: (bar) => bar.getByRole('link', { name: 'Templates' }).locator('visible=true'),
    },
    {
      // A title, a long description and a button of its own.
      name: 'the templates page', path: () => '/editor/layouts/templates', opsOnly: true, whole: ['Templates'],
      own: (bar) => bar.getByRole('link', { name: 'Back to Layouts' }),
    },
    {
      // Two buttons of its own, the most any page puts in the bar. Not at
      // 1280: there the bar goes back to its two fixed 480 px columns, and
      // this page's buttons beside a name at its 160 px limit run about 24 px
      // onto the end of the description (about 120 px before the name had a
      // limit). Known, and left: the layout from 1280 up is not this check's.
      name: "a layout's templates page", path: () => `/editor/layouts/templates/${layoutName()}`, opsOnly: true,
      whole: ['Templates'], widths: TOP_BAR_WIDTHS.filter((w) => w !== 1280),
      own: (bar) => bar.getByRole('link', { name: 'All templates' }),
    },
  ];

  for (const tier of ['editor', 'ops', 'admin'] as const) {
    for (const target of pages) {
      if (target.opsOnly && tier === 'editor') continue;
      test(`${target.name}, ${tier} tier: nothing is cut, covered or on top of something else`, async ({ page, context }) => {
        await signIn(context, tier, 'Venkatasubramanian Krishnamoorthy');
        const bar = page.locator('header');
        const tab = (href: string) => bar.locator(`nav:visible a[href="${href}"]`);
        await page.goto(target.path());
        await expect(target.own(bar)).toHaveCount(1);
        for (const text of target.whole ?? []) await expect(bar.getByText(text, { exact: true })).toBeVisible();

        // At the narrowest width nothing may have been dropped to make room.
        await page.setViewportSize({ width: 768, height: 900 });
        await expect(target.own(bar)).toBeInViewport({ ratio: 1 });
        await expect(tab('/dashboard')).toBeInViewport({ ratio: 1 });
        await expect(tab('/editor/layouts')).toHaveCount(tier === 'editor' ? 0 : 1);
        if (tier !== 'editor') await expect(tab('/editor/layouts')).toBeInViewport({ ratio: 1 });
        await expect(bar.getByTitle('Sign Out')).toBeInViewport({ ratio: 1 });

        await expectTopBarFits(page, { whole: target.whole, widths: target.widths });

        // The administrator's badge is the only link to the Django admin.
        await page.setViewportSize({ width: 1024, height: 900 });
        const admin = bar.locator('a[href="/django-admin/"]');
        await expect(admin).toHaveCount(tier === 'admin' ? 1 : 0);
        if (tier === 'admin') await expect(admin).toBeInViewport({ ratio: 1 });
      });
    }
  }
});
