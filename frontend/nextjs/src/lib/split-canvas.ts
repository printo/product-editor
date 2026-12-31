/**
 * A split canvas in the customer's editor. The server sends one print area and
 * `splitPanels`: where each panel's face is on the canvas (`from`) and where a
 * preview shows it, pushed apart (`to`), as fractions of the canvas. The sums
 * are services/split_canvas.py's; this only draws them.
 */
interface Share { x: number; y: number; width: number; height: number }
export interface SplitPanel { from: Share; to: Share }

/** The card picture of a split canvas: the panels as they will hang, on white. */
export function panelsApartDataUrl(source: HTMLCanvasElement, panels: SplitPanel[]): string {
  const { width: w, height: h } = source;
  const page = document.createElement('canvas');
  page.width = w;
  page.height = h;
  const ctx = page.getContext('2d');
  if (!ctx) return source.toDataURL('image/png');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  for (const { from, to } of panels) {
    ctx.drawImage(
      source,
      from.x * w, from.y * h, from.width * w, from.height * h,
      to.x * w, to.y * h, to.width * w, to.height * h,
    );
  }
  return page.toDataURL('image/png');
}

/** Where the panels divide, over the live canvas. Drawn on the context, so it
 *  is never an object a hand can pick up; the line keeps its width at any zoom. */
export function drawPanelLines(
  ctx: CanvasRenderingContext2D, viewport: readonly number[], panels: SplitPanel[], width: number, height: number,
): void {
  if (panels.length === 0) return;
  const zoom = viewport[0] || 1;
  ctx.save();
  ctx.transform(viewport[0], viewport[1], viewport[2], viewport[3], viewport[4], viewport[5]);
  for (const [colour, thickness, dash] of [['#ffffff', 4, []], ['#111827', 2, [8, 5]]] as const) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = thickness / zoom;
    ctx.setLineDash(dash.map(d => d / zoom));
    for (const { from } of panels) ctx.strokeRect(from.x * width, from.y * height, from.width * width, from.height * height);
  }
  ctx.restore();
}

/** A design saved before its layout became a split canvas can hold a photo for
 *  each panel: only the first print area is kept, which is all it takes now. */
export function withOnePrintArea<T extends { surfaces: Array<{ canvases?: Array<{ frames?: unknown[] }> }> }>(saved: T): T {
  return {
    ...saved,
    surfaces: saved.surfaces.map(s => ({
      ...s, canvases: (s.canvases ?? []).map(c => ({ ...c, frames: (c.frames ?? []).slice(0, 1) })),
    })),
  };
}
