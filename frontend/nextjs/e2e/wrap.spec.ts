import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { expect, test, type Page } from '@playwright/test';
import { E2E_LAYOUT_PREFIX, createEmbedSession, createLayout, deleteLayout, printArchive } from './support/api';
import { addPhotos, cards, openEmbedEditor } from './support/editor';
import { paintedPng } from './support/png';

/**
 * A print that wraps round a bar (printSheet.bleedFill 'blur'): the customer's
 * photo is held to the print area and the bleed round it is a blurred mirror
 * of the print area's edge. The print's half is pinned pixel by pixel in
 * services/tests/test_bleed_wrap.py. The card shows the front face only, so it
 * and the print file are read at the same places: same colours on the print
 * area, nothing on the card where the print wraps.
 */

const RUN = `${Date.now()}_${process.pid}`;
const LAYOUT = `${E2E_LAYOUT_PREFIX}wrap_${RUN}`;
const ROUNDED = `${E2E_LAYOUT_PREFIX}wrap_round_${RUN}`;

// A 100 x 150 mm print area with a 10 mm bleed all round: the saved frame is
// the whole 120 x 170 mm canvas, and the print file is that bleed area.
const MM = 25.4;
const CANVAS = { width: Math.round((120 / MM) * 300), height: Math.round((170 / MM) * 300), widthMm: 120, heightMm: 170, dpi: 300 };
const FRAME = { id: 'a', x: 0, y: 0, width: 1, height: 1, xMm: 10, yMm: 10, widthMm: 100, heightMm: 150, bleedMm: 10 };

type Rgb = [number, number, number];
const RED: Rgb = [220, 30, 30];
const BLUE: Rgb = [30, 60, 220];
const GREEN: Rgb = [30, 170, 60];
const YELLOW: Rgb = [240, 220, 40];

const WHITE: Rgb = [255, 255, 255];

// The test photo has the print area's own shape (2:3), so it fills it exactly
// (10 photo pixels to the millimetre): a green band along the top, a yellow
// one along the bottom, red on the left and blue on the right between them,
// so every edge of the print area has its own colour. A white stripe runs 7 to
// 10 mm inside the left edge: mirrored, it lands at the OUTER edge of the wrap;
// copied without mirroring it would sit by the fold, and a stretched edge would
// have no white at all.
const PHOTO_W = 1000;
const PHOTO_H = 1500;
const photoColour = (x: number, y: number): Rgb => {
  if (y < PHOTO_H * 0.12) return GREEN;
  if (y >= PHOTO_H * 0.88) return YELLOW;
  if (x >= 70 && x < 100) return WHITE;
  return x < PHOTO_W / 2 ? RED : BLUE;
};

// Places to read, as fractions of the canvas, and the colour each must be.
// The ring is the outer 10 mm: 0.083 of the width and 0.059 of the height.
const inRing = ({ x, y }: { x: number; y: number }) => x < 10 / 120 || x > 110 / 120 || y < 10 / 170 || y > 160 / 170;
const SPOTS: Array<{ name: string; x: number; y: number; colour: Rgb; agree?: number }> = [
  // 1.5 mm outside the fold: the red that is just inside it.
  { name: 'the wrap on the left, by the fold', x: 8.5 / 120, y: 0.5, colour: RED },
  // 9 mm outside the fold: the white stripe that is 7 to 10 mm inside it, softened with a little red.
  { name: 'the wrap on the left, at its outer edge (the mirrored stripe)', x: 1 / 120, y: 0.5, colour: [245, 190, 190], agree: 45 },
  // 14 mm below the top of the print area: still the green band, which is 18 mm deep on a photo held
  // to the print area and only 10 mm below this point's start if the photo ran into the bleed.
  { name: 'the print area holds the photo (the green band is 18 mm deep)', x: 0.3, y: 24 / 170, colour: GREEN },
  { name: 'the wrap on the right', x: 0.96, y: 0.5, colour: BLUE },
  { name: 'the wrap along the top', x: 0.3, y: 0.03, colour: GREEN },
  { name: 'the wrap along the bottom', x: 0.7, y: 0.97, colour: YELLOW },
  { name: 'the top left corner of the wrap', x: 0.04, y: 0.03, colour: GREEN },
  { name: 'the bottom right corner of the wrap', x: 0.96, y: 0.97, colour: YELLOW },
  { name: 'the print area, left half', x: 0.3, y: 0.5, colour: RED },
  { name: 'the print area, right half', x: 0.7, y: 0.5, colour: BLUE },
];

/** The colours of a picture (a data: or blob: address the page can load) at the SPOTS. */
function coloursAt(page: Page, src: string, where: Array<{ x: number; y: number }> = SPOTS): Promise<number[][]> {
  return page.evaluate(async ({ address, spots }) => {
    const blob = await (await fetch(address)).blob();
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    return spots.map((s) => {
      const px = Math.min(bmp.width - 1, Math.floor(s.x * bmp.width));
      const py = Math.min(bmp.height - 1, Math.floor(s.y * bmp.height));
      return Array.from(ctx.getImageData(px, py, 1, 1).data); // r, g, b, alpha
    });
  }, { address: src, spots: where.map(({ x, y }) => ({ x, y })) });
}

const far = (a: number[], b: number[]) => Math.max(...[0, 1, 2].map((i) => Math.abs(a[i] - b[i])));

