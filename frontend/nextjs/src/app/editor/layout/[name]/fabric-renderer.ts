import { frameRadiusMm } from '@/lib/frame-corner';
import { Canvas, Rect, FabricImage, Textbox, FabricText, Path } from 'fabric';
import { resolveMaskSlots } from '@/lib/mask-slots';
import { canvasPxPerMm, seeThroughPrintBoxPx, transparentBackground, windowGuidesPx, wrapGuidesPx } from '@/lib/print-sheet';
import { panelsApartDataUrl, type SplitPanel } from '@/lib/split-canvas';
import type { CanvasItem } from './types';
import { createShapeFromOverlay, updateRelativeClipPath, changeDpiDataUrl } from '@/lib/fabric-utils';
import { buildBleedWrap, buildFrameFill, fillStateFor } from './frame-fill';
import { ArcTextObject } from '@/lib/arc-text-object';
import { canvasText, loadOverlayFonts, loadRingFonts, overlayFontStack, ringFontStack } from '@/lib/overlay-fonts';
import { textBoxWidthPx, textOriginX } from '@/lib/overlay-text';
import { ownIconUrl } from '@/lib/icon-source';
import { makeBleedCut, makeCutAwayShade } from './frame-cut-shade';

let picaInstance: any = null;

/** Ceiling on a single pica resize before we give up and use native scaling. */
const PICA_RESIZE_TIMEOUT_MS = 20_000;

/**
 * Reject if `p` has not settled within `ms`.
 *
 * Necessary because a promise that never settles cannot be caught: `await`
 * simply parks forever and every enclosing try/catch is bypassed. That is not
 * hypothetical here — see resizeImageWithPica below.
 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

/**
 * Resizes an image using Pica for high quality.
 *
 * Web workers are DISABLED deliberately. Pica's default feature set includes
 * 'ww', which builds a worker from an inline payload — and Turbopack (pica is
 * in transpilePackages) rewrites that payload with references to
 * `__turbopack_context__`, which does not exist in worker scope. Every worker
 * therefore died on spawn with:
 *
 *   Uncaught ReferenceError: __turbopack_context__ is not defined
 *
 * pica had already posted the work to them, so `resize()` never resolved AND
 * never rejected. The export path awaited it forever: the Download button span
 * indefinitely with no error, on every photo large enough to need downscaling
 * (isExport && finalScale < 0.9). Thumbnails were unaffected because that
 * branch is export-only, which is why previews looked fine.
 *
 * Resizing on the main thread costs a few hundred ms for a 12 MP source and
 * actually completes. The timeout below is belt-and-braces: any future stall
 * falls back to native canvas scaling instead of hanging the download.
 */
