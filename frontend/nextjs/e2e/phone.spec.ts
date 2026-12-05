import { expect, test } from '@playwright/test';
import { createEmbedSession } from './support/api';
import { PHOTOS, addPhotos, cards, openEmbedEditor, photoOrder, recordAutosaves, scrollPage, toolbarPlacement } from './support/editor';
import { liveCanvas } from './support/live-canvas';

test.describe('on a phone (touch, small screen)', () => {
  test('add photos, tap-to-swap them, and open the editor sheet', async ({ page }) => {
    const { token } = await createEmbedSession();
    const saves = recordAutosaves(page);
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.landscape]);
    await expect(cards(page)).toHaveCount(2);
    await expect.poll(() => photoOrder(saves.at(-1)), { timeout: 30_000 })
      .toEqual(['portrait-3000x4000.jpg', 'landscape-4000x3000.jpg']);

    await page.getByTitle('Swap Photo').first().tap();
    await expect(page.getByText('Tap another photo to swap')).toBeVisible();
    await cards(page).nth(1).tap();
    await expect.poll(() => photoOrder(saves.at(-1)), { timeout: 30_000 })
      .toEqual(['landscape-4000x3000.jpg', 'portrait-3000x4000.jpg']);

    await cards(page).first().tap();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Close editor' }).tap();
    await expect(editor).toBeHidden();
  });

  // The same rule as on a desktop (embed.spec.ts): the photo is what the editor opens on, not the
  // blurred fill behind it, so the handles a finger sees are the photo's.
  test('the canvas editor opens with the photo selected, not the blur behind it', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().tap();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await expect.poll(async () => (await liveCanvas(page))?.photo ?? null).not.toBeNull();
    await page.waitForTimeout(500);
    const opened = (await liveCanvas(page))!;
    test.skip(!opened.onCanvas.includes('frameFill'), 'this layout leaves no room for a fill behind the test photo');
    expect(opened.selected).toEqual(['frame']);
    await editor.getByRole('button', { name: 'Close editor' }).tap();
  });

  // Inside the storefront's iframe there is no app top bar, so the toolbar pins to the very top.
  test('the toolbar pins to the top while the page scrolls, and lets go at the top', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.landscape, PHOTOS.square]);
    await expect(cards(page)).toHaveCount(3);
    expect((await toolbarPlacement(page)).position).not.toBe('fixed');
    await scrollPage(page, 'bottom');
    await expect.poll(() => toolbarPlacement(page)).toEqual({ position: 'fixed', top: 0 });
    await expect(page.getByRole('button', { name: 'Save and continue' })).toBeInViewport();
    await scrollPage(page, 'top');
    await expect.poll(async () => (await toolbarPlacement(page)).position).not.toBe('fixed');
  });
});
