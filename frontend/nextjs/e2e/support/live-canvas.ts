/**
 * Reads the canvas editor's live Fabric canvas from inside the page, and drives the pointer the
 * way a hand does. The canvas is found through the React fiber (CLAUDE.md, Known automation
 * limits); positions are screen pixels, ready for `page.mouse` and `page.touchscreen`.
 */
import type { CDPSession, Page } from '@playwright/test';

export type Point = { x: number; y: number };
/** A box on the print, in print pixels. */
export type Box = { left: number; top: number; width: number; height: number };
/** One of the customer's own items on the print: where it is, and its middle on screen. */
export type Item = { kind: string; box: Box; at: Point };

export type LiveCanvas = {
  /** What the editor drew, bottom to top: 'frameFill', 'frame' (a print area's photo), 'text', 'image', 'shape'… */
  onCanvas: string[];
  /** What is selected: one entry, or several when objects are selected together. */
  selected: string[];
  /** The top-left handle of the selection. */
  topLeftHandle: Point | null;
  /** The first print area's photo: its scale and place on the canvas, and its middle on screen. */
  photo: { scale: number; left: number; top: number; at: Point } | null;
  /** The middle of the first text, on screen. */
  text: { at: Point } | null;
  /** The workspace the canvas fills, on screen. */
  workspace: { left: number; top: number; width: number; height: number };
  /** The print itself: its size in print pixels, where it is on screen, and screen pixels per print pixel. */
  print: { width: number; height: number; left: number; top: number; zoom: number };
  /** The text, images and shapes placed on the print, bottom to top. */
  items: Item[];
  /** The box round whatever is selected, in print pixels, and whether it has handles to resize or turn it by. */
  selection: { box: Box; handles: boolean } | null;
};

export async function liveCanvas(page: Page): Promise<LiveCanvas | null> {
  return page.evaluate(() => {
    type Obj = {
      type?: string; left: number; top: number; scaleX: number; __fabricEditor?: string; __overlayIdx?: number;
      hasControls?: boolean;
      oCoords?: Record<string, { x: number; y: number }>; setCoords(): void; calcTransformMatrix(): number[];
      getBoundingRect(): { left: number; top: number; width: number; height: number };
    };
    type Canvas = {
      _objects: Obj[]; renderAll(): void; viewportTransform: number[]; upperCanvasEl: HTMLCanvasElement;
      clipPath?: { width: number; height: number };
      getActiveObject(): Obj | undefined; getActiveObjects(): Obj[];
    };
    const el = document.querySelector('canvas.lower-canvas');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let fiber = key ? (el as unknown as Record<string, { return?: unknown; memoizedState?: unknown }>)[key] : null;
    let canvas: Canvas | null = null;
    while (fiber && !canvas) {
      let hook = fiber.memoizedState as { memoizedState?: { current?: unknown }; next?: unknown } | null;
      while (hook && !canvas) {
        const cur = hook.memoizedState?.current as Canvas | undefined;
        if (cur && Array.isArray(cur._objects) && typeof cur.renderAll === 'function') canvas = cur;
        hook = hook.next as typeof hook;
      }
      fiber = fiber.return as typeof fiber;
    }
    if (!canvas) return null;
    const v = canvas.viewportTransform;
    const box = canvas.upperCanvasEl.getBoundingClientRect();
    // An object's middle on the canvas, wherever it sits (a selection of several holds its members' places relative to itself).
    const middle = (o: Obj) => {
      const m = o.calcTransformMatrix();
      return { x: box.left + m[4] * v[0] + v[4], y: box.top + m[5] * v[3] + v[5] };
    };
    const active = canvas.getActiveObject();
    let topLeftHandle: { x: number; y: number } | null = null;
    if (active) {
      active.setCoords();
      const tl = active.oCoords?.tl;
      if (tl) topLeftHandle = { x: box.left + tl.x, y: box.top + tl.y };
    }
    const photo = canvas._objects.find((o) => o.__fabricEditor === 'frame');
    const text = canvas._objects.find((o) => o.__fabricEditor === 'text');
    const boxOf = (o: Obj) => {
      const { left, top, width, height } = o.getBoundingRect();
      return { left, top, width, height };
    };
    const items = canvas._objects
      .filter((o) => typeof o.__overlayIdx === 'number')
      .sort((a, b) => (a.__overlayIdx as number) - (b.__overlayIdx as number))
      .map((o) => ({ kind: String(o.__fabricEditor), box: boxOf(o), at: middle(o) }));
    return {
      onCanvas: canvas._objects.filter((o) => o.__fabricEditor).map((o) => String(o.__fabricEditor)),
      selected: canvas.getActiveObjects().map((o) => String(o.__fabricEditor)),
      topLeftHandle,
      photo: photo ? { scale: photo.scaleX, left: photo.left, top: photo.top, at: middle(photo) } : null,
      text: text ? { at: middle(text) } : null,
      workspace: { left: box.left, top: box.top, width: box.width, height: box.height },
      print: {
        width: canvas.clipPath?.width ?? 0, height: canvas.clipPath?.height ?? 0,
        left: box.left + v[4], top: box.top + v[5], zoom: v[0],
      },
      items,
      selection: active ? { box: boxOf(active), handles: active.hasControls !== false } : null,
    };
  });
}

/**
 * Press, move in steps with a pause between them, release: what a hand does. An instant drag is
 * not what a hand does and can be read differently (CLAUDE.md, Known automation limits).
 */
export async function dragByHand(page: Page, from: Point, by: Point, opts: { shift?: boolean } = {}) {
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) {
    await page.mouse.move(from.x + (by.x * i) / 15, from.y + (by.y * i) / 15);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up('Shift');
}

/** A click with the mouse held for a moment, with Shift down if asked. */
export async function clickByHand(page: Page, at: Point, opts: { shift?: boolean } = {}) {
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(30);
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up('Shift');
}

/** Two fingers on the screen, moved apart (or together) around a point, then lifted. */
export async function pinchByHand(cdp: CDPSession, page: Page, around: Point, fromGap: number, toGap: number) {
  const fingers = (gap: number) => [
    { x: around.x - gap / 2, y: around.y, id: 1 },
    { x: around.x + gap / 2, y: around.y, id: 2 },
  ];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [fingers(fromGap)[0]] });
  await page.waitForTimeout(30);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(fromGap) });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(fromGap + ((toGap - fromGap) * i) / 12) });
    await page.waitForTimeout(24);
  }
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
