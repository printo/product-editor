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
 * services/tests/test_bleed_wrap.py; this is the only automated check of what
 * the BROWSER draws, and it reads the card and the print file at the same
 * places and expects the same colours.
 */

const RUN = `${Date.now()}_${process.pid}`;
const LAYOUT = `${E2E_LAYOUT_PREFIX}wrap_${RUN}`;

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

// The test photo has the print area's own shape (2:3), so it fills it exactly:
// a green band along the top, a yellow one along the bottom, red on the left
// and blue on the right between them. Every edge of the print area has its own colour.
const PHOTO_W = 1000;
const PHOTO_H = 1500;
const photoColour = (x: number, y: number): Rgb => {
  if (y < PHOTO_H * 0.12) return GREEN;
  if (y >= PHOTO_H * 0.88) return YELLOW;
  return x < PHOTO_W / 2 ? RED : BLUE;
};

// Places to read, as fractions of the canvas, and the colour each must be.
// The ring is the outer 10 mm: 0.083 of the width and 0.059 of the height.
const SPOTS: Array<{ name: string; x: number; y: number; colour: Rgb }> = [
  { name: 'the wrap on the left', x: 0.04, y: 0.5, colour: RED },
  { name: 'the wrap on the right', x: 0.96, y: 0.5, colour: BLUE },
  { name: 'the wrap along the top', x: 0.3, y: 0.03, colour: GREEN },
  { name: 'the wrap along the bottom', x: 0.7, y: 0.97, colour: YELLOW },
  { name: 'the top left corner of the wrap', x: 0.04, y: 0.03, colour: GREEN },
  { name: 'the bottom right corner of the wrap', x: 0.96, y: 0.97, colour: YELLOW },
  { name: 'the print area, left half', x: 0.3, y: 0.5, colour: RED },
  { name: 'the print area, right half', x: 0.7, y: 0.5, colour: BLUE },
];

/** The colours of a picture (a data: or blob: address the page can load) at the SPOTS. */
function coloursAt(page: Page, src: string): Promise<number[][]> {
  return page.evaluate(async ({ address, spots }) => {
    const blob = await (await fetch(address)).blob();
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    return spots.map((s) => {
      const px = Math.min(bmp.width - 1, Math.floor(s.x * bmp.width));
      const py = Math.min(bmp.height - 1, Math.floor(s.y * bmp.height));
      return Array.from(ctx.getImageData(px, py, 1, 1).data.slice(0, 3));
    });
  }, { address: src, spots: SPOTS.map(({ x, y }) => ({ x, y })) });
}

const far = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

test.describe('a print that wraps round a bar (blurred bleed)', () => {
  let photoPath = '';

  test.beforeAll(async () => {
    await createLayout(LAYOUT, { name: LAYOUT, canvas: CANVAS, frames: [FRAME], printSheet: { mode: 'bleed', bleedFill: 'blur' } });
    photoPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pe-e2e-wrap-')), 'wrap-photo.png');
    fs.writeFileSync(photoPath, paintedPng(PHOTO_W, PHOTO_H, photoColour));
  });

  test.afterAll(async () => {
    await deleteLayout(LAYOUT);
    if (photoPath) fs.rmSync(path.dirname(photoPath), { recursive: true, force: true });
  });

  test('the card and the print file show the same picture: the photo on the print area, its edge mirrored into the wrap', async ({ page }) => {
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
      expect(far(onCard[i], inPrint[i]), `${spot.name}: the card shows ${onCard[i].join(',')}, the print has ${inPrint[i].join(',')}`).toBeLessThanOrEqual(30);
    });
  });
});
