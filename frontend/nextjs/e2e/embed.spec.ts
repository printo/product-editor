import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { createEmbedSession } from './support/api';
import { PARENT_ORIGIN, e2eEnv } from './support/env';
import {
  LONG_PRODUCT_NAME, PHOTOS, addPhotos, canvasCount, canvasStateFetches, cards, expectToolbarFits, layoutName, logCanvasStateFetches,
  openEmbedEditor, openInParentPage, parentMessages, parentPageUrl, photoOrder, recordAutosaves, startParentServer, withProductName,
} from './support/editor';
import { clickByHand, dragByHand, liveCanvas } from './support/live-canvas';
import { solidPng } from './support/png';
import { printColours } from './support/print-file';

test.describe('embed editor (customer iframe)', () => {
  test('photos append, the design autosaves, and a refresh restores it with the photos', async ({ page }) => {
    const { token } = await createEmbedSession();
    const saves = recordAutosaves(page);
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.landscape]);
    await expect(cards(page)).toHaveCount(2);
    await addPhotos(page, [PHOTOS.square]);
    await expect(cards(page)).toHaveCount(3);
    await expect.poll(() => canvasCount(saves.at(-1)), { timeout: 30_000 }).toBe(3);
    // Real thumbnails: the browser actually rendered each card.
    for (const card of await cards(page).all()) {
      await expect(card.locator('img').first()).toHaveJSProperty('complete', true);
      expect(await card.locator('img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    }

    await page.reload();
    await expect(cards(page)).toHaveCount(3);
    await expect(page.getByText(/not on this device/)).toHaveCount(0);
  });

  test('the toolbar fits from 768 to 1300 px once a photo is placed: nothing overlaps or is cut', async ({ page }) => {
    const { token } = await createEmbedSession();
    await withProductName(page, LONG_PRODUCT_NAME);
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByRole('heading', { name: LONG_PRODUCT_NAME })).toBeAttached();
    await expectToolbarFits(page);
  });

  test('a short product name is shown whole wherever it has the room, and is never cut', async ({ page }) => {
    const { token } = await createEmbedSession();
    await withProductName(page, 'Mug');
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Mug' })).toBeAttached();
    // From 768 px up the name's slot is only as wide as the name. A rule that
    // hid any slot under 6rem hid "Mug" on every screen, a wide desktop
    // included (caught in review, 2026-12-05).
    await expectToolbarFits(page, { widths: [1366, 1300, 1180, 1024], name: () => 'whole' });
    await expectToolbarFits(page, { name: () => 'whole-or-hidden' });
  });

  test('a slow restore is never overwritten by autosave (PR #166)', async ({ page }) => {
    const { token } = await createEmbedSession();
    const saves = recordAutosaves(page);
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.square]);
    await expect.poll(() => canvasCount(saves.at(-1)), { timeout: 30_000 }).toBe(2);

    // Reload with the restore GET held for 5 s — well past the 2 s autosave debounce.
    await logCanvasStateFetches(page);
    await page.route(/\/api\/embed\/proxy\/canvas-state\/[^/]+\/$/, async (route) => {
      if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 5000));
      await route.continue();
    });
    const savesBefore = saves.length;
    await page.reload();
    await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
    await page.waitForTimeout(3000);

    const log = await canvasStateFetches(page);
    const get = log.find((e) => e.method === 'GET');
    expect(get?.end).toBeTruthy();
    for (const put of log.filter((e) => e.method === 'PUT')) {
      expect(put.start, 'autosave issued while the restore was still in flight').toBeGreaterThanOrEqual(get!.end!);
    }
    for (const s of saves.slice(savesBefore)) expect(canvasCount(s)).toBe(2);
  });

  test('ordered quantity: over-picks are held at "Keep first N"; under-picks warn but can submit', async ({ page }) => {
    const over = await createEmbedSession({ qty: 2 });
    await openEmbedEditor(page, over.token);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.landscape, PHOTOS.square]);
    const dialog = page.getByRole('alertdialog', { name: 'More images than ordered' });
    await expect(dialog).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    await dialog.getByRole('button', { name: /Keep first 2/i }).click();
    await expect(cards(page)).toHaveCount(2);

    const under = await createEmbedSession({ qty: 3 });
    await openEmbedEditor(page, under.token);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(page.getByText('1 of 3 images uploaded')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save and continue' })).toBeEnabled();
  });

  test('inside the storefront: Back and Save & Continue message the parent; the render is accepted', async ({ page }) => {
    const stopParent = await startParentServer(Number(new URL(PARENT_ORIGIN).port));
    try {
      const { token, orderId } = await createEmbedSession();
      const { baseUrl } = e2eEnv();
      const editorOrigin = new URL(baseUrl).origin;
      const editorDoc = page.waitForResponse((r) => r.url().includes(`/editor/layout/`) && r.request().resourceType() === 'document');
      const frame = await openInParentPage(page, `${baseUrl}/editor/layout/${encodeURIComponent(layoutName())}?token=${encodeURIComponent(token)}`);
      const csp = (await editorDoc).headers()['content-security-policy'] || '';
      expect(csp).toContain('frame-ancestors');
      expect(csp).toContain('https://printo.in');
      expect(csp).toContain('https://*.printo.in');
      await addPhotos(frame, [PHOTOS.portrait, PHOTOS.landscape]);
      await expect(cards(frame)).toHaveCount(2);

      await frame.getByRole('button', { name: 'Back', exact: true }).click();
      await expect.poll(async () => (await parentMessages(page)).map((m) => m.data.type)).toContain('pe:back');
      const back = (await parentMessages(page)).find((m) => m.data.type === 'pe:back')!;
      expect(back).toEqual({ origin: editorOrigin, data: { type: 'pe:back', orderID: orderId } });

      await frame.getByRole('button', { name: 'Save and continue' }).click();
      const confirm = frame.getByRole('dialog', { name: 'Ready to Submit?' });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('checkbox').check();
      const renderResponse = page.waitForResponse((r) => r.url().endsWith('/api/embed/proxy/editor/render') && r.request().method() === 'POST', { timeout: 90_000 });
      await confirm.getByRole('button', { name: 'Yes, Proceed' }).click();
      const res = await renderResponse;
      expect(res.status()).toBe(202);
      const { job_id: jobId } = await res.json();
      const body = JSON.parse(res.request().postData() || '{}');
      expect(body.layout_name).toBe(layoutName());
      expect(body.canvases).toHaveLength(2);
      for (const c of body.canvases) expect(c.frames[0].upload_id).toMatch(/^[0-9a-f-]{36}$/);

      await expect.poll(async () => (await parentMessages(page)).map((m) => m.data.type)).toContain('pe:render_job');
      const done = (await parentMessages(page)).find((m) => m.data.type === 'pe:render_job')!;
      expect(done).toEqual({ origin: editorOrigin, data: { type: 'pe:render_job', jobId, orderID: orderId } });
    } finally {
      await stopParent();
    }
  });

  test('a site that is not printo.in cannot embed the editor', async ({ page }) => {
    const { token } = await createEmbedSession();
    const { baseUrl } = e2eEnv();
    const refusals: string[] = [];
    page.on('console', (m) => { if (/frame-ancestors/.test(m.text())) refusals.push(m.text()); });
    // A real local server, so only frame-ancestors (not Chrome's local-network checks) can refuse it.
    const outsider = 'http://127.0.0.1:3998';
    const stopOutsider = await startParentServer(3998);
    try {
      await page.goto(parentPageUrl(outsider, `${baseUrl}/editor/layout/${encodeURIComponent(layoutName())}?token=${encodeURIComponent(token)}`));
      await expect.poll(() => refusals.length, { timeout: 20_000 }).toBeGreaterThan(0);
      await expect(page.frameLocator('#pe').locator('input[type="file"][multiple]')).toHaveCount(0);
    } finally {
      await stopOutsider();
    }
  });

  test('an iPhone HEIC photo is converted and lands on the canvas', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.heic]);
    await expect(cards(page)).toHaveCount(1, { timeout: 60_000 });
  });

  test('dragging one card onto another swaps their photos', async ({ page }) => {
    const { token } = await createEmbedSession();
    const saves = recordAutosaves(page);
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait, PHOTOS.landscape]);
    await expect(cards(page)).toHaveCount(2);
    await expect.poll(() => photoOrder(saves.at(-1)), { timeout: 30_000 })
      .toEqual(['portrait-3000x4000.jpg', 'landscape-4000x3000.jpg']);
    await cards(page).nth(0).dragTo(cards(page).nth(1));
    await expect.poll(() => photoOrder(saves.at(-1)), { timeout: 30_000 })
      .toEqual(['landscape-4000x3000.jpg', 'portrait-3000x4000.jpg']);
    await expect(cards(page)).toHaveCount(2);
  });

  test('the canvas editor opens on a card and closes again', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await expect(editor.locator('canvas').first()).toBeVisible();
    await editor.getByRole('button', { name: 'Close editor' }).click();
    await expect(editor).toBeHidden();
    await expect(cards(page)).toHaveCount(1);
  });

  // The editor re-applies the saved design to its canvas in the middle of a drag as well (the first
  // move switches the "being moved" look on). It has to leave the photo in the hand alone, or a
  // move followed by a pause is undone at the release: one step and a hold was lost every time
  // (CLAUDE.md, Hardening surfaces, "An object in the hand keeps its place").
  test('a photo moved one step and then held still keeps its move', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await expect.poll(() => photoOnCanvas(page)).not.toBeNull();
    const before = (await photoOnCanvas(page))!;

    await page.mouse.move(before.x, before.y);
    await page.mouse.down();
    await page.mouse.move(before.x + 40, before.y + 30);
    await page.waitForTimeout(400);
    const held = (await photoOnCanvas(page))!;
    await page.mouse.up();

    // In print pixels; a place within 8 px of the middle snaps to it, hence the margin.
    const want = { x: 40 / before.zoom, y: 30 / before.zoom };
    expect(Math.abs(held.left - before.left - want.x)).toBeLessThan(2);
    expect(Math.abs(held.top - before.top - want.y)).toBeLessThan(2);
    await expect.poll(async () => {
      const now = (await photoOnCanvas(page))!;
      return Math.abs(now.left - before.left - want.x) < 10 && Math.abs(now.top - before.top - want.y) < 10;
    }).toBe(true);
    await page.waitForTimeout(500);
    const settled = (await photoOnCanvas(page))!;
    expect(Math.abs(settled.left - before.left - want.x)).toBeLessThan(10);
    expect(Math.abs(settled.top - before.top - want.y)).toBeLessThan(10);
    await editor.getByRole('button', { name: 'Close editor' }).click();
  });

  // Pointer-dragging a handle is not reliable in an automated pane, so the check reads the Fabric
  // text box itself: its top and bottom handles are gone, its sides and corners stay.
  test('a text box in the canvas editor has no top or bottom handle', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: /^Text$/i }).first().click();
    await editor.getByRole('button', { name: /Add New Text/i }).click();
    await expect.poll(() => textBoxHandles(page)).toEqual({ mt: false, mb: false, ml: true, mr: true, tl: true, br: true });
    await editor.getByRole('button', { name: 'Close editor' }).click();
  });

  test('an image added in the canvas editor is controlled on the Image side, and Uploads only adds', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: /^Uploads$/i }).first().click();
    await expect(editor.getByText('Add image')).toBeVisible();
    await editor.locator('input[type="file"]').first().setInputFiles(PHOTOS.square);

    await expect(editor.getByText('Extra image 1').first()).toBeVisible();
    await expect(editor.getByLabel('Opacity')).toBeVisible();
    await expect(editor.getByLabel('Rotation in degrees')).toBeVisible();
    await expect(editor.getByText('Fit Mode')).toHaveCount(0);

    await editor.getByRole('button', { name: /^Uploads$/i }).first().click();
    await expect(editor.getByText('Add image')).toBeVisible();
    await editor.getByRole('button', { name: 'Close editor' }).click();
  });

  test('an added image can become the main photo: a swap, the replaced photo floats and the area has the new one', async ({ page }) => {
    const { token } = await createEmbedSession();
    const saves = recordAutosaves(page);
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: /^Uploads$/i }).first().click();
    await editor.locator('input[type="file"]').first().setInputFiles(PHOTOS.square);
    await expect(editor.getByText('Extra image 1').first()).toBeVisible();

    await editor.getByRole('button', { name: /Make this the main photo/ }).click();
    // The settings are the main photo's again (Fit Mode), and the swap left the old photo floating as Extra image 1.
    await expect(editor.getByText('Fit Mode')).toBeVisible();
    await expect(editor.getByText('Extra image 1').first()).toBeVisible();

    await editor.getByRole('button', { name: /save/i }).first().click();
    await expect(editor).toBeHidden();
    await expect.poll(() => photoOrder(saves.at(-1)), { timeout: 30_000 }).toEqual(['square-2400x2400.jpg']);
  });

  test('Layers: an extra image’s star makes it the main photo, and the Main photo row has no buttons', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: /^Uploads$/i }).first().click();
    await editor.locator('input[type="file"]').first().setInputFiles(PHOTOS.square);
    await expect(editor.getByText('Extra image 1').first()).toBeVisible();

    await editor.getByRole('button', { name: /^Layers/i }).click();
    await expect(editor.getByTitle('Clear')).toHaveCount(0);
    await editor.getByRole('button', { name: 'Make main photo' }).click();
    // Swapped: the settings are the main photo's again and the old one floats as Extra image 1.
    await expect(editor.getByText('Fit Mode')).toBeVisible();
    await expect(editor.getByText('Extra image 1').first()).toBeVisible();
    await expect(editor.getByRole('button', { name: 'Make main photo' })).toHaveCount(1);
  });

  // In Fit, a blurred fill sits directly under the photo and carries the same print-area number.
  // The editor used to pick "print area 1's object" by that number alone and got the fill: handles
  // round the whole print area, none on the photo, and a pull on the photo's corner did nothing to
  // it (CLAUDE.md, Hardening surfaces, "A print area is selected by its photo").
  test('the canvas editor opens with the photo selected, not the blur behind it', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await expect.poll(async () => (await liveCanvas(page))?.photo ?? null).not.toBeNull();
    await page.waitForTimeout(500);
    const opened = (await liveCanvas(page))!;
    // The page starts a photo in Fit with Blur Effect; a print area of the photo's own shape leaves nothing to fill.
    test.skip(!opened.onCanvas.includes('frameFill'), 'this layout leaves no room for a fill behind the test photo');
    expect(opened.selected).toEqual(['frame']);

    // So the handles are the photo's, and its corner sizes it.
    await dragByHand(page, opened.topLeftHandle!, { x: 50, y: 50 });
    await expect.poll(async () => (await liveCanvas(page))!.photo!.scale).toBeLessThan(opened.photo!.scale * 0.95);
    await page.waitForTimeout(500);
    expect((await liveCanvas(page))!.photo!.scale).toBeLessThan(opened.photo!.scale * 0.95);
    await editor.getByRole('button', { name: 'Close editor' }).click();
  });

  // Several items selected together with Shift are moved, lined up and deleted as one, and never
  // resized or turned (CLAUDE.md, Hardening surfaces, "Several items selected together"). Until
  // 2026-12-05 the canvas let a customer select them and knew nothing about it: both jumped off the
  // page at the first move and the release saved nothing. This one follows the move into the print.
  test('two extra images selected together move as one, and the print has both where they were put', async ({ page }) => {
    test.skip(process.env.E2E_WORKERS === '0', 'No Celery worker is running, so a render cannot complete (see e2e/README.md).');
    test.setTimeout(240_000);
    const MAGENTA: [number, number, number] = [255, 0, 255];
    const CYAN: [number, number, number] = [0, 255, 255];
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await expect.poll(async () => (await liveCanvas(page))?.photo ?? null).not.toBeNull();
    const live = async () => (await liveCanvas(page))!;
    const addImage = async (name: string, colour: [number, number, number], count: number) => {
      await editor.getByRole('button', { name: /^Uploads$/i }).first().click();
      await editor.locator('input[type="file"]').first().setInputFiles({ name, mimeType: 'image/png', buffer: solidPng(600, 600, colour) });
      await expect.poll(async () => (await live()).items.length).toBe(count);
      await page.waitForTimeout(400);
    };

    // Every added image lands in the same place, so the first is moved aside before the second arrives.
    await addImage('magenta.png', MAGENTA, 1);
    await dragByHand(page, (await live()).items[0].at, { x: -90, y: -120 });
    await addImage('cyan.png', CYAN, 2);

    const apart = await live();
    await clickByHand(page, apart.items[0].at);
    await clickByHand(page, apart.items[1].at, { shift: true });
    await expect.poll(async () => (await live()).selected).toEqual(['image', 'image']);
    // Nothing to resize or turn the pair by, and the sidebar shows the pair, not one of them.
    expect((await live()).selection?.handles).toBe(false);
    await expect(editor.getByRole('group', { name: 'Selected items' })).toContainText('2 items selected');

    // Moved in steps and then held still, the way a hand does it: both stay under the pointer.
    const by = { x: 80, y: 110 };
    await page.mouse.move(apart.items[1].at.x, apart.items[1].at.y);
    await page.mouse.down();
    for (let i = 1; i <= 15; i++) {
      await page.mouse.move(apart.items[1].at.x + (by.x * i) / 15, apart.items[1].at.y + (by.y * i) / 15);
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(400);
    const want = { x: by.x / apart.print.zoom, y: by.y / apart.print.zoom };
    const held = await live();
    for (const n of [0, 1]) {
      expect(Math.abs(held.items[n].box.left - apart.items[n].box.left - want.x)).toBeLessThan(1);
      expect(Math.abs(held.items[n].box.top - apart.items[n].box.top - want.y)).toBeLessThan(1);
    }
    await page.mouse.up();
    await page.waitForTimeout(500);
    const moved = await live();
    expect(moved.selected).toEqual(['image', 'image']);
    for (const n of [0, 1]) {
      expect(Math.abs(moved.items[n].box.left - apart.items[n].box.left - want.x)).toBeLessThan(1);
      expect(Math.abs(moved.items[n].box.top - apart.items[n].box.top - want.y)).toBeLessThan(1);
    }

    await editor.getByRole('button', { name: /Save Changes/i }).click();
    await expect(editor).toBeHidden();
    await page.getByRole('button', { name: 'Save and continue' }).click();
    const confirm = page.getByRole('dialog', { name: 'Ready to Submit?' });
    await confirm.getByRole('checkbox').check();
    const renderResponse = page.waitForResponse(
      (r) => r.url().endsWith('/api/embed/proxy/editor/render') && r.request().method() === 'POST', { timeout: 90_000 },
    );
    await confirm.getByRole('button', { name: 'Yes, Proceed' }).click();
    const res = await renderResponse;
    expect(res.status()).toBe(202);
    const { job_id: jobId } = await res.json();

    // The middle of each image where the canvas showed it, and where it stood before the pair was moved.
    const middle = (box: { left: number; top: number; width: number; height: number }) => ({
      x: (box.left + box.width / 2) / moved.print.width, y: (box.top + box.height / 2) / moved.print.height,
    });
    const print = await printColours(page, jobId, [
      middle(moved.items[0].box), middle(moved.items[1].box), middle(apart.items[0].box), middle(apart.items[1].box),
    ]);
    expect(print.width / print.height).toBeCloseTo(moved.print.width / moved.print.height, 2);
    const is = (rgb: number[], colour: number[]) => rgb.every((v, i) => Math.abs(v - colour[i]) <= 20);
    const [magentaNow, cyanNow, magentaBefore, cyanBefore] = print.at;
    expect(is(magentaNow, MAGENTA), `magenta, where the canvas showed it: ${magentaNow}`).toBe(true);
    expect(is(cyanNow, CYAN), `cyan, where the canvas showed it: ${cyanNow}`).toBe(true);
    expect(is(magentaBefore, MAGENTA), `magenta's place before the move: ${magentaBefore}`).toBe(false);
    expect(is(cyanBefore, CYAN), `cyan's place before the move: ${cyanBefore}`).toBe(false);
  });

  test('a group leaves the main photo out with a notice, lines up as one block, and is deleted and brought back together', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await cards(page).first().click();
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await expect.poll(async () => (await liveCanvas(page))?.photo ?? null).not.toBeNull();
    const live = async () => (await liveCanvas(page))!;

    await editor.getByRole('button', { name: /^Text$/i }).first().click();
    await editor.getByRole('button', { name: /Add New Text/i }).click();
    await expect.poll(async () => (await live()).items.length).toBe(1);
    await editor.getByRole('button', { name: /^Uploads$/i }).first().click();
    await editor.locator('input[type="file"]').first().setInputFiles({ name: 'magenta.png', mimeType: 'image/png', buffer: solidPng(600, 600, [255, 0, 255]) });
    await expect.poll(async () => (await live()).items.length).toBe(2);
    await page.waitForTimeout(400);
    // The image lands over the text's line: moved down, each can be clicked on its own.
    await dragByHand(page, (await live()).items[1].at, { x: -60, y: 110 });
    await page.waitForTimeout(300);

    const apart = await live();
    await clickByHand(page, apart.items[0].at);
    await clickByHand(page, apart.items[1].at, { shift: true });
    await expect.poll(async () => (await live()).selected).toEqual(['text', 'image']);

    // Shift + click on the main photo, clear of both items: it stays out, the pair stays, and the editor says why.
    await clickByHand(page, { x: apart.print.left + 150 * apart.print.zoom, y: apart.print.top + 300 * apart.print.zoom }, { shift: true });
    // The toast itself: the same words are also in the page's hidden announcer for screen readers.
    await expect(page.getByTestId('toast').filter({ hasText: 'Select the main photo on its own.' })).toBeVisible();
    expect((await live()).selected).toEqual(['text', 'image']);

    // With a text in the group only Center and Middle are offered (a text's box is wider than its
    // letters, so an edge would leave it short of the edge). They centre the box round both on the
    // page, and the items keep their arrangement.
    const panel = editor.getByRole('group', { name: 'Selected items' });
    await expect(panel.locator('button[title="Left"]')).toHaveCount(0);
    const gap = apart.items[1].box.left - apart.items[0].box.left;
    const middleOf = (b?: { left: number; top: number; width: number; height: number }) =>
      b ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : { x: -99, y: -99 };
    await panel.locator('button[title="Center"]').click();
    await expect.poll(async () => Math.abs(middleOf((await live()).selection?.box).x - apart.print.width / 2)).toBeLessThan(0.6);
    await panel.locator('button[title="Middle"]').click();
    await expect.poll(async () => Math.abs(middleOf((await live()).selection?.box).y - apart.print.height / 2)).toBeLessThan(0.6);
    const linedUp = await live();
    expect(linedUp.selected).toEqual(['text', 'image']);
    expect(Math.abs(linedUp.items[1].box.left - linedUp.items[0].box.left - gap)).toBeLessThan(0.3);

    // Delete takes both; one Undo brings both back.
    await editor.getByRole('button', { name: 'Delete selected items' }).click();
    await expect.poll(async () => (await live()).items.length).toBe(0);
    await editor.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await live()).items.map((i) => i.kind)).toEqual(['text', 'image']);
    await editor.getByRole('button', { name: 'Close editor' }).click();
  });

  test('an incomplete photo asks first: the prompt takes focus, and Escape cancels the pick', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    // Half a JPEG: no end-of-image marker, so the editor flags it before composing anything.
    const jpeg = fs.readFileSync(PHOTOS.portrait);
    await page.locator('input[type="file"][multiple]').setInputFiles({
      name: 'cut-off.jpg', mimeType: 'image/jpeg', buffer: jpeg.subarray(0, Math.floor(jpeg.length / 2)),
    });
    const prompt = page.getByRole('alertdialog', { name: 'Incomplete image detected' });
    await expect(prompt.getByRole('button', { name: 'Remove it' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(prompt).toBeHidden();
    await expect(cards(page)).toHaveCount(0);
  });

  test('a card works from the keyboard, and its confirm dialog holds focus', async ({ page }) => {
    const { token } = await createEmbedSession();
    await openEmbedEditor(page, token);
    await addPhotos(page, [PHOTOS.portrait]);
    await expect(cards(page)).toHaveCount(1);
    // Enter on the card itself opens the canvas editor…
    await page.getByRole('button', { name: 'Edit canvas 1' }).focus();
    await page.keyboard.press('Enter');
    const editor = page.getByRole('dialog', { name: 'Canvas editor' });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: 'Close editor' }).click();
    await expect(editor).toBeHidden();
    // …while Enter on a button inside the card is that button's: Remove Photo asks first.
    const remove = page.getByTitle('Remove Photo').first();
    await remove.focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('alertdialog', { name: 'Remove image?' });
    await expect(editor).toBeHidden();
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirm.getByRole('button', { name: 'Remove' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirm).toBeHidden();
    await expect(cards(page)).toHaveCount(1);
    await expect(remove).toBeFocused();
  });
});

