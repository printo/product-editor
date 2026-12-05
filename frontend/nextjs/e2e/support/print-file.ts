/**
 * Reads a finished render's print file: the first PNG in the job's print
 * archive, decoded in the browser, so the suite needs no image library.
 */
import JSZip from 'jszip';
import type { Page } from '@playwright/test';
import { printArchive } from './api';

export type PrintColours = { width: number; height: number; at: number[][] };

/**
 * Waits for the render to finish, then gives the print's size in pixels and
 * its colour (red, green, blue) at each point. A point is a fraction of the
 * print: { x: 0.5, y: 0.5 } is its middle.
 */
export async function printColours(page: Page, jobId: string, points: Array<{ x: number; y: number }>): Promise<PrintColours> {
  const zip = await JSZip.loadAsync(await printArchive(jobId));
  const name = Object.keys(zip.files).find((n) => /\.png$/i.test(n));
  if (!name) throw new Error(`no PNG in the print archive of job ${jobId}`);
  const png = await zip.file(name)!.async('base64');
  return page.evaluate(async ({ b64, pts }) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const at = pts.map(({ x, y }) => Array.from(
      ctx.getImageData(Math.min(bmp.width - 1, Math.floor(x * bmp.width)), Math.min(bmp.height - 1, Math.floor(y * bmp.height)), 1, 1).data.slice(0, 3),
    ));
    return { width: bmp.width, height: bmp.height, at };
  }, { b64: png, pts: points });
}
