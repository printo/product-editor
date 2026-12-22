// The editing environment of a layout's rings: its canvas, its 9 pt, and the
// browser's measuring in the ring font. The one place that joins the pure
// rules (arc-text-edit.ts) to the browser (arc-text-object.ts).

import { measureRingUnit } from './arc-text-object';
import type { EditEnv } from './arc-text-edit';
import { minFontPx } from './arc-text-fit';
import { ringFontStack } from './overlay-fonts';

interface LayoutCanvas { width?: number; height?: number; widthMm?: number; dpi?: number }

export function ringEditEnv(canvas: LayoutCanvas | null | undefined): EditEnv | null {
  const { width, height } = canvas ?? {};
  if (!canvas || !width || !height || width <= 0 || height <= 0) return null;
  return {
    canvas: { width, height, widthMm: canvas.widthMm },
    minPx: minFontPx({ width, height, widthMm: canvas.widthMm, dpi: canvas.dpi }),
    unitLength: o => measureRingUnit(o.text, ringFontStack(o.fontFamily), o.letterSpacing),
  };
}
