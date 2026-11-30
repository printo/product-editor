import { FabricImage, Rect, Textbox } from 'fabric';
import type { FabricObject } from 'fabric';
import { getFrameFillBehavior } from './frame-display';
import { resolveCaptionBox, hasCaptionPlacement, type CaptionBoxOverrides } from '@/lib/caption-layout';

/**
 * Single source of truth for the "fill sides" background and per-frame caption,
 * shared by BOTH the interactive editor (FabricEditor.tsx) and the off-screen
 * thumbnail/preview renderer (fabric-renderer.ts). Keeping the drawing here is
 * what stops the two renderers from drifting apart — the exact bug that made
 * the blur show in the print/thumbnail but not in the live editor.
 *
 * Coordinates are whatever space the caller works in (fx/fy/fw/fh/fr already
 * resolved to that space); the helper is space-agnostic.
 */

export interface FrameFillState {
  fitMode: 'contain' | 'cover';
  fillStyle?: 'blur' | 'border';
  caption?: string;
  captionEnabled?: boolean;
  rotation?: number;
}

export interface FrameGeom {
  fx: number;
  fy: number;
  fw: number;
  fh: number;
  fr: number;
}

/**
 * The photo's ROTATED bounding box. A frame fits the box the rotated photo
 * actually occupies, not the raw pixel dimensions — at 344° a 1200×1600 photo
 * needs a 1595×1869 box, so fitting on 1200×1600 oversizes it by a third and
 * the corners get clipped away.
 */
export function rotatedBounds(imgW: number, imgH: number, rotationDeg: number) {
  const rad = ((rotationDeg || 0) * Math.PI) / 180;
  const sinA = Math.abs(Math.sin(rad));
  const cosA = Math.abs(Math.cos(rad));
  return {
    effW: imgW * cosA + imgH * sinA,
    effH: imgW * sinA + imgH * cosA,
  };
}

/**
 * The fit-mode scale multiplier a frame applies before the customer's own zoom.
 * Single source of truth: FabricEditor builds frame images, updates them in
 * place, AND inverts this on drag-release, and all three have to agree or the
 * photo changes size on its own between one interaction and the next.
 */
export function frameBaseScale(
  imgW: number, imgH: number, rotationDeg: number,
  frameW: number, frameH: number,
  fitMode: 'contain' | 'cover',
): number {
  const { effW, effH } = rotatedBounds(imgW, imgH, rotationDeg);
  const sX = frameW / effW;
  const sY = frameH / effH;
  return fitMode === 'contain' ? Math.min(sX, sY) : Math.max(sX, sY);
}

/**
 * On a see-through layout (printSheet.background 'transparent') no fill is
 * drawn behind a photo, as the print draws none (engine.py): the 'border'
 * fill is "white unless a colour was chosen", and the blur, which is on by
 * default, would print a solid rectangle behind a logo whose own background
 * is transparent. The Blur controls are hidden there too; a card keeps
 * whatever `fillStyle` it carries, it is just not used.
 */
export function fillStateFor<T extends FrameFillState>(fs: T, seeThrough: boolean): T {
  return seeThrough && fs.fillStyle ? { ...fs, fillStyle: undefined } : fs;
}

/**
 * Build the fill object that sits BEHIND a contain-mode frame photo, filling the
 * whitespace a contained photo leaves. Returns null when no fill applies (cover
 * mode, no style chosen, or the photo already fills the frame).
 *
 *  - 'border' → a solid paper-colour rounded rect
 *  - 'blur'   → the photo stretched to the frame and Gaussian-blurred
 */
