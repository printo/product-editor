// What editing a ring does to it: the starting ring for a preset, and every
// change run through shrink-to-fit and the limits, so the editor never saves a
// ring the server would refuse (backend services/arc_text.py check_ring).
// Pure: the browser's measuring comes in as `unitLength`.

import { ringText, splitClusters } from './arc-text';
import { fitRing, minRadiusPx, ringStart, CAP_HEIGHT, type CanvasSize, type RingFootprint } from './arc-text-fit';
import type { ArcTextOverlay } from '@/app/editor/layout/[name]/types';

/** Limits (backend arc_text.py): PROVISIONAL until measured on the worker. */
export const MAX_RING_CHARS = 100;
/** Curved letters on one side, all rings together (backend MAX_RING_LETTERS_PER_SIDE). */
export const MAX_RING_LETTERS_PER_SIDE = 400;
const MAX_CENTRE_PCT = 1000;
export const MIN_LETTER_SPACING = -0.1;
export const MAX_LETTER_SPACING = 2;
export const MIN_RADIUS_PCT = 1;
/** A letter may be at most this share of the sheet's long side (backend MAX_RING_FONT_OF_LONG_SIDE). */
export const MAX_FONT_OF_LONG_SIDE = 0.5;
export const MAX_RADIUS_PCT = 300;
export const DEFAULT_RING_TEXT = 'CURVED TEXT';

export interface EditEnv {
  canvas: CanvasSize;
  /** 9 pt in print px for this layout. */
  minPx: number;
  /** Curved letters already on the side in OTHER rings, for the per-side cap. */
  lettersElsewhere?: number;
  /** The ring's length at a font size of 1 px, for this text, font and spacing. */
  unitLength: (o: Pick<ArcTextOverlay, 'text' | 'fontFamily' | 'letterSpacing'>) => number;
}

export type RingPosition = NonNullable<ArcTextOverlay['position']>;
export type RingShape = NonNullable<ArcTextOverlay['shape']>;

export type RingPatch = Partial<Pick<ArcTextOverlay, 'text' | 'radius' | 'centerAngle' | 'reading' | 'letterSpacing' | 'fontFamily' | 'color' | 'x' | 'y' | 'position' | 'shape'>> & {
  /** The size the customer chose (the size box). */
  chosenFontSize?: number;
};