type Page = import('@playwright/test').Page;
type LiveObject = {
  type?: string; left: number; top: number; __fabricEditor?: string;
  __clipRect?: { fx: number; fy: number; fw: number; fh: number };
  isControlVisible(k: string): boolean;
};
type LiveCanvas = {
  _objects: LiveObject[]; renderAll: () => void; viewportTransform: number[];
  upperCanvasEl: HTMLCanvasElement;
};

/** The editor's Fabric canvas, found through the React fiber (see CLAUDE.md, Known automation limits). */
function fabricCanvas(page: Page) {
  return page.evaluateHandle(() => {
    const el = document.querySelector('canvas.lower-canvas');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let fiber = key ? (el as unknown as Record<string, { return?: unknown; memoizedState?: unknown }>)[key] : null;
    while (fiber) {
      let hook = fiber.memoizedState as { memoizedState?: { current?: unknown }; next?: unknown } | null;
      while (hook) {
        const cur = hook.memoizedState?.current as LiveCanvas | undefined;
        if (cur && Array.isArray(cur._objects) && typeof cur.renderAll === 'function') return cur;
        hook = hook.next as typeof hook;
      }
      fiber = fiber.return as typeof fiber;
    }
    return null;
  });
}

type TextBoxHandles = Record<'mt' | 'mb' | 'ml' | 'mr' | 'tl' | 'br', boolean>;