export function buildFrameFill(
  fs: FrameFillState,
  geom: FrameGeom,
  imgW: number,
  imgH: number,
  imageEl: CanvasImageSource | null,
  paperColor: string | undefined,
): FabricObject | null {
  if (fs.fitMode !== 'contain' || !fs.fillStyle) return null;
  const { enabled, style } = getFrameFillBehavior(
    { fitMode: fs.fitMode, fillStyle: fs.fillStyle }, imgW, imgH, geom.fw, geom.fh,
  );
  if (!enabled) return null;

  const { fx, fy, fw, fh, fr } = geom;

  if (style === 'border') {
    return new Rect({
      left: fx + fw / 2, top: fy + fh / 2, width: fw, height: fh,
      originX: 'center', originY: 'center',
      fill: paperColor || '#ffffff',
      selectable: false, evented: false, rx: fr, ry: fr,
    });
  }

  // 'blur' — draw the photo stretched into a frame-sized off-screen canvas
  // (never attached to the document) and blur it. The blur image carries its
  // OWN frame-shaped clipPath in its own coordinate space.
  if (!imageEl) return null;

  // imageEl is the RAW source element — Fabric applies the sharp photo's
  // `angle` at render time without ever rotating the underlying pixels. Rotate
  // into an intermediate canvas first so the blurred fill stands the way the
  // photo on top does. Only to the nearest quarter turn: a photo turned to any
  // other angle has empty corners around it, and stretched over the frame
  // those left the frame's corners unfilled (engine.py does the same, see
  // _quarter_turned_fill_source).
  let blurSource: CanvasImageSource = imageEl;
  const rot = nearestQuarterTurn(fs.rotation || 0);
  if (rot !== 0) {
    const rad = (rot * Math.PI) / 180;
    const sinA = Math.abs(Math.sin(rad));
    const cosA = Math.abs(Math.cos(rad));
    const rotW = Math.max(1, Math.round(imgW * cosA + imgH * sinA));
    const rotH = Math.max(1, Math.round(imgW * sinA + imgH * cosA));
    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = rotW;
    rotCanvas.height = rotH;
    const rotCtx = rotCanvas.getContext('2d');
    if (rotCtx) {
      rotCtx.translate(rotW / 2, rotH / 2);
      rotCtx.rotate(rad);
      rotCtx.drawImage(imageEl, -imgW / 2, -imgH / 2, imgW, imgH);
      blurSource = rotCanvas;
    }
  }

  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = Math.max(1, Math.round(fw));
  blurCanvas.height = Math.max(1, Math.round(fh));
  const ctx = blurCanvas.getContext('2d');
  if (ctx) {
    if ('filter' in ctx) {
      ctx.filter = 'blur(18px)';
      ctx.drawImage(blurSource, 0, 0, blurCanvas.width, blurCanvas.height);
    } else {
      drawSoftened(ctx, blurSource, blurCanvas.width, blurCanvas.height);
    }
  }
  return new FabricImage(blurCanvas, {
    left: fx + fw / 2, top: fy + fh / 2,
    originX: 'center', originY: 'center',
    scaleX: fw / Math.max(1, blurCanvas.width),
    scaleY: fh / Math.max(1, blurCanvas.height),
    selectable: false, evented: false,
    clipPath: new Rect({
      left: 0, top: 0, width: blurCanvas.width, height: blurCanvas.height,
      originX: 'center', originY: 'center', rx: fr, ry: fr,
    }),
  });
}

/** The quarter turn (0, 90, 180, 270) nearest to an angle in degrees; a tie
 *  goes up. Twin of `_nearest_quarter_turn` in engine.py. */
export function nearestQuarterTurn(deg: number): number {
  return (((Math.floor(deg / 90 + 0.5) * 90) % 360) + 360) % 360;
}

/** The blur for a browser whose canvas has no `filter` (Safari, so every
 *  iPhone browser): there the assignment is ignored and the fill came out as
 *  a sharp, stretched copy of the photo. The picture is halved four times and
 *  doubled back, each step smoothed by the browser, which softens it about as
 *  much; one big shrink and stretch left a scalloped edge. */
function drawSoftened(ctx: CanvasRenderingContext2D, source: CanvasImageSource, w: number, h: number) {
  const scaled = (from: CanvasImageSource, step: number): HTMLCanvasElement | null => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w / 2 ** step));
    c.height = Math.max(1, Math.round(h / 2 ** step));
    const cctx = c.getContext('2d');
    if (!cctx) return null;
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(from, 0, 0, c.width, c.height);
    return c;
  };
  let current: CanvasImageSource = source;
  for (const step of [1, 2, 3, 4, 3, 2, 1]) {
    const next = scaled(current, step);
    if (!next) break;
    current = next;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(current, 0, 0, w, h);
}

/**
 * Build the caption Textbox that sits ABOVE the frame photo, or null. Callers
 * gate this on the per-template opt-in (`captionsAllowed`) — captions are OFF
 * by default so they never appear on a product they weren't designed for.
 */
export function buildFrameCaption(
  fs: FrameFillState,
  geom: FrameGeom,
  captionsAllowed: boolean,
  overrides?: CaptionBoxOverrides | null,
): FabricObject | null {
  const text = fs.caption?.trim();
  if (!captionsAllowed || !fs.captionEnabled || !text) return null;
  const { fx, fy, fw, fh } = geom;

  // Explicit ops-authored placement (free position anywhere on the page).
  if (hasCaptionPlacement(overrides)) {
    const c = resolveCaptionBox(fx, fy, fw, fh, overrides);
    return new Textbox(text, {
      left: c.x, top: c.y, originX: 'left', originY: 'top',
      fontSize: c.fontPx, fontFamily: 'Inter, Arial, sans-serif',
      fill: c.color, textAlign: c.align, width: c.w,
      editable: false, selectable: false, evented: false, backgroundColor: 'transparent',
    });
  }

  // Legacy bottom-centre placement — unchanged so existing templates render identically.
  return new Textbox(text, {
    left: fx + fw / 2, top: fy + fh - Math.max(24, fh * 0.08),
    originX: 'center', originY: 'center',
    fontSize: Math.max(14, fh * 0.04),
    fontFamily: 'Inter, Arial, sans-serif',
    fill: '#2a2a2a', textAlign: 'center', width: Math.max(80, fw * 0.8),
    editable: false, selectable: false, evented: false, backgroundColor: 'transparent',
  });
}