export interface EditResult {
  overlay: ArcTextOverlay;
  /** False when the change was not taken (the text no longer fits the circle at 9 pt). */
  accepted: boolean;
  /** Why not, in words for the customer. */
  reason?: string;
  /** Said to the customer although the change was taken (letters left out). */
  notice?: string;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** An angle in degrees, wrapped into -179..180 (the print takes up to 720, so nothing is refused for this). */
const wrapAngle = (a: number) => { const w = ((a % 360) + 360) % 360; return w > 180 ? w - 360 : w; };
const round1 = (v: number) => Math.round(v * 10) / 10;
/** A full circle fills this share of the circumference: the print measures with HarfBuzz and the browser with its
 *  own text engine, and the print refuses a ring over 1.005 of the circle, so the margin is about 2%. */
const FILL_OF_CIRCLE = 0.985;

/** The letter spacing that spreads `letters` letters evenly round a circle of `radiusPx`: the gap after the
 *  last letter is the same as between the others. `unitAtZero` is the text's length at size 1, no spacing. */
function spreadSpacing(unitAtZero: number, size: number, letters: number, radiusPx: number): number {
  if (letters < 1 || size <= 0) return 0;
  return clamp((FILL_OF_CIRCLE * 2 * Math.PI * radiusPx - unitAtZero * size) / (letters * size), 0, MAX_LETTER_SPACING);
}
const oneLine = (t: string) => t.replace(/[\r\n\t]+/g, ' ').slice(0, MAX_RING_CHARS);
/** Latin only in release 1 (D1): letters, digits, punctuation, symbols and the marks on them. A script that
 *  needs shaping (Hindi, Tamil, ...) is refused by the print, so it is left out here, with a note. */
const NOT_LATIN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/gu;
/** The blocks the print says need a shaping engine (backend text_coverage.py `_SHAPED_BLOCKS`). Unicode
 *  files a few of their marks as Common or Inherited (the Devanagari danda, Arabic punctuation), which
 *  the script test alone would keep, and the print refuses a ring that holds one. Keep in step with it. */
const SHAPED_BLOCKS = /[\u0590-\u0DFF\u0E00-\u0FFF\u1000-\u109F\u1780-\u17FF\uA8E0-\uA8FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g;
export const LATIN_ONLY = 'Curved text is only available in English letters for now. Other letters were left out.';
export const SIDE_FULL = 'This side already holds as many curved letters as it can print. Use fewer letters.';

/** How many letters a ring would print (what the print counts: a letter with its accents is one). */
export const ringLetters = (text: string) => splitClusters(ringText(text)).length;

export const NO_MORE_LETTERS = 'The text is as long as the circle allows at this size. Make the ring bigger, or use fewer letters.';

/**
 * Apply a change to a ring: shrink to fit (D7), never below 9 pt, growing
 * back up to the chosen size when letters are deleted (D14). Past the floor a
 * longer text is not taken, and a smaller radius stops where the text still
 * fits (R11).
 */
export function editRing(current: ArcTextOverlay, patch: RingPatch, env: EditEnv): EditResult {
  const next: ArcTextOverlay = { ...current, ...patch };
  const latin = oneLine(next.text).replace(NOT_LATIN, '').replace(SHAPED_BLOCKS, '');
  const leftOut = latin !== oneLine(next.text);
  next.text = latin;
  next.x = clamp(Number.isFinite(next.x) ? next.x : current.x, -MAX_CENTRE_PCT, MAX_CENTRE_PCT);
  next.y = clamp(Number.isFinite(next.y) ? next.y : current.y, -MAX_CENTRE_PCT, MAX_CENTRE_PCT);
  // The slider keeps it to -180..180; the print allows more, so anything else is wrapped round, not refused.
  next.centerAngle = Number.isFinite(next.centerAngle) ? wrapAngle(next.centerAngle) : current.centerAngle;
  if (ringLetters(next.text) + (env.lettersElsewhere ?? 0) > MAX_RING_LETTERS_PER_SIDE) {
    return { overlay: current, accepted: false, reason: SIDE_FULL };
  }
  next.letterSpacing = clamp(Number.isFinite(next.letterSpacing) ? next.letterSpacing : 0, MIN_LETTER_SPACING, MAX_LETTER_SPACING);
  next.radius = round1(clamp(Number.isFinite(next.radius) ? next.radius : current.radius, MIN_RADIUS_PCT, MAX_RADIUS_PCT));
  const biggest = Math.max(1, Math.floor(MAX_FONT_OF_LONG_SIDE * Math.max(env.canvas.width, env.canvas.height)));
  const chosen = Math.min(biggest, Math.max(1, Math.round(patch.chosenFontSize ?? current.chosenFontSize ?? current.fontSize)));

  // Moving the spacing slider takes over from a full circle's even spread.
  if (patch.letterSpacing !== undefined && patch.shape === undefined) next.shape = 'arc';
  let spreadSize: number | null = null;
  if (next.shape === 'full') {
    const unitAtZero = env.unitLength({ ...next, letterSpacing: 0 });
    const radiusPx = (next.radius / 100) * env.canvas.width;
    spreadSize = fitRing({ chosen, unitLength: unitAtZero, radiusPx, minPx: env.minPx }).size;
    next.letterSpacing = spreadSpacing(unitAtZero, spreadSize, ringLetters(next.text), radiusPx);
  }

  const unit = env.unitLength(next);
  const widthPx = env.canvas.width;
  let fit = fitRing({ chosen, unitLength: unit, radiusPx: (next.radius / 100) * widthPx, minPx: env.minPx });

  if (!fit.fits) {
    if (patch.radius !== undefined && patch.text === undefined && patch.letterSpacing === undefined && patch.fontFamily === undefined && patch.chosenFontSize === undefined) {
      // The radius slider stops where the text still fits at the floor size.
      next.radius = round1(Math.min(MAX_RADIUS_PCT, (minRadiusPx(unit, fit.size) / widthPx) * 100 + 0.1));
      fit = fitRing({ chosen, unitLength: unit, radiusPx: (next.radius / 100) * widthPx, minPx: env.minPx });
    }
    if (!fit.fits) return { overlay: current, accepted: false, reason: NO_MORE_LETTERS };
  }
  if (spreadSize !== null && fit.fits && fit.size > spreadSize) fit = { ...fit, size: spreadSize };   // the spread was worked out at this size
  // The print refuses a ring whose radius is under its letter size (a ring too small for its letters).
  const radiusFloor = round1(((fit.size / widthPx) * 100) + 0.1);
  if (next.radius < radiusFloor) next.radius = radiusFloor;

  return { overlay: { ...next, fontSize: fit.size, chosenFontSize: chosen }, accepted: true, ...(leftOut ? { notice: LATIN_ONLY } : {}) };
}

/** Where a ring's letters sit against the circle line: Outside stands them on the line facing out, Middle
 *  puts the line through them, Inside hangs them under it facing the centre. */
export const positionOf = (o: Pick<ArcTextOverlay, 'position' | 'reading'>): RingPosition =>
  o.position ?? (o.reading === 'ccw' ? 'inside' : 'outside');

/** What choosing a position changes: the direction, the radius (the line itself stays where it is) and, when the
 *  letters turn to face the other way, which side of the circle they sit on, so Inside is upright at the bottom. */
export function positionPatch(position: RingPosition, o: ArcTextOverlay, canvas: CanvasSize): RingPatch {
  const cap = CAP_HEIGHT * o.fontSize;
  const linePx = (o.radius / 100) * canvas.width + (positionOf(o) === 'middle' ? cap / 2 : 0);
  const baselinePx = linePx - (position === 'middle' ? cap / 2 : 0);
  const reading = position === 'inside' ? 'ccw' : 'cw';
  return {
    position, reading, radius: round1((baselinePx / canvas.width) * 100),
    ...(reading !== o.reading ? { centerAngle: wrapAngle(o.centerAngle + 180) } : {}),
  };
}

/** Whether another ring fits on a side that already holds `lettersElsewhere` curved letters. */
export const sideHasRoom = (lettersElsewhere: number) => lettersElsewhere + ringLetters(DEFAULT_RING_TEXT) <= MAX_RING_LETTERS_PER_SIDE;

/** A new ring: along the top, outside the line, centred, fully inside the sheet and shrunk to fit. */
export function newRing(fontFamily: string, id: ArcTextOverlay['id'], env: EditEnv): ArcTextOverlay {
  const start = ringStart(env.canvas);
  const base: ArcTextOverlay = {
    id, text: DEFAULT_RING_TEXT, x: 50, y: 50, letterSpacing: 0, color: '#000000', fontFamily,
    radius: start.radius, centerAngle: start.centerAngle, reading: start.reading,
    fontSize: start.fontSize, chosenFontSize: start.fontSize,
  };
  return editRing(base, {}, env).overlay;
}

/** What the collision check needs of a ring. */
export function ringFootprint(o: ArcTextOverlay, env: EditEnv): RingFootprint {
  return {
    cx: (o.x / 100) * env.canvas.width, cy: (o.y / 100) * env.canvas.height,
    radiusPx: (o.radius / 100) * env.canvas.width, centerAngle: o.centerAngle, reading: o.reading,
    fontSize: o.fontSize, length: env.unitLength(o) * o.fontSize,
  };
}

/** Its band's width in px, for the message. */
export const bandWidthPx = (fontSize: number) => CAP_HEIGHT * fontSize;