test.describe('a print that wraps round a bar (blurred bleed)', () => {
  let photoPath = '';
  let stripedPath = '';

  test.beforeAll(async () => {
    await createLayout(LAYOUT, { name: LAYOUT, canvas: CANVAS, frames: [FRAME], printSheet: { mode: 'bleed', bleedFill: 'blur' } });
    await createLayout(ROUNDED, {
      name: ROUNDED, canvas: CANVAS, frames: [{ ...FRAME, borderRadiusMm: 20 }], printSheet: { mode: 'bleed', bleedFill: 'blur' },
    });
    photoPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pe-e2e-wrap-')), 'wrap-photo.png');
    fs.writeFileSync(photoPath, paintedPng(PHOTO_W, PHOTO_H, photoColour));
    stripedPath = path.join(path.dirname(photoPath), 'wrap-striped.png');
    // Black and white stripes 2 mm wide once printed: sharp on the photo, an even grey once blurred into the wrap.
    fs.writeFileSync(stripedPath, paintedPng(2000, 3000, (x) => (Math.floor(x / 40) % 2 ? WHITE : [0, 0, 0])));
  });

  test.afterAll(async () => {
    await deleteLayout(LAYOUT);
    await deleteLayout(ROUNDED);
    if (photoPath) fs.rmSync(path.dirname(photoPath), { recursive: true, force: true });
  });

  test('the print file mirrors the print area into the wrap, and the card shows the print area alone', async ({ page }) => {
    test.skip(process.env.E2E_WORKERS === '0', 'No Celery worker is running, so a render cannot complete (see e2e/README.md).');
    const session = await createEmbedSession();
    await openEmbedEditor(page, session.token, LAYOUT);
    await addPhotos(page, [photoPath]);
    await expect(cards(page)).toHaveCount(1);

    // What the customer sees on the card.
    const cardPicture = cards(page).first().locator('img').first();
    await expect(cardPicture).toHaveAttribute('src', /^(data|blob):/, { timeout: 30_000 });
    const onCard = await coloursAt(page, (await cardPicture.getAttribute('src'))!);
    SPOTS.forEach((spot, i) => {
      if (inRing(spot)) {
        expect(onCard[i][3], `card, ${spot.name}: the wrap is not hidden`).toBe(0);
        return;
      }
      expect(far(onCard[i], spot.colour), `card, ${spot.name}: ${onCard[i].join(',')} is not ${spot.colour.join(',')}`).toBeLessThanOrEqual(45);
    });

    // What the print engine makes of the same design.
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
    const zip = await JSZip.loadAsync(await printArchive(jobId));
    const pngName = Object.keys(zip.files).find((n) => /\.png$/i.test(n));
    expect(pngName).toBeTruthy();
    const inPrint = await coloursAt(page, `data:image/png;base64,${await zip.file(pngName!)!.async('base64')}`);

    SPOTS.forEach((spot, i) => {
      expect(far(inPrint[i], spot.colour), `print, ${spot.name}: ${inPrint[i].join(',')} is not ${spot.colour.join(',')}`).toBeLessThanOrEqual(45);
      if (inRing(spot)) return;
      expect(far(onCard[i], inPrint[i]), `${spot.name}: the card shows ${onCard[i].join(',')}, the print has ${inPrint[i].join(',')}`).toBeLessThanOrEqual(spot.agree ?? 30);
    });
  });

  test('a rounded print area keeps its corner: just outside it the print wraps and the card is cut', async ({ page }) => {
    test.skip(process.env.E2E_WORKERS === '0', 'No Celery worker is running, so a render cannot complete (see e2e/README.md).');
    // The print area is 100 x 150 mm at (10, 10) with a 20 mm corner. These three
    // points lie outside that corner and inside the squarer one (about 12 mm) a
    // clip left unscaled would draw for this photo, which is twice the size it
    // needs. The print must show the soft wrap (an even grey) there, not the
    // photo's sharp stripes; the card must be cut there by its rounded outline
    // (the cut also hides whatever the browser drew, so it says nothing about
    // the photo's own corner).
    const CORNER = [[14.2, 15.2], [14.7, 14.7], [15.2, 14.2]].map(([x, y]) => ({ x: x / 120, y: y / 170 }));
    const session = await createEmbedSession();
    await openEmbedEditor(page, session.token, ROUNDED);
    await addPhotos(page, [stripedPath]);
    await expect(cards(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Switch to Cover' }).first().click();

    const cardPicture = cards(page).first().locator('img').first();
    await expect(cardPicture).toHaveAttribute('src', /^(data|blob):/, { timeout: 30_000 });
    await expect.poll(async () => {
      const onCard = await coloursAt(page, (await cardPicture.getAttribute('src'))!, CORNER);
      return Math.max(...onCard.map((c) => c[3]));
    }, { timeout: 30_000, message: 'the card is not cut just outside the rounded corner' }).toBe(0);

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
    const zip = await JSZip.loadAsync(await printArchive(jobId));
    const pngName = Object.keys(zip.files).find((n) => /\.png$/i.test(n));
    expect(pngName).toBeTruthy();
    const inPrint = await coloursAt(page, `data:image/png;base64,${await zip.file(pngName!)!.async('base64')}`, CORNER);
    CORNER.forEach((_, i) => {
      expect(far(inPrint[i], [128, 128, 128]), `print, corner point ${i + 1}: ${inPrint[i].join(',')}`).toBeLessThanOrEqual(45);
    });
  });
});

