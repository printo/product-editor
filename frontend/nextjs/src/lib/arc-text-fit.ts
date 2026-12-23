// Curved text: starting values, shrink to fit, the 9 pt floor and the check
// for two rings running into each other (docs/CURVED_TEXT_PRD.md D6, D7, D12,
// D13, D14, R11, R16, R20, R22). Pure: the browser's measuring comes in as a
// number (`unitLength`), so this runs under Jest with no canvas.

import type { ArcReading } from './arc-text';

/** Points to millimetres: 9 pt is the smallest letter that stays readable on a stamp (D3). */
export const MIN_POINTS = 9;
const MM_PER_POINT = 25.4 / 72;
const DEFAULT_DPI = 300;

/** Inter's capital height, as a share of the font size (the band a ring's letters fill). */
export const CAP_HEIGHT = 0.73;

export interface CanvasSize {
  width: number;
  height: number;
  widthMm?: number;
}

/** 9 pt in print pixels for this layout: from its millimetres when it has them,
 *  else from the DPI (300 when absent), as the PDF converts (`_points_per_px`). */
export function minFontPx(canvas: CanvasSize & { dpi?: number }): number {
  if (canvas.widthMm && canvas.widthMm > 0) return (MIN_POINTS * MM_PER_POINT * canvas.width) / canvas.widthMm;
  return (MIN_POINTS * (canvas.dpi || DEFAULT_DPI)) / 72;
}

export type CurvePreset = 'top' | 'bottom' | 'full';

export interface RingStart {
  radius: number;
  centerAngle: number;
  reading: ArcReading;
  fontSize: number;
}

/** Share of the shorter side the ring's baseline sits at, and the starting letter size (R16). */
const START_RADIUS_OF_SHORT_SIDE = 0.36;
const START_SIZE_OF_SHORT_SIDE = 0.085;

/**
 * Where a new ring starts: centred, fully inside the sheet, sized from the
 * SHORTER side. A bottom arc sits one capital height further out than a top
 * arc, so a top line and a bottom line share one band (D12). Full ring and top
 * arc are the same in the saved data (D13). `size` is for a ring that already
 * has a letter size (changing its preset).
 */
export function ringStart(preset: CurvePreset, canvas: CanvasSize, size?: number): RingStart {
  const short = Math.min(canvas.width, canvas.height);
  const fontSize = size ?? Math.max(1, Math.round(START_SIZE_OF_SHORT_SIDE * short));
  const baseline = START_RADIUS_OF_SHORT_SIDE * short + (preset === 'bottom' ? CAP_HEIGHT * fontSize : 0);
  const radius = Math.round((baseline / canvas.width) * 1000) / 10;
  return preset === 'bottom'
    ? { radius, centerAngle: 180, reading: 'ccw', fontSize }
    : { radius, centerAngle: 0, reading: 'cw', fontSize };
}

export interface FitInput {
  /** The size the customer chose, print px. */
  chosen: number;
  /** The ring's length at a font size of 1 px: advances plus the spacing, which scales with the size. */
  unitLength: number;
  radiusPx: number;
  /** 9 pt in print px for this layout. */
  minPx: number;
}

export interface Fit {
  /** The size to draw and save: the chosen size, or the largest whole size that fits the circle. */
  size: number;
  /** False when even the smallest allowed size (9 pt, or the chosen size when it is smaller) overflows. */
  fits: boolean;
}

/**
 * Long text shrinks to fit, never below 9 pt, and grows back up to the size
 * the customer chose when letters are deleted (D7, D14, R11). The size is a
 * whole number of print pixels, rounded DOWN: the print rounds the size it is
 * given, so a size that fits only before rounding would not fit in print.
 */
export function fitRing({ chosen, unitLength, radiusPx, minPx }: FitInput): Fit {
  const circle = 2 * Math.PI * radiusPx;
  const largest = unitLength > 0 ? Math.floor((circle / unitLength) * 0.999) : chosen;
  const floor = Math.min(chosen, Math.ceil(minPx));
  if (largest >= chosen) return { size: chosen, fits: true };
  if (largest >= floor) return { size: largest, fits: true };
  return { size: floor, fits: false };
}

/** The smallest radius (print px) at which a ring of this length still fits at this size. */
export function minRadiusPx(unitLength: number, size: number): number {
  return (unitLength * size) / (2 * Math.PI) / 0.999;
}

/** A ring's footprint for the collision check. */
export interface RingFootprint {
  cx: number;
  cy: number;
  radiusPx: number;
  centerAngle: number;
  reading: ArcReading;
  fontSize: number;
  /** Length of the text along the circle, px. */
  length: number;
}

/** The angle range a ring covers, degrees, as [start, end] with start < end. */
function angleRange(r: RingFootprint): [number, number] {
  const half = (r.length / r.radiusPx / 2) * (180 / Math.PI);
  return [r.centerAngle - half, r.centerAngle + half];
}

/** Whether two angle ranges overlap, compared round the circle (modulo 360),
 *  so a ring that crosses the top is judged rightly. */
function anglesOverlap(a: [number, number], b: [number, number]): boolean {
  if (a[1] - a[0] >= 360 || b[1] - b[0] >= 360) return true;
  const shifts = [-720, -360, 0, 360, 720];
  return shifts.some(s => a[0] < b[1] + s && b[0] + s < a[1]);
}

/** The radial band a ring's letters fill: outward from the baseline for a top
 *  arc (tops outward), inward for a bottom arc. */
function band(r: RingFootprint): [number, number] {
  const cap = CAP_HEIGHT * r.fontSize;
  return r.reading === 'cw' ? [r.radiusPx, r.radiusPx + cap] : [r.radiusPx - cap, r.radiusPx];
}

/** How near two centres must be, as a share of the shorter canvas side, to count as one circle. */
const SAME_CENTRE = 0.01;

/**
 * Whether two rings' letters run into each other (R22): rings on the same
 * circle (centres within a small distance), whose angle ranges overlap round
 * the circle AND whose letter bands overlap. A top and a bottom line that
 * share a band but stop short of each other do not collide; rings with
 * different centres are not judged in release 1. This only warns: the editor
 * never blocks a save for it (D13).
 */
export function ringsCollide(a: RingFootprint, b: RingFootprint, shortSide: number): boolean {
  if (Math.hypot(a.cx - b.cx, a.cy - b.cy) > SAME_CENTRE * shortSide) return false;
  const [a0, a1] = band(a);
  const [b0, b1] = band(b);
  if (!(a0 < b1 && b0 < a1)) return false;
  return anglesOverlap(angleRange(a), angleRange(b));
}

/** Pairs (by index) of rings that run into each other. */
export function collidingPairs(rings: readonly RingFootprint[], shortSide: number): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  rings.forEach((a, i) => rings.slice(i + 1).forEach((b, j) => {
    if (ringsCollide(a, b, shortSide)) pairs.push([i, i + 1 + j]);
  }));
  return pairs;
}

/** Whether this letter size is under 9 pt for the layout (R20): warn, never block. */
export function belowMinimum(fontSize: number, minPx: number): boolean {
  return fontSize + 1e-6 < minPx;
}