async function resizeImageWithPica(img: HTMLImageElement, width: number, height: number): Promise<HTMLCanvasElement> {
  if (!picaInstance) {
    const pica = (await import('pica')).default;
    picaInstance = pica({ features: ['js', 'wasm'] });
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round(height);
  await withTimeout(
    picaInstance.resize(img, canvas, {
      unsharpAmount: 80,
      unsharpRadius: 0.6,
      unsharpThreshold: 2,
    }),
    PICA_RESIZE_TIMEOUT_MS,
    'pica resize',
  );
  return canvas;
}

/**
 * Gets the best crop for an image using smartcrop.js.
 *
 * @param cacheKey  Optional stable identifier (e.g. `${fileId}:${w}x${h}:${rotation}`).
 *                  When provided, results are stored in IndexedDB + an in-memory
 *                  memo so repeat calls on the same image at the same params
 *                  skip the (50–200 ms per 12 MP) pixel scan.
 */
export async function getSmartCrop(
  img: HTMLImageElement | HTMLCanvasElement,
  width: number,
  height: number,
  cacheKey?: string,
) {
  if (cacheKey) {
    const { getCachedCrop, setCachedCrop } = await import('@/lib/file-store');
    const hit = await getCachedCrop(cacheKey);
    if (hit) return hit;
    try {
      const smartcrop = (await import('smartcrop')).default;
      const result = await smartcrop.crop(img, { width, height });
      await setCachedCrop(cacheKey, result.topCrop);
      return result.topCrop;
    } catch {
      return null;
    }
  }
  try {
    const smartcrop = (await import('smartcrop')).default;
    const result = await smartcrop.crop(img, { width, height });
    return result.topCrop;
  } catch {
    return null;
  }
}

/**
 * Calculates the offset required to center the best crop area in the frame.
 *
 * @param cacheKey  Forwarded to `getSmartCrop`; supply when the caller has a
 *                  stable file identifier (FrameState.fileId works well).
 */
export async function calculateSmartCropOffsets(
  img: HTMLImageElement | HTMLCanvasElement,
  frameW: number,
  frameH: number,
  rotation: number = 0,
  cacheKey?: string,
): Promise<{ x: number; y: number }> {
  const imgW = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  const imgH = img instanceof HTMLImageElement ? img.naturalHeight : img.height;

  const crop = await getSmartCrop(img, frameW, frameH, cacheKey);
  if (!crop) return { x: 0, y: 0 };

  const cropCenterX = crop.x + crop.width / 2;
  const cropCenterY = crop.y + crop.height / 2;

  const localDX = cropCenterX - imgW / 2;
  const localDY = cropCenterY - imgH / 2;

  const rad = (rotation * Math.PI) / 180;
  const sinA = Math.abs(Math.sin(rad));
  const cosA = Math.abs(Math.cos(rad));
  const canvasDX = localDX * Math.cos(rad) - localDY * Math.sin(rad);
  const canvasDY = localDX * Math.sin(rad) + localDY * Math.cos(rad);

  // Convert from image-pixel space to base-canvas space.
  // The renderer applies offsets as `offset * multiplier` alongside positions
  // computed using baseScale (cover: Math.max, contain: Math.min).  Without
  // this scaling the crop offset is orders of magnitude too large/small and the
  // image jumps to the edge of the frame instead of centering on the subject.
  const effW = imgW * cosA + imgH * sinA;
  const effH = imgW * sinA + imgH * cosA;
  const baseScale = Math.max(frameW / effW, frameH / effH); // cover scale

  const rawX = -canvasDX * baseScale;
  const rawY = -canvasDY * baseScale;

  // Clamp the offset to the frame's actual pan room. In cover mode, only the
  // dimension that overflows after baseScale has pan room; the other dimension
  // matches the frame exactly. Smartcrop doesn't know about frame geometry —
  // it just centers on its detected subject. If the subject sits off-axis on
  // the dimension that has zero pan room, the raw offset would push the image
  // past the frame edge and expose white. Clamping leaves the cover invariant
  // intact: image always fully covers the frame, smartcrop only steers within
  // whatever overflow exists.
  const maxOffsetX = Math.max(0, (effW * baseScale - frameW) / 2);
  const maxOffsetY = Math.max(0, (effH * baseScale - frameH) / 2);

  return {
    x: Math.max(-maxOffsetX, Math.min(maxOffsetX, rawX)),
    y: Math.max(-maxOffsetY, Math.min(maxOffsetY, rawY)),
  };
}

// ─── Fabric-based canvas rendering ───────────────────────────────────────────

export interface RenderCanvasOptions {
  excludeFrameIdx?: number | null;
  isExport?: boolean;
  includeMask?: boolean;
  layoutOverride?: any;
  thumbnail?: boolean; // New option for low-res previews
}

/** Long side of a vector design's card picture, above print size when the canvas is smaller. */
const VECTOR_CARD_PX = 1200;

export async function renderCanvas(
  canvasItem: CanvasItem,
  layoutDef: any,
  getFileUrlFn: (file: File) => string,
  options: RenderCanvasOptions = {},
): Promise<string> {
  const { excludeFrameIdx = null, isExport = false, includeMask = true, layoutOverride, thumbnail = false } = options;
  const usedLayout = layoutOverride || layoutDef;
  if (!usedLayout) return '';

  // Auto-detect resolution based on screen DPI for sharpness.
  // We use devicePixelRatio to ensure Retina/High-DPI screens stay sharp.
  // For high-volume batches, we still cap it to avoid memory exhaustion.
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  const thumbnailMultiplier = Math.min(dpr * 0.25, 0.75); // Range: 0.25x (Standard) to 0.75x (Retina)
  // A vector design (a stamp) is a tiny canvas: a quarter of it is a few hundred
  // pixels, which the card stretches into a blur. It has one card a side, so
  // it can afford a sharp one, drawn above print size when the canvas is smaller.
  const longSide = Math.max(usedLayout.canvas?.width || 0, usedLayout.canvas?.height || 0);
  const floor = usedLayout.vectorOutput && longSide ? VECTOR_CARD_PX / longSide : 0;
  const multiplier = thumbnail ? Math.max(thumbnailMultiplier, floor) : 1;
  const canvasW = Math.round((usedLayout.canvas?.width || usedLayout.surfaces?.[0]?.canvas?.width || 1200) * multiplier);
  const canvasH = Math.round((usedLayout.canvas?.height || usedLayout.surfaces?.[0]?.canvas?.height || 1800) * multiplier);

  const frames = (usedLayout.canvas?.width ? usedLayout.frames : usedLayout.surfaces?.[0]?.frames) || 
               (usedLayout.frames?.length > 0 ? usedLayout.frames : [{ x: 0, y: 0, width: canvasW / multiplier, height: canvasH / multiplier }]);

  // A product printed straight onto its material (printSheet.background
  // 'transparent'). An isExport render (the print-sheet imposition) follows
  // the same rule as the print: no background or paper colour and no fill,
  // on a see-through canvas, and never the product picture.
  const sheetRaw = usedLayout.printSheet ?? usedLayout.surfaces?.[0]?.printSheet;
  const seeThrough = transparentBackground(sheetRaw);
  const seeThroughBox = seeThrough && !isExport
    ? seeThroughPrintBoxPx(sheetRaw, { width: canvasW, height: canvasH }, frames, canvasW / multiplier)
    : null;

  // A vector design's card shows what its PDF prints, the items in their own
  // colours, on the product picture: never the background or paper colour,
  // which the PDF does not carry, nor outlines or labels.
  const printOnly = thumbnail && Boolean(usedLayout.vectorOutput);
  const paperColor = printOnly ? '#ffffff' : canvasItem.paperColor || '#ffffff';

  // Create an off-screen Fabric canvas
  const canvasEl = document.createElement('canvas');
  canvasEl.width = canvasW;
  canvasEl.height = canvasH;
  const fabricCanvas = new Canvas(canvasEl, {
    width: canvasW,
    height: canvasH,
    backgroundColor: seeThrough ? (isExport ? 'transparent' : '#ffffff') : ((!printOnly && canvasItem.bgColor) || '#ffffff'),
    renderOnAddRemove: false, // batch — we render once at the end
  });

  try {
  // A see-through layout: the product picture is the bottom layer and shows
  // wherever the customer placed nothing, as the mock draws it (engine.py
  // _mock_image). The background and paper colours are not drawn.
  const { frameMaskUrl, artworkMaskUrl } = resolveMaskSlots(usedLayout);
  const addMask = async (src: string, cutOut?: { x: number; y: number; width: number; height: number } | null) => {
    try {
      const maskImg = await FabricImage.fromURL(src, { crossOrigin: 'anonymous' });
      maskImg.set({
        left: 0,
        top: 0,
        originX: 'left',
        originY: 'top',
        scaleX: canvasW / maskImg.width!,
        scaleY: canvasH / maskImg.height!,
        selectable: false,
        evented: false,
      });
      if (cutOut) {
        maskImg.clipPath = new Rect({
          left: cutOut.x, top: cutOut.y, width: cutOut.width, height: cutOut.height,
          originX: 'left', originY: 'top', absolutePositioned: true, inverted: true,
        });
      }
      fabricCanvas.add(maskImg);
    } catch { /* ignore failed mask */ }
  };
  if (seeThrough && frameMaskUrl && includeMask && !isExport) await addMask(frameMaskUrl);

  // Pre-compute frame rects once — reused by the image loop, paper mask, outline loop, and label loop
  const pxPerMm = (canvasW / multiplier) / (usedLayout.canvas?.widthMm || 1);
  type FrameRect = { fx: number; fy: number; fw: number; fh: number; fr: number };
  const frameRects: FrameRect[] = frames.map((frameSpec: any) => {
    const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
    const fx: number = (isPercent ? frameSpec.x * (canvasW / multiplier) : frameSpec.x) * multiplier;
    const fy: number = (isPercent ? frameSpec.y * (canvasH / multiplier) : frameSpec.y) * multiplier;
    const fw: number = (isPercent ? frameSpec.width * (canvasW / multiplier) : frameSpec.width) * multiplier;
    const fh: number = (isPercent ? frameSpec.height * (canvasH / multiplier) : frameSpec.height) * multiplier;
    const fr: number = Math.min(fw / 2, fh / 2, frameRadiusMm(frameSpec) * pxPerMm * multiplier);
    return { fx, fy, fw, fh, fr };
  });

  // A print that wraps (printSheet.bleedFill 'blur', a canvas on a bar): each
  // photo is fitted and clipped to its print area, not to the saved frame, and
  // the bleed round it is a blurred mirror of that print area (buildBleedWrap,
  // twin of _blurred_bleed in engine.py). It prints, so an export carries it.
  const fitRects: FrameRect[] = frames.map((frameSpec: any, i: number) => {
    const g = wrapGuidesPx(
      sheetRaw, usedLayout.canvas ?? usedLayout.surfaces?.[0]?.canvas, frameSpec, canvasW / multiplier, canvasH / multiplier,
    );
    if (!g) return frameRects[i];
    return {
      fx: g.visible.x * multiplier, fy: g.visible.y * multiplier,
      fw: g.visible.width * multiplier, fh: g.visible.height * multiplier,
      fr: g.visibleRadius * multiplier,
    };
  });

  // A card shows the finished piece, without its bleed (on a print that wraps,
  // without the blurred sides). Only the picture changes, the photo stays
  // fitted as before. Not where a frame picture covers the edge, or cutting
  // would cut the product picture drawn underneath.
  const finished: Array<FrameRect | null> = frames.map((frameSpec: any) => {
    if (!thumbnail || isExport || frameMaskUrl || seeThrough) return null;
    const unscaled = { width: canvasW / multiplier, height: canvasH / multiplier };
    const g = windowGuidesPx(frameSpec, unscaled, canvasPxPerMm(usedLayout.canvas ?? usedLayout.surfaces?.[0]?.canvas, unscaled.width));
    if (!(g.bleedPx > 0)) return null;
    return {
      fx: g.visible.x * multiplier, fy: g.visible.y * multiplier,
      fw: g.visible.width * multiplier, fh: g.visible.height * multiplier,
      fr: g.visibleRadius * multiplier,
    };
  });
  // The paper closes over each print area's bleed, so a margin or the space
  // between areas stays part of the sheet.
  const shownRects = frameRects.map((rect, i) => finished[i] ?? rect);
  // One print area with waste outside it (the print is the bleed area, or the
  // frame fills the canvas) is cut right through instead.
  const trim = ((): FrameRect | null => {
    if (frames.length !== 1) return null;
    const { fx, fy, fw, fh } = frameRects[0];
    const slack = 0.01 * Math.min(canvasW, canvasH);
    const fillsCanvas = fx <= slack && fy <= slack && fx + fw >= canvasW - slack && fy + fh >= canvasH - slack;
    return fillsCanvas || (sheetRaw as { mode?: string } | undefined)?.mode === 'bleed' ? finished[0] : null;
  })();
  let trimOutline: Rect | null = null;

  // ── Frame images ────────────────────────────────────────────────────────────
  for (let frameIdx = 0; frameIdx < frames.length; frameIdx++) {
    if (excludeFrameIdx !== null && frameIdx === excludeFrameIdx) continue;
    const frameState = canvasItem.frames[frameIdx];
    if (!frameState) continue;

      const { fx, fy, fw, fh, fr } = fitRects[frameIdx];

      const file = frameState.originalFile;
      if (!file) continue;
      const imgSource = getFileUrlFn(file);

      try {
        const fabricImg = await FabricImage.fromURL(imgSource, { crossOrigin: 'anonymous' });
        let imgW = fabricImg.width!;
        let imgH = fabricImg.height!;

        const rot = frameState.rotation || 0;
        const rad = (rot * Math.PI) / 180;
        const sinA = Math.abs(Math.sin(rad));
        const cosA = Math.abs(Math.cos(rad));
        let effW = imgW * cosA + imgH * sinA;
        let effH = imgW * sinA + imgH * cosA;

        const baseScale = frameState.fitMode === 'cover'
          ? Math.max(fw / (effW * multiplier), fh / (effH * multiplier))
          : Math.min(fw / (effW * multiplier), fh / (effH * multiplier));
        let finalScale = baseScale * frameState.scale * multiplier;

        // --- Pica Integration for high quality downscaling on export ---
        if (isExport && finalScale < 0.9) {
          const targetW = imgW * finalScale;
          const targetH = imgH * finalScale;
          // Only resize if it's a significant downscale
          if (targetW > 10 && targetH > 10) {
            try {
              const picaCanvas = await resizeImageWithPica(fabricImg.getElement() as HTMLImageElement, targetW, targetH);
              fabricImg.setElement(picaCanvas);
              imgW = picaCanvas.width;
              imgH = picaCanvas.height;
              fabricImg.set({ width: imgW, height: imgH });
              // Since we've resized to final size, the new scale is 1.0
              finalScale = 1.0;
              effW = imgW * cosA + imgH * sinA;
              effH = imgW * sinA + imgH * cosA;
            } catch {
              // Pica failed — fall back to native canvas scaling so the image still renders
            }
          }
        }

        const w = effW * finalScale;
        const h = effH * finalScale;
        
        const offsetX = frameState.offset.x * multiplier;
        const offsetY = frameState.offset.y * multiplier;

        const x = fx + (fw - w) / 2 + offsetX;
        const y = fy + (fh - h) / 2 + offsetY;

        // Clip to frame region using relative clipPath. The clip is scaled with
        // the photo and its corner radius is not rescaled, which the paper
        // overlay's hole hides on other layouts; a photo held to its print area
        // on a print that wraps shows its own corner, so there it is exact.
        const clipCorner = fitRects[frameIdx] !== frameRects[frameIdx] ? fr / finalScale : fr;
        const clipRect = new Rect({
          left: 0, top: 0, width: fw, height: fh,
          originX: 'center', originY: 'center',
          rx: clipCorner, ry: clipCorner,
        });

      fabricImg.set({
        left: x + w / 2,
        top: y + h / 2,
        originX: 'center',
        originY: 'center',
        scaleX: finalScale,
        scaleY: finalScale,
        angle: rot,
        clipPath: clipRect,
        selectable: false,
        evented: false,
      });
      updateRelativeClipPath(fabricImg, fx, fy, fw, fh);

      // Fill sides via the shared helper (frame-fill.ts) so the live
      // editor and this thumbnail/print renderer can never draw them differently.
      const _geom = { fx, fy, fw, fh, fr };
      // A card that hides the bleed has no use for the ring.
      if (fitRects[frameIdx] !== frameRects[frameIdx] && !finished[frameIdx]) {
        const wrapObj = buildBleedWrap(
          fillStateFor(frameState, seeThrough), frameRects[frameIdx], _geom,
          {
            el: fabricImg.getElement() as CanvasImageSource, imgW, imgH,
            cx: x + w / 2, cy: y + h / 2, scale: finalScale, rotation: rot,
          },
          canvasItem.paperColor, multiplier,
        );
        if (wrapObj) fabricCanvas.add(wrapObj); // behind the fill and the photo
      }
      const fillObj = buildFrameFill(
        fillStateFor(frameState, seeThrough), _geom, imgW, imgH,
        fabricImg.getElement() as CanvasImageSource, canvasItem.paperColor,
      );
      if (fillObj) fabricCanvas.add(fillObj); // behind the photo

      fabricCanvas.add(fabricImg);

    } catch {
      // Skip frames with failed images
    }
  }

  // ── Paper Overlay Mask (Hole-punching) — matches FabricEditor logic ─────────
  // A white paper layer rendered ABOVE the images, with transparent holes cut out 
  // for each frame using SVG `evenodd` fill rule.
  // Build SVG path with array.join() instead of string += concatenation (O(n) vs O(n²))
  const pathSegments = [`M 0 0 L ${canvasW} 0 L ${canvasW} ${canvasH} L 0 ${canvasH} Z`];
  shownRects.forEach(({ fx, fy, fw, fh, fr }) => {

    if (fr > 0) {
      pathSegments.push(`M ${fx + fr} ${fy} A ${fr} ${fr} 0 0 0 ${fx} ${fy + fr} L ${fx} ${fy + fh - fr} A ${fr} ${fr} 0 0 0 ${fx + fr} ${fy + fh} L ${fx + fw - fr} ${fy + fh} A ${fr} ${fr} 0 0 0 ${fx + fw} ${fy + fh - fr} L ${fx + fw} ${fy + fr} A ${fr} ${fr} 0 0 0 ${fx + fw - fr} ${fy} Z`);
    } else {
      pathSegments.push(`M ${fx} ${fy} L ${fx} ${fy + fh} L ${fx + fw} ${fy + fh} L ${fx + fw} ${fy} Z`);
    }
  });
  const paperPathStr = pathSegments.join(' ');

  const paperOverlay = new Path(paperPathStr, {
    left: 0,
    top: 0,
    originX: 'left',
    originY: 'top',
    fill: paperColor,
    selectable: false,
    evented: false,
    fillRule: 'evenodd',
  });
  if (!seeThrough) fabricCanvas.add(paperOverlay);

  // ── Frame shape outlines — preview only, never exported ───────────────────
  // A thin stroke-only rect drawn on top of the paper mask so users can see
  // the exact shape (circle, rounded rect, etc.) of the final product.
  if (!isExport && !printOnly) {
  const outlineStrokeW = Math.max(2, Math.round(canvasW * 0.0025));
  // The cut-away corners first, so the outline drawn next keeps its whole line.
  for (const rect of trim ? [] : shownRects) { // a trimmed card is cut below
    const shade = makeCutAwayShade(rect, seeThrough);
    if (shade) fabricCanvas.add(shade);
  }
  for (const { fx, fy, fw, fh, fr } of trim ? [trim] : shownRects) {
    const outlineRect = new Rect({
      left: fx,
      top: fy,
      width: fw,
      height: fh,
      originX: 'left',
      originY: 'top',
      fill: 'transparent',
      stroke: 'rgba(0,0,0,0.18)',
      strokeWidth: outlineStrokeW,
      rx: fr,
      ry: fr,
      selectable: false,
      evented: false,
    });
    fabricCanvas.add(outlineRect);
    if (trim) trimOutline = outlineRect;
  }
  } // end preview outlines

  // ── Frame placeholder labels — preview only ─────────────────────────────────
  if (!isExport && !printOnly && frames.length > 1) {
    for (let frameIdx = 0; frameIdx < frames.length; frameIdx++) {
      if (excludeFrameIdx !== null && frameIdx === excludeFrameIdx) continue;
      const { fx, fy, fw, fh } = frameRects[frameIdx];
      const labelSize = Math.max(14, Math.min(fw, fh) * 0.08);

      const label = new FabricText(`Frame ${frameIdx + 1}`, {
        left: fx + fw / 2,
        top: fy + fh / 2,
        originX: 'center',
        originY: 'center',
        fontSize: labelSize,
        fontWeight: 'bold',
        fontFamily: 'sans-serif',
        fill: 'rgba(0,0,0,0.15)',
        selectable: false,
        evented: false,
      });
      fabricCanvas.add(label);
    }
  }

  // ── Overlays (Unified) ─────────────────────────────────────────────────────
  if (canvasItem.overlays && canvasItem.overlays.length > 0) {
    if (typeof document !== 'undefined' && document.fonts) {
      // Each text's own font and the blank font behind it, before anything is
      // drawn: a canvas doesn't wait for fonts, and without the blank font
      // the thumbnail borrows glyphs the print doesn't have (overlayFontStack).
      await loadOverlayFonts(canvasItem.overlays.filter((o): o is Extract<CanvasItem['overlays'][number], { type: 'text' }> => o.type === 'text'));
      await loadRingFonts(canvasItem.overlays.filter((o): o is Extract<CanvasItem['overlays'][number], { type: 'arcText' }> => o.type === 'arcText'));
      await document.fonts.ready;
    }

    for (const o of canvasItem.overlays) {
      try {
        if (o.type === 'text') {
          if (!o.text.trim()) continue;
          const tx = (o.x / 100) * canvasW;
          const ty = (o.y / 100) * canvasH;
          // Same box as the live editor (canvasW already carries the thumbnail
          // multiplier), so the thumbnail wraps where the editor and the print do.
          const textObj = new Textbox(canvasText(o.text), {
            left: tx, top: ty,
            originX: textOriginX(o.textAlign),
            originY: 'center',
            width: textBoxWidthPx(o, canvasW),
            fontSize: o.fontSize * multiplier,
            fontFamily: overlayFontStack(o.fontFamily),
            fill: o.color || '#000000',
            textAlign: (o.textAlign || 'center') as 'left' | 'center' | 'right' | 'justify',
            angle: o.rotation || 0,
            selectable: false, evented: false,
          });
          fabricCanvas.add(textObj);
        } else if (o.type === 'arcText') {
          if (!o.text.trim()) continue;
          // Sizes in print px follow the thumbnail multiplier, as a text's do.
          fabricCanvas.add(new ArcTextObject({
            text: canvasText(o.text), x: o.x, y: o.y, radius: o.radius, centerAngle: o.centerAngle, reading: o.reading,
            letterSpacing: o.letterSpacing, fontSize: o.fontSize * multiplier, color: o.color || '#000000',
            fontStack: ringFontStack(o.fontFamily), canvasW, canvasH,
          }, { selectable: false, evented: false }));
        } else if (o.type === 'shape') {
          // strokeWidth is print px; scale it with the canvas like everything else.
          const fabricObj = createShapeFromOverlay({ ...o, strokeWidth: o.strokeWidth * multiplier }, canvasW, canvasH, {
            selectable: false, evented: false,
          });
          if (fabricObj) fabricCanvas.add(fabricObj);
        } else if (o.type === 'image') {
          const ix = (o.x / 100) * canvasW;
          const iy = (o.y / 100) * canvasH;
          const iw = (o.width / 100) * canvasW;
          const ih = (o.height / 100) * canvasH;
          const img = await FabricImage.fromURL(ownIconUrl(o.src), { crossOrigin: 'anonymous' });
          img.set({
            left: ix, top: iy,
            originX: 'left', originY: 'top',
            scaleX: iw / (img.width || 1),
            scaleY: ih / (img.height || 1),
            angle: o.rotation || 0,
            opacity: o.opacity ?? 1,
            selectable: false, evented: false,
          });
          fabricCanvas.add(img);
        }
      } catch (err) {
        console.error('Failed to render overlay:', o, err);
      }
    }
  }

  if (trim) {
    fabricCanvas.add(makeBleedCut({ fx: 0, fy: 0, fw: canvasW, fh: canvasH, fr: 0 }, trim));
    if (trimOutline) fabricCanvas.bringObjectToFront(trimOutline); // or the cut takes half the line
  }

  // ── Mask slots ──────────────────────────────────────────────────────────────
  // The artwork (inside the bleed area) is part of the design: every preview
  // and every export carries it, as the print does. The frame picture
  // (outside the bleed area) is preview only — an isExport render (quick
  // download, imposition) leaves it out, exactly as the print never carries
  // it. Artwork first, frame picture on top.
  //
  // On a see-through layout the frame picture is already underneath; it is
  // drawn again here only on a Bleed area print, with the bleed area cut out
  // of it, so whatever the print file leaves out is hidden.
  if (artworkMaskUrl && (includeMask || isExport)) await addMask(artworkMaskUrl);
  if (frameMaskUrl && includeMask && !isExport) {
    if (!seeThrough) await addMask(frameMaskUrl);
    else if (seeThroughBox) await addMask(frameMaskUrl, seeThroughBox);
  }

  // ── Render and export ───────────────────────────────────────────────────────
  fabricCanvas.renderAll();
  // A split canvas's card shows the panels pushed apart, as they will hang.
  const panels: SplitPanel[] = thumbnail && !isExport ? usedLayout.splitPanels ?? [] : [];
  const dataUrl = panels.length
    ? panelsApartDataUrl(fabricCanvas.toCanvasElement(1), panels)
    : fabricCanvas.toDataURL({ format: 'png', multiplier: 1 });
  
  const targetDpi = (usedLayout.canvas?.dpi || 300) * multiplier;
  return changeDpiDataUrl(dataUrl, targetDpi);

  } finally {
    fabricCanvas.dispose();
  }
}
