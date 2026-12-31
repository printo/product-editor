/**
 * The print sheet: what part of a layout's canvas the print file is.
 *
 * `printSheet` on a layout (or on each surface of a multi-surface product):
 *   { mode: 'canvas' }   the whole canvas, as always
 *   { mode: 'bleed' }    the bleed area from the photo windows: the box around
 *                        every window grown by its bleed, so the print follows
 *                        the windows wherever ops move them
 *
 * `background: 'transparent'` beside the mode is for a product printed
 * straight onto its material (a bag, a shirt, most gifts): no ink goes down
 * where the customer placed nothing, so the print PNG is see-through there
 * and every preview shows the product picture through it. Absent means the
 * white sheet every layout has always printed.
 *
 * `bleedFill: 'blur'` is for a print that wraps (a canvas stretched over a
 * bar): the photo is fitted to each print area and the bleed round it is a
 * blurred mirror of the print area's own edge, so the picture the customer
 * framed faces the room and nothing sharp goes round the side. Absent means
 * the photo runs on into the bleed, as it always has.
 *
 * `marks: true` adds Production's fold marks and order label round the print
 * file (`services/print_marks.py`); the browser draws nothing for it.
 *
 * Nothing is ever typed: what prints is exactly what the customer's windows
 * show. The print itself is cut by the server (`services/print_sheet.py`);
 * this module only reads the setting and works out the rectangle the ops
 * editor and the layout cards draw. `bleed` is never a default.
 */

import { frameRadiusMm } from '@/lib/frame-corner';
import { mmToUnit } from '@/lib/units';

export type PrintSheetMode = 'canvas' | 'bleed';

export interface PrintSheet {
  mode: PrintSheetMode;
  background?: 'transparent';
  bleedFill?: 'blur';
  marks?: true;
  /** One photo across several panels, one print file each (services/split_canvas.py). */
  split?: true;
}

export interface MmRect { xMm: number; yMm: number; widthMm: number; heightMm: number }
export interface PxRect { x: number; y: number; width: number; height: number }

/** A photo window as the ops editor holds it: the visible rectangle in mm and its bleed. */
export interface WindowMm {
  xMm?: number | string;
  yMm?: number | string;
  widthMm?: number | string;
  heightMm?: number | string;
  bleedMm?: number | string;
}

