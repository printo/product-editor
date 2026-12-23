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
// nothing outside the box can be missed. A click is judged on a pixel check (Fabric
// draws the object on a scratch surface); there the ring draws a solid band a little
// wider than its letters (hitBand), so a finger or a click between letters finds it.
// The ring is not cached: a cached picture would hold the letters, not the band.

import { FabricObject, type FabricObjectProps } from 'fabric';
import { CAP_HEIGHT } from './arc-text-fit';
import { arcLayout, clusterAdvances, ringLength, ringText, splitClusters, type ArcLayout, type ArcSpec } from './arc-text';

export interface ArcDrawing extends ArcSpec {
  color: string;
  /** The CSS font stack the letters are drawn in. */
  fontStack: string;
  canvasW: number;
  canvasH: number;
}

/** The selection line and dots (indigo-500, the editor's accent). */
const SELECTION_COLOUR = '#6366f1';

/** How far past the letters a click still counts, in font sizes, and never less than this many canvas px
 *  (a finger is much wider than a letter's stroke). */
const HIT_MARGIN = 0.4;
const HIT_MARGIN_MIN_PX = 30;

/** How far past the circle the object's box reaches, in font sizes. Fabric only runs its pixel check inside the box, so
 *  the hit band (letters plus margin) must fit in it: see hitBand. */
const REACH = 4;

let measuringContext: CanvasRenderingContext2D | null = null;
function measurer(): CanvasRenderingContext2D | null {
  if (!measuringContext && typeof document !== 'undefined') {
    measuringContext = document.createElement('canvas').getContext('2d'); // never attached to the page
  }
  return measuringContext;
}

/** A ring's text length at a font size of 1 px (advances plus the spacing, which scales
 *  with the size), measured at 100 px so the browser's rounding stays small. The length
 *  at any size is this times the size, which is what shrink-to-fit needs. */
export function measureRingUnit(text: string, fontStack: string, letterSpacing: number): number {
  const ctx = measurer();
  const REFERENCE = 100;
  const clusters = splitClusters(ringText(text));
  if (clusters.length === 0) return 0;
  const measure = (t: string) => {
    if (!ctx) return t.length * REFERENCE * 0.55;
    ctx.font = `${REFERENCE}px ${fontStack}`;
    ctx.fontKerning = 'normal';
    return ctx.measureText(t).width;
  };
  return ringLength(clusterAdvances(clusters, measure), letterSpacing * REFERENCE) / REFERENCE;
}

export class ArcTextObject extends FabricObject {
  static override type = 'ArcText';

  declare drawing: ArcDrawing;
  declare ringLayout: ArcLayout;

  constructor(drawing: ArcDrawing, options: Partial<FabricObjectProps> = {}) {
    super({
      originX: 'center', originY: 'center', objectCaching: false, perPixelTargetFind: true,
      // The box is the whole circle's square, which runs past the sheet, so its border is not drawn: drawBorders
      // below draws an outline along the letters instead (on the editing layer only, never in an export).
      hasControls: false, hasBorders: true, lockScalingX: true, lockScalingY: true, lockRotation: true,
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

  /**
   * The band a click counts on (object units): the middle of the letters' band, its width, and the angles
   * (radians, canvas axes) it runs between. Wider than the letters by a margin all round and longer than the text
   * by the same, because a letter's stroke is a few pixels wide and a finger is not: a click beside a letter or
   * between two letters found nothing. `zoom` is the canvas zoom, so the margin is never under HIT_MARGIN_MIN_PX
   * of screen.
   */
  hitBand(zoom: number): { radius: number; width: number; start: number; end: number; full: boolean; anticlockwise: boolean } {
    const { cx, cy, radiusPx, length, letters } = this.ringLayout;
    const { fontSize, reading } = this.drawing;
    const cap = CAP_HEIGHT * fontSize;
    const margin = Math.min(Math.max(HIT_MARGIN * fontSize, HIT_MARGIN_MIN_PX / Math.max(zoom, 0.05)), REACH * fontSize - cap - 1);
    const radius = radiusPx + (reading === 'cw' ? 1 : -1) * 0.5 * cap;
    const pad = (margin + fontSize * 0.6) / radiusPx;                      // past the middle of the end letters
    const full = length / radiusPx + 2 * pad >= 2 * Math.PI;
    const first = letters.length ? Math.atan2(letters[0].y - cy, letters[0].x - cx) : 0;
    const last = letters.length ? Math.atan2(letters[letters.length - 1].y - cy, letters[letters.length - 1].x - cx) : 0;
    const direction = reading === 'cw' ? 1 : -1;
    return { radius, width: cap + 2 * margin, start: first - direction * pad, end: last + direction * pad, full, anticlockwise: reading === 'ccw' };
  }

  /** Whether `ctx` is the canvas's scratch surface for working out what is under a click. */
  private isHitTest(ctx: CanvasRenderingContext2D): boolean {
    return (this.canvas as { pixelFindContext?: CanvasRenderingContext2D } | undefined)?.pixelFindContext === ctx;
  }

  /** The selection: a dashed line along the middle of the letters with a dot at each end. */
  override drawBorders(...args: Parameters<FabricObject['drawBorders']>): void {
    const [ctx, options] = args;
    const { letters, cx, cy, radiusPx } = this.ringLayout;
    const first = letters[0];
    const last = letters[letters.length - 1];
    if (!first || !last) return;
    const { fontSize, reading } = this.drawing;
    const mid = radiusPx + (reading === 'cw' ? 1 : -1) * 0.5 * CAP_HEIGHT * fontSize;
    const angleOf = (l: { x: number; y: number }) => Math.atan2(l.y - cy, l.x - cx);
    const zoom = options.scaleX || 1;                  // the canvas zoom: this context is in screen pixels
    ctx.save();
    ctx.scale(zoom, zoom);
    ctx.strokeStyle = SELECTION_COLOUR;
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 1.5 / zoom;
    ctx.setLineDash([5 / zoom, 4 / zoom]);
    ctx.beginPath();
    ctx.arc(0, 0, mid, angleOf(first), angleOf(last), reading === 'ccw');
    ctx.stroke();
    ctx.setLineDash([]);
    for (const l of [first, last]) {
      const a = angleOf(l);
      ctx.beginPath();
      ctx.arc(mid * Math.cos(a), mid * Math.sin(a), 4.5 / zoom, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  /** What Fabric reads to see whether a click is on the object: a solid band, not the letters. */
  private drawHitBand(ctx: CanvasRenderingContext2D): void {
    const band = this.hitBand(this.canvas?.getZoom() ?? 1);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = band.width;
    ctx.beginPath();
    if (band.full) ctx.arc(0, 0, band.radius, 0, 2 * Math.PI);
    else ctx.arc(0, 0, band.radius, band.start, band.end, band.anticlockwise);
    ctx.stroke();
  }

  override _render(ctx: CanvasRenderingContext2D): void {
    if (this.isHitTest(ctx)) {
      if (this.ringLayout.letters.length) this.drawHitBand(ctx);
      return;
    }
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
