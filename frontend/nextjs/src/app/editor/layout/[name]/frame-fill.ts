import { FabricImage, Path, Rect, Textbox } from 'fabric';
import type { FabricObject } from 'fabric';
import { getFrameFillBehavior } from './frame-display';
import { resolveCaptionBox, hasCaptionPlacement, type CaptionBoxOverrides } from '@/lib/caption-layout';
import { blurRgba } from '@/lib/box-blur';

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

  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = Math.max(1, Math.round(fw));
  blurCanvas.height = Math.max(1, Math.round(fh));
  const ctx = blurCanvas.getContext('2d');
  if (ctx) paintBlurFill(ctx, blurCanvas.width, blurCanvas.height, imageEl, imgW, imgH, fs.rotation || 0, FILL_BLUR_PX);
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

/** The blur of the Fit fill, in pixels of the frame-sized canvas it is drawn on. */
const FILL_BLUR_PX = 18;

/**
 * The Blur Effect itself, painted over a `w` x `h` canvas: the photo stretched
 * across it and blurred by `blurPx`.
 *
 * imageEl is the RAW source element — Fabric applies the sharp photo's `angle`
 * at render time without ever rotating the underlying pixels. It is rotated
 * into an intermediate canvas first so the blurred fill stands the way the
 * photo on top does. Only to the nearest quarter turn: a photo turned to any
 * other angle has empty corners around it, and stretched over the frame those
 * left the frame's corners unfilled (engine.py does the same, see
 * _quarter_turned_fill_source).
 */
function paintBlurFill(
  ctx: CanvasRenderingContext2D, w: number, h: number,
  imageEl: CanvasImageSource, imgW: number, imgH: number, rotation: number, blurPx: number,
) {
  let blurSource: CanvasImageSource = imageEl;
  const rot = nearestQuarterTurn(rotation);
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
  if ('filter' in ctx) {
    ctx.save();
    ctx.filter = `blur(${blurPx}px)`;
    ctx.drawImage(blurSource, 0, 0, w, h);
    ctx.restore();
  } else {
    drawSoftened(ctx, blurSource, w, h);
  }
}

/**
 * One closed sub-path for a rectangle with rounded corners (a plain rectangle
 * when `r` is 0), as an SVG path string with a leading space. The paper
 * overlay punches one of these out for every print area, and the ring of a
 * print that wraps is two of them.
 */
export function roundedRectSubpath(fx: number, fy: number, fw: number, fh: number, fr: number): string {
  if (fr > 0) {
    // Punched-out rounded rect (A command for arcs)
    // Optimization: skip zero-length lines when fr is exactly half the width/height (circle)
    // Winding order: CCW (Top-Left -> Bottom-Left -> Bottom-Right -> Top-Right)
    const leftBar = fh - 2 * fr > 0.1 ? ` L ${fx} ${fy + fh - fr}` : '';
    const bottomBar = fw - 2 * fr > 0.1 ? ` L ${fx + fw - fr} ${fy + fh}` : '';
    const rightBar = fh - 2 * fr > 0.1 ? ` L ${fx + fw} ${fy + fr}` : '';

    return ` M ${fx + fr} ${fy} A ${fr} ${fr} 0 0 0 ${fx} ${fy + fr}${leftBar} A ${fr} ${fr} 0 0 0 ${fx + fr} ${fy + fh}${bottomBar} A ${fr} ${fr} 0 0 0 ${fx + fw} ${fy + fh - fr}${rightBar} A ${fr} ${fr} 0 0 0 ${fx + fw - fr} ${fy} Z`;
  }
  // Punched-out rect
  return ` M ${fx} ${fy} L ${fx} ${fy + fh} L ${fx + fw} ${fy + fh} L ${fx + fw} ${fy} Z`;
}

/** How a photo sits on the canvas, in the caller's space, as Fabric draws it. */
export interface PlacedPhoto {
  el: CanvasImageSource;
  imgW: number;
  imgH: number;
  /** Centre of the photo. */
  cx: number;
  cy: number;
  /** Caller pixels per image pixel. */
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
}

// A blur has no detail to keep, so the ring is drawn small and scaled up.
const WRAP_MAX_EDGE = 1400;
// The ring reaches this far under the photo's edge, so the two anti-aliased
// edges never leave a hairline of paper between them.
const WRAP_SEAM = 1;

/** The strength of the wrap's blur in the caller's pixels: the Blur Effect's
 *  print strength (3% of the short side, at least 8 print px). Twin of the
 *  radius in `_blurred_bleed` (engine.py). */
export function wrapBlurPx(outerW: number, outerH: number, printScale: number): number {
  const scale = printScale > 0 ? printScale : 1;
  return Math.max(8, Math.floor((Math.min(outerW, outerH) / scale) * 0.03)) * scale;
}

/**
 * The ring of a print that wraps (printSheet.bleedFill 'blur'): everything
 * between the print area and the edge of the saved frame, filled with the
 * print area mirrored at each edge and blurred. It sits BEHIND the photo and
 * its Fit fill, which the caller fits and clips to `face`; inside the print
 * area the ring is cut away, so an empty part of it still shows the paper.
 *
 * `outer` is the saved frame (print area plus bleed, with its corner), `face`
 * the print area inside it. `printScale` is the caller's pixels per print
 * pixel (1 in the live editor), for the blur's strength. Twin of
 * `_blurred_bleed` in engine.py.
 */