/** A photo window as a layout stores it: fractions of the canvas, already grown by the bleed. */
export interface WindowFraction {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export function printSheetMode(raw: unknown): PrintSheetMode {
  return raw && typeof raw === 'object' && (raw as Record<string, unknown>).mode === 'bleed' ? 'bleed' : 'canvas';
}

/**
 * True when the layout (or surface) prints on a see-through background.
 * Twin of `transparent_background` in services/print_sheet.py.
 */
export function transparentBackground(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && (raw as Record<string, unknown>).background === 'transparent';
}

/**
 * True when the layout's (or surface's) print areas wrap: the photo is held
 * to each print area and its bleed is a blurred mirror of the edge. Never on
 * a see-through layout, which takes no fill at all. Twin of `blurred_bleed`
 * in services/print_sheet.py.
 */
export function blurredBleed(raw: unknown): boolean {
  return !!raw && typeof raw === 'object'
    && (raw as Record<string, unknown>).bleedFill === 'blur'
    && !transparentBackground(raw);
}

/** A clean sheet from whatever a layout carries; `canvas` when absent or unreadable. */
export function readPrintSheet(raw: unknown): PrintSheet {
  const sheet: PrintSheet = { mode: printSheetMode(raw) };
  if (transparentBackground(raw)) sheet.background = 'transparent';
  if (blurredBleed(raw)) sheet.bleedFill = 'blur';
  const flags = raw as { marks?: unknown; split?: unknown } | null | undefined;
  if (flags?.marks === true && !transparentBackground(raw)) sheet.marks = true;
  if (flags?.split === true && !transparentBackground(raw)) sheet.split = true;
  return sheet;
}

export function printSheetLabel(raw: unknown): string {
  return printSheetMode(raw) === 'bleed' ? 'Bleed area' : 'Whole canvas';
}

/** The box around every window grown by its own bleed: the bleed area from the photo windows. */
export function windowsBleedAreaMm(windows: WindowMm[]): MmRect | null {
  if (!windows.length) return null;
  const rects = windows.map(w => {
    const b = num(w.bleedMm);
    return { xMm: num(w.xMm) - b, yMm: num(w.yMm) - b, widthMm: num(w.widthMm) + 2 * b, heightMm: num(w.heightMm) + 2 * b };
  });
  const left = Math.min(...rects.map(r => r.xMm));
  const top = Math.min(...rects.map(r => r.yMm));
  const right = Math.max(...rects.map(r => r.xMm + r.widthMm));
  const bottom = Math.max(...rects.map(r => r.yMm + r.heightMm));
  return { xMm: left, yMm: top, widthMm: right - left, heightMm: bottom - top };
}

/**
 * The rectangle the print covers, in mm, for the ops editor's live preview.
 * Null when the layout prints the whole canvas or there are no windows.
 */
export function printSheetAreaMm(raw: unknown, windows: WindowMm[]): MmRect | null {
  if (printSheetMode(raw) !== 'bleed') return null;
  return windowsBleedAreaMm(windows);
}

/**
 * The same rectangle in canvas pixels, from a stored layout (fraction windows
 * that already include their bleed), for the layout cards. Rounded the way
 * the engine rounds frames.
 */
export function printSheetAreaPx(raw: unknown, canvas: CanvasSize, windows: WindowFraction[]): PxRect | null {
  if (printSheetMode(raw) !== 'bleed' || !windows.length) return null;
  const rects = windows.map(w => ({
    x: Math.round(w.x * canvas.width), y: Math.round(w.y * canvas.height),
    width: Math.round(w.width * canvas.width), height: Math.round(w.height * canvas.height),
  }));
  const left = Math.min(...rects.map(r => r.x));
  const top = Math.min(...rects.map(r => r.y));
  const right = Math.max(...rects.map(r => r.x + r.width));
  const bottom = Math.max(...rects.map(r => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * On a see-through layout, the rectangle of the canvas the print file holds,
 * in the caller's canvas pixels: the bleed area on a Bleed area print, null
 * on a Whole canvas print (the file is the whole canvas). The previews draw
 * the product picture once more on top with this rectangle cut out, hiding
 * whatever the print file leaves out. `windows` may be fractions of the
 * canvas or already pixels of a canvas `sourceWidth` wide (the layout's own
 * size), as a layout stores either.
 */
export function seeThroughPrintBoxPx(
  raw: unknown, canvas: CanvasSize, windows: WindowFraction[], sourceWidth?: number,
): PxRect | null {
  if (!transparentBackground(raw) || printSheetMode(raw) !== 'bleed' || !windows.length) return null;
  const k = sourceWidth && sourceWidth > 0 ? canvas.width / sourceWidth : 1;
  const rects = windows.map(w => {
    const fraction = w.width <= 1 && w.height <= 1;
    return fraction
      ? { x: w.x * canvas.width, y: w.y * canvas.height, width: w.width * canvas.width, height: w.height * canvas.height }
      : { x: w.x * k, y: w.y * k, width: w.width * k, height: w.height * k };
  });
  const left = Math.max(0, Math.min(...rects.map(r => r.x)));
  const top = Math.max(0, Math.min(...rects.map(r => r.y)));
  const right = Math.min(canvas.width, Math.max(...rects.map(r => r.x + r.width)));
  const bottom = Math.min(canvas.height, Math.max(...rects.map(r => r.y + r.height)));
  if (right - left <= 0 || bottom - top <= 0) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// ── One print area's guide lines in the customer's editor ───────────────────
//
// A stored print area already includes its bleed (the ops editor grows the
// rectangle on save), so the photo fills it to the edge and that edge is
// where the print ends. What the customer keeps in view is that rectangle
// less the bleed: the strip is hidden under a frame, trimmed off, or wraps
// round the side of a canvas.

/** A print area as the customer's editor reads it: fractions of the canvas or, in an older layout, pixels. */
export interface GuideWindow extends WindowFraction {
  bleedMm?: number | string;
  borderRadiusMm?: number | string;
}

export interface WindowGuides {
  /** Where the print ends for this print area: the stored rectangle, bleed included. */
  print: PxRect;
  /** Its corner radius, as the photo is clipped and printed: the corner plus the bleed, so it stays concentric with the visible window. */
  printRadius: number;
  /** What stays in view: the print rectangle less its bleed on every side. */
  visible: PxRect;
  visibleRadius: number;
  /** Depth of the strip between the two; 0 when the print area has no bleed. */
  bleedPx: number;
}

/**
 * The two outlines the customer's editor draws for one print area, in canvas
 * pixels. A bleed too deep for its print area is ignored, the same rule as
 * `printAreaBoxMm`.
 */
export function windowGuidesPx(window: GuideWindow, canvas: CanvasSize, pxPerMm: number): WindowGuides {
  const fraction = window.width <= 1 && window.height <= 1;
  const print: PxRect = fraction
    ? { x: window.x * canvas.width, y: window.y * canvas.height, width: window.width * canvas.width, height: window.height * canvas.height }
    : { x: window.x, y: window.y, width: window.width, height: window.height };
  const scale = pxPerMm > 0 ? pxPerMm : 0;
  const radiusPx = Math.max(0, num(window.borderRadiusMm)) * scale;
  let bleedPx = Math.max(0, num(window.bleedMm)) * scale;
  if (print.width - 2 * bleedPx <= 0 || print.height - 2 * bleedPx <= 0) bleedPx = 0;
  const visible: PxRect = {
    x: print.x + bleedPx, y: print.y + bleedPx,
    width: print.width - 2 * bleedPx, height: print.height - 2 * bleedPx,
  };
  return {
    print,
    printRadius: Math.min(print.width / 2, print.height / 2, frameRadiusMm(window) * scale),
    visible,
    visibleRadius: Math.min(visible.width / 2, visible.height / 2, radiusPx),
    bleedPx,
  };
}

/** Pixels per millimetre of a layout canvas, as the print works it out
 *  (engine.py): from `widthMm`, else its `dpi`, else 300. */
export function canvasPxPerMm(
  canvas: { widthMm?: number | string; dpi?: number | string } | null | undefined, canvasW: number,
): number {
  const mm = num(canvas?.widthMm);
  return canvasW > 0 && mm > 0 ? canvasW / mm : (num(canvas?.dpi) || 300) / 25.4;
}

/** The sheet a layout definition prints on: its own, or its first side's
 *  (the same reading `getCanvasSpec` and `getFrames` make of the two shapes). */
export function printSheetOf(layoutDef: unknown): unknown {
  if (!layoutDef || typeof layoutDef !== 'object') return undefined;
  const def = layoutDef as { printSheet?: unknown; surfaces?: Array<{ printSheet?: unknown }> };
  return def.printSheet ?? def.surfaces?.[0]?.printSheet;
}

/**
 * One print area of a print that wraps (`bleedFill: 'blur'`): its saved frame
 * (`print`) and, inside it, the print area the photo is held to (`visible`).
 * Null on every other layout, and for a print area without a bleed: there the
 * photo is fitted to the saved frame, as it always was.
 *
 * Everything that sizes, crops, aligns, pans or measures a photo against its
 * print area asks here first and falls back to its own saved-frame sum, so
 * the editor agrees with the print, which takes the bleed off the frame in
 * the same way (`_composite_canvas` in engine.py).
 */
export function wrapGuidesPx(
  sheet: unknown,
  canvas: { widthMm?: number | string; dpi?: number | string } | null | undefined,
  window: GuideWindow,
  canvasW: number,
  canvasH: number,
): WindowGuides | null {
  if (!blurredBleed(sheet)) return null;
  const g = windowGuidesPx(window, { width: canvasW, height: canvasH }, canvasPxPerMm(canvas, canvasW));
  return g.bleedPx > 0 ? g : null;
}

// ── Window box: the size a layout template is keyed on ─────────────────────
//
// A template is bound to the box around a layout's photo windows as the
// layout stores them (each already grown by its bleed): the bleed area when
// there is a bleed, the print area when there is none. Two layouts share
// templates when that box is the same size to the millimetre, whatever the
// canvas around it. Twin of `services/print_sheet.py` (window_box_mm,
// print_area_box_mm, box_key), pinned by
// storage/parity-fixtures/template-window-box.json. The keys themselves are
// computed and compared on the server; the client needs the box to place a
// template's artwork on another canvas (layout-template.ts).

/** A stored window plus its bleed, as a layout definition carries it. */
export interface StoredWindow extends WindowFraction {
  bleedMm?: number | string;
}

export interface CanvasMm {
  widthMm?: number | string;
  heightMm?: number | string;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function frameRectsMm(canvas: CanvasMm, windows: StoredWindow[], insetBleed: boolean): Array<[number, number, number, number]> {
  const wMm = num(canvas.widthMm);
  const hMm = num(canvas.heightMm);
  if (wMm <= 0 || hMm <= 0) return [];
  const rects: Array<[number, number, number, number]> = [];
  for (const f of windows) {
    let left = num(f.x) * wMm;
    let top = num(f.y) * hMm;
    let width = num(f.width) * wMm;
    let height = num(f.height) * hMm;
    if (insetBleed) {
      const b = Math.max(0, num(f.bleedMm));
      if (b > 0 && width - 2 * b > 0 && height - 2 * b > 0) {
        left += b; top += b; width -= 2 * b; height -= 2 * b;
      }
    }
    // Clamped to the canvas, as the print is.
    const right = Math.min(wMm, left + width);
    const bottom = Math.min(hMm, top + height);
    left = Math.max(0, left);
    top = Math.max(0, top);
    if (right - left <= 0 || bottom - top <= 0) continue;
    rects.push([left, top, right, bottom]);
  }
  return rects;
}

function boxOf(rects: Array<[number, number, number, number]>): MmRect | null {
  if (!rects.length) return null;
  const left = Math.min(...rects.map(r => r[0]));
  const top = Math.min(...rects.map(r => r[1]));
  const right = Math.max(...rects.map(r => r[2]));
  const bottom = Math.max(...rects.map(r => r[3]));
  return { xMm: round2(left), yMm: round2(top), widthMm: round2(right - left), heightMm: round2(bottom - top) };
}

/** The box around the windows as stored (bleed included), in mm; null without windows or millimetres. */
export function windowBoxMm(canvas: CanvasMm, windows: StoredWindow[]): MmRect | null {
  return boxOf(frameRectsMm(canvas, windows, false));
}

/** The box around the visible windows (each inset by its bleed), in mm. */
export function printAreaBoxMm(canvas: CanvasMm, windows: StoredWindow[]): MmRect | null {
  return boxOf(frameRectsMm(canvas, windows, true));
}

/** `'117x168'`: a box's size rounded to the millimetre. */
export function boxKey(box: MmRect | null | undefined): string | null {
  if (!box) return null;
  return `${Math.round(num(box.widthMm))}x${Math.round(num(box.heightMm))}`;
}

/** Millimetres as the inches the ops team talks in: two decimals, trailing zeros dropped (`101.6` → `'4'`, `116.84` → `'4.6'`). */
export function inches(mm: number): string {
  return String(Math.round(mmToUnit(num(mm), 'in') * 100) / 100);
}

/** `'4 × 6 in'` for the ops pages, which call the windows "print areas". */
export function boxLabelIn(box: MmRect | null | undefined): string {
  if (!box) return 'no print areas';
  return `${inches(box.widthMm)} × ${inches(box.heightMm)} in`;
}
