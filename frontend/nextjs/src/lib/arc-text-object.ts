// A ring of letters as ONE Fabric object (docs/CURVED_TEXT_PRD.md 6.2).
//
// Drawn letter by letter from the placement rule in lib/arc-text.ts, so the
// editor, the thumbnail, the raster print and the PDF put every letter in the
// same place. Not Fabric's own text-on-a-path: that attaches a pair's kern to
// the later letter (up to 3.6 px off the print) and, as a FabricText subclass,
// would rest on private members (_measureLine, __charBounds). A plain
// FabricObject with its own _render uses only what Fabric documents for custom
// objects.
//
// The object's origin is the circle's centre and its box is the whole circle
// plus a margin for the letters, so nothing is clipped by the object cache and
// nothing outside the box can be missed. A click selects only on a letter
// (perPixelTargetFind): the box itself is a large square.

import { FabricObject, type FabricObjectProps } from 'fabric';
import { arcLayout, type ArcLayout, type ArcSpec } from './arc-text';

export interface ArcDrawing extends ArcSpec {
  color: string;
  /** The CSS font stack the letters are drawn in. */
  fontStack: string;
  canvasW: number;
  canvasH: number;
}

/** How far past the circle the letters may reach, in font sizes. */
const REACH = 1.4;

let measuringContext: CanvasRenderingContext2D | null = null;
function measurer(): CanvasRenderingContext2D | null {
  if (!measuringContext && typeof document !== 'undefined') {
    measuringContext = document.createElement('canvas').getContext('2d'); // never attached to the page
  }
  return measuringContext;
}

export class ArcTextObject extends FabricObject {
  static override type = 'ArcText';

  declare drawing: ArcDrawing;
  declare ringLayout: ArcLayout;

  constructor(drawing: ArcDrawing, options: Partial<FabricObjectProps> = {}) {
    super({
      originX: 'center', originY: 'center', objectCaching: true, perPixelTargetFind: true,
      hasControls: false, lockScalingX: true, lockScalingY: true, lockRotation: true,
      ...options,
    });
    this.setDrawing(drawing);
  }

  /** Lay the ring out again for a changed spec, font or canvas. */
  setDrawing(drawing: ArcDrawing): void {
    this.drawing = drawing;
    const ctx = measurer();
    const font = `${drawing.fontSize}px ${drawing.fontStack}`;
    this.ringLayout = arcLayout(drawing, drawing.canvasW, drawing.canvasH, text => {
      if (!ctx) return text.length * drawing.fontSize * 0.55;
      ctx.font = font;
      ctx.fontKerning = 'normal';
      return ctx.measureText(text).width;
    });
    const side = 2 * (this.ringLayout.radiusPx + REACH * drawing.fontSize);
    this.set({
      width: side, height: side, scaleX: 1, scaleY: 1, angle: 0,
      left: this.ringLayout.cx, top: this.ringLayout.cy,
    });
    this.setCoords();
    this.dirty = true;
  }

  override _render(ctx: CanvasRenderingContext2D): void {
    const { fontSize, fontStack, color } = this.drawing;
    const { cx, cy, letters } = this.ringLayout;
    ctx.font = `${fontSize}px ${fontStack}`;
    ctx.fontKerning = 'normal';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = color || '#000000';
    for (const letter of letters) {
      if (!letter.cluster.trim()) continue;
      ctx.save();
      ctx.translate(letter.x - cx, letter.y - cy); // the object's origin is the circle's centre
      ctx.rotate((letter.turn * Math.PI) / 180);
      ctx.fillText(letter.cluster, -letter.advance / 2, 0);
      ctx.restore();
    }
  }
}