/** Which handles the editor's Fabric text box shows, read from the live canvas. */
async function textBoxHandles(page: Page): Promise<TextBoxHandles | null> {
  return (await fabricCanvas(page)).evaluate((canvas) => {
    const box = canvas?._objects.find((o) => /textbox/i.test(String(o.type)));
    if (!box) return null;
    const r = {} as Record<string, boolean>;
    for (const k of ['mt', 'mb', 'ml', 'mr', 'tl', 'br']) r[k] = box.isControlVisible(k);
    return r;
  }) as Promise<TextBoxHandles | null>;
}

/**
 * Where the print-area photo sits on the live canvas (print pixels), the canvas zoom, and the
 * point on screen at the middle of its print area, which the photo covers when the editor opens.
 */
async function photoOnCanvas(page: Page) {
  return (await fabricCanvas(page)).evaluate((canvas) => {
    const photo = canvas?._objects.find((o) => o.__fabricEditor === 'frame');
    if (!canvas || !photo?.__clipRect) return null;
    const v = canvas.viewportTransform;
    const box = canvas.upperCanvasEl.getBoundingClientRect();
    const { fx, fy, fw, fh } = photo.__clipRect;
    return {
      left: photo.left, top: photo.top, zoom: v[0],
      x: box.left + (fx + fw / 2) * v[0] + v[4], y: box.top + (fy + fh / 2) * v[3] + v[5],
    };
  });
}