export function buildBleedWrap(
  fs: FrameFillState,
  outer: FrameGeom,
  face: FrameGeom,
  photo: PlacedPhoto,
  paperColor: string | undefined,
  printScale: number,
): FabricObject | null {
  if (!(outer.fw > face.fw) || !(outer.fh > face.fh) || face.fw <= 0 || face.fh <= 0) return null;

  const q = Math.min(1, WRAP_MAX_EDGE / Math.max(outer.fw, outer.fh));
  const W = Math.max(1, Math.round(outer.fw * q));
  const H = Math.max(1, Math.round(outer.fh * q));
  const faceW = Math.max(1, Math.round(face.fw * q));
  const faceH = Math.max(1, Math.round(face.fh * q));

  // 1. The print area as the customer framed it: its Fit fill, then the photo.
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = faceW;
  faceCanvas.height = faceH;
  const fctx = faceCanvas.getContext('2d');
  if (!fctx) return null;
  if (fs.fitMode === 'contain' && fs.fillStyle) {
    const { enabled, style } = getFrameFillBehavior(
      { fitMode: fs.fitMode, fillStyle: fs.fillStyle }, photo.imgW, photo.imgH, face.fw, face.fh,
    );
    if (enabled && style === 'border') {
      fctx.fillStyle = paperColor || '#ffffff';
      fctx.fillRect(0, 0, faceW, faceH);
    } else if (enabled) {
      paintBlurFill(fctx, faceW, faceH, photo.el, photo.imgW, photo.imgH, fs.rotation || 0, FILL_BLUR_PX * q);
    }
  }
  fctx.save();
  fctx.translate((photo.cx - face.fx) * q, (photo.cy - face.fy) * q);
  fctx.rotate(((photo.rotation || 0) * Math.PI) / 180);
  fctx.scale(photo.scale * q, photo.scale * q);
  fctx.drawImage(photo.el, -photo.imgW / 2, -photo.imgH / 2, photo.imgW, photo.imgH);
  fctx.restore();

  // 2. Grown by the bleed in the print's own steps (_blurred_bleed): the left
  //    and right strips are the print area's edge columns mirrored, then the
  //    top and bottom strips are the edge rows of that whole band mirrored,
  //    so each corner is mirrored both ways. A bleed deeper than the print
  //    area is stretched from all of it, as in the print.
  const bleedX = (W - faceW) / 2;
  const bleedY = (H - faceH) / 2;
  if (!(bleedX > 0) || !(bleedY > 0)) return null;
  const takeX = Math.min(bleedX, faceW);
  const takeY = Math.min(bleedY, faceH);
  const band = document.createElement('canvas');
  band.width = W;
  band.height = faceH;
  const core = document.createElement('canvas');
  core.width = W;
  core.height = H;
  const bctx = band.getContext('2d');
  const cctx = core.getContext('2d');
  if (!bctx || !cctx) return null;
  bctx.drawImage(faceCanvas, bleedX, 0);
  bctx.save();
  bctx.translate(bleedX, 0);
  bctx.scale(-bleedX / takeX, 1);
  bctx.drawImage(faceCanvas, 0, 0, takeX, faceH, 0, 0, takeX, faceH);
  bctx.restore();
  bctx.save();
  bctx.translate(bleedX + faceW, 0);
  bctx.scale(-bleedX / takeX, 1);
  bctx.drawImage(faceCanvas, faceW - takeX, 0, takeX, faceH, -takeX, 0, takeX, faceH);
  bctx.restore();
  cctx.drawImage(band, 0, bleedY);
  cctx.save();
  cctx.translate(0, bleedY);
  cctx.scale(1, -bleedY / takeY);
  cctx.drawImage(band, 0, 0, W, takeY, 0, 0, W, takeY);
  cctx.restore();
  cctx.save();
  cctx.translate(0, bleedY + faceH);
  cctx.scale(1, -bleedY / takeY);
  cctx.drawImage(band, 0, faceH - takeY, W, takeY, 0, -takeY, W, takeY);
  cctx.restore();

  //    With room round it for the blur to read: past the frame's own edge the
  //    edge pixel is repeated, as Pillow's blur does, so the two agree right
  //    up to the edge.
  const blurPx = wrapBlurPx(outer.fw, outer.fh, printScale) * q;
  const margin = Math.ceil(blurPx * 3);
  const pad = document.createElement('canvas');
  pad.width = W + 2 * margin;
  pad.height = H + 2 * margin;
  const pctx = pad.getContext('2d');
  if (!pctx) return null;
  pctx.drawImage(core, margin, margin);
  if (margin > 0) {
    pctx.drawImage(core, 0, 0, 1, H, 0, margin, margin, H);
    pctx.drawImage(core, W - 1, 0, 1, H, margin + W, margin, margin, H);
    pctx.drawImage(core, 0, 0, W, 1, margin, 0, W, margin);
    pctx.drawImage(core, 0, H - 1, W, 1, margin, margin + H, W, margin);
    pctx.drawImage(core, 0, 0, 1, 1, 0, 0, margin, margin);
    pctx.drawImage(core, W - 1, 0, 1, 1, margin + W, 0, margin, margin);
    pctx.drawImage(core, 0, H - 1, 1, 1, 0, margin + H, margin, margin);
    pctx.drawImage(core, W - 1, H - 1, 1, 1, margin + W, margin + H, margin, margin);
  }

  // 3. Blurred as a whole, then cut back to the frame.
  const soft = document.createElement('canvas');
  soft.width = pad.width;
  soft.height = pad.height;
  const sctx = soft.getContext('2d');
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d');
  if (!sctx || !octx) return null;
  if ('filter' in sctx) {
    sctx.filter = `blur(${blurPx}px)`;
    sctx.drawImage(pad, 0, 0);
  } else if (!blurWithoutFilter(sctx, pad, blurPx)) {
    drawSoftened(sctx, pad, pad.width, pad.height);
  }
  octx.drawImage(soft, -margin, -margin);
  // Only `out` is kept. Safari counts every canvas against one small budget
  // and frees it late, so the scratch ones are emptied now.
  for (const scratch of [faceCanvas, band, core, pad, soft]) {
    scratch.width = 0;
    scratch.height = 0;
  }

  // 4. Shown only in the ring: the frame's own shape with the print area cut
  //    out of it, as one even-odd path in the picture's own coordinates.
  const seam = WRAP_SEAM * q;
  const ring = roundedRectSubpath(-W / 2, -H / 2, W, H, Math.min(W / 2, H / 2, outer.fr * q)).trim()
    + roundedRectSubpath(
      -faceW / 2 + seam, -faceH / 2 + seam, Math.max(0, faceW - 2 * seam), Math.max(0, faceH - 2 * seam),
      Math.max(0, Math.min(faceW / 2, faceH / 2, face.fr * q) - seam),
    );
  return new FabricImage(out, {
    left: outer.fx + outer.fw / 2, top: outer.fy + outer.fh / 2,
    originX: 'center', originY: 'center',
    scaleX: outer.fw / W, scaleY: outer.fh / H,
    selectable: false, evented: false,
    clipPath: new Path(ring, { left: 0, top: 0, originX: 'center', originY: 'center', fillRule: 'evenodd', strokeWidth: 0 }),
  });
}

