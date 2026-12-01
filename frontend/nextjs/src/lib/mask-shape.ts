import { mmToUnit, type LengthUnit } from './units';

/**
 * A mask (frame picture) is stretched to fill its canvas in every preview and
 * the mock, so a picture of another shape reaches customers squashed or
 * stretched. This says so in the layout editor when the shapes differ.
 */

/** Shapes within 2% of each other count as the same (rounding in exports, a pixel of trim). */
export const MASK_SHAPE_TOLERANCE = 0.02;

function trim(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** "square", or the sides as "1 : 1.5" (shorter side 1), for a width and height. */
export function shapeLabel(width: number, height: number): string {
  const long = Math.max(width, height) / Math.min(width, height);
  if (Math.abs(long - 1) <= MASK_SHAPE_TOLERANCE) return 'square';
  return width < height ? `1 : ${trim(long)} (tall)` : `${trim(long)} : 1 (wide)`;
}

/** The warning to show, or null when the picture's shape matches the canvas (or a size is unknown). */
export function maskShapeWarning(
  pictureW: number,
  pictureH: number,
  canvasWidthMm: number,
  canvasHeightMm: number,
  unit: LengthUnit,
): string | null {
  if (!(pictureW > 0 && pictureH > 0 && canvasWidthMm > 0 && canvasHeightMm > 0)) return null;
  const picture = pictureW / pictureH;
  const canvas = canvasWidthMm / canvasHeightMm;
  if (Math.abs(picture / canvas - 1) <= MASK_SHAPE_TOLERANCE) return null;
  const size = `${trim(mmToUnit(canvasWidthMm, unit))} × ${trim(mmToUnit(canvasHeightMm, unit))} ${unit}`;
  return `This picture is ${shapeLabel(pictureW, pictureH)} but the canvas is ${size}, so customers will see it stretched. Upload a picture the same shape as the canvas, or change the canvas size.`;
}

/**
 * The scale that stretches a mask of `width` x `height` px over a canvas of
 * `canvasW` x `canvasH`: separately on each side, as the customer editor, the
 * thumbnail and the print draw it. Never one uniform scale.
 */
export function maskStretch(width: number, height: number, canvasW: number, canvasH: number): { scaleX: number; scaleY: number } {
  return { scaleX: canvasW / (width || 1), scaleY: canvasH / (height || 1) };
}