/** The quarter turn (0, 90, 180, 270) nearest to an angle in degrees; a tie
 *  goes up. Twin of `_nearest_quarter_turn` in engine.py. */
export function nearestQuarterTurn(deg: number): number {
  return (((Math.floor(deg / 90 + 0.5) * 90) % 360) + 360) % 360;
}

// Without canvas `filter` the ring is blurred in JavaScript on a picture
// shrunk until the blur is this many pixels wide.
const FALLBACK_BLUR_SIGMA = 4;

/**
 * The ring's blur for a browser whose canvas has no `filter` (Safari, so
 * every iPhone browser), at the strength asked for: `source` is shrunk in
 * halves until the blur is a few pixels, blurred there (lib/box-blur.ts) and
 * stretched back over `ctx`. A blurred picture stretches cleanly;
 * `drawSoftened` at this strength left a grid over the ring (seen in the iOS
 * simulator, 2026-12-05). False when the pixels cannot be read, and the
 * caller then softens the old way.
 */
function blurWithoutFilter(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement, blurPx: number): boolean {
  const w = source.width;
  const h = source.height;
  if (!(w > 0) || !(h > 0)) return false;
  const k = Math.min(1, FALLBACK_BLUR_SIGMA / Math.max(blurPx, FALLBACK_BLUR_SIGMA));
  const smallW = Math.max(1, Math.round(w * k));
  const smallH = Math.max(1, Math.round(h * k));
  const shrunk = (from: HTMLCanvasElement, tw: number, th: number): HTMLCanvasElement | null => {
    const c = document.createElement('canvas');
    c.width = tw;
    c.height = th;
    const cctx = c.getContext('2d');
    if (!cctx) return null;
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(from, 0, 0, tw, th);
    return c;
  };
  // In halves, so the small picture is an average of the big one and not a sample of it.
  let current = source;
  while (current.width > smallW * 2 || current.height > smallH * 2) {
    const next = shrunk(current, Math.max(smallW, Math.ceil(current.width / 2)), Math.max(smallH, Math.ceil(current.height / 2)));
    if (!next) return false;
    current = next;
  }
  const small = shrunk(current, smallW, smallH);
  const smallCtx = small?.getContext('2d');
  if (!small || !smallCtx) return false;
  try {
    const pixels = smallCtx.getImageData(0, 0, smallW, smallH);
    blurRgba(pixels.data, smallW, smallH, blurPx * (smallW / w));
    smallCtx.putImageData(pixels, 0, 0);
  } catch {
    return false;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, w, h);
  for (const scratch of [current, small]) {
    if (scratch !== source) {
      scratch.width = 0;
      scratch.height = 0;
    }
  }
  return true;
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
