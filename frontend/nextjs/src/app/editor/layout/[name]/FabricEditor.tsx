'use client';

// ── Dev-only logging helpers ──────────────────────────────────────────────────
// In production builds these are no-ops so the browser console stays clean and
// no internal layout geometry is exposed to end users.
const _DEV = process.env.NODE_ENV !== 'production';
const log              = _DEV ? (...a: unknown[]) => console.log(...a)             : (..._: unknown[]) => {};
const logGroup         = _DEV ? (...a: unknown[]) => console.group(...a)           : (..._: unknown[]) => {};
const logGroupCollapsed = _DEV ? (...a: unknown[]) => console.groupCollapsed(...a) : (..._: unknown[]) => {};
const logGroupEnd      = _DEV ? () => console.groupEnd()                       : () => {};

import { frameRadiusMm } from '@/lib/frame-corner';
import React, { useRef, useEffect, useCallback, useImperativeHandle, forwardRef } from 'react';
import { resolveMaskSlots } from '@/lib/mask-slots';
import { seeThroughPrintBoxPx, transparentBackground, windowGuidesPx, wrapGuidesPx, type PxRect } from '@/lib/print-sheet';
import { drawPanelLines, type SplitPanel } from '@/lib/split-canvas';
import { computePinch, pointerDistance, pointerMidpoint, type PinchStart } from './pinch-utils';
import {
  ActiveSelection, Canvas, FabricImage, Textbox, Point, Path,
  Rect,
  Ellipse,
  Shadow,
  type FabricObject,
  type CircleProps,
  type EllipseProps,
} from 'fabric';
import type { CanvasItem, FrameState } from './types';
import { ARTWORK_LABEL } from './template-authoring';
import {
  buildBleedWrap, buildFrameFill, fillStateFor, rotatedBounds, frameBaseScale, nearestQuarterTurn,
  roundedRectSubpath, type FrameGeom,
} from './frame-fill';
import type { LayerSelection } from './LayersPanel';
import { objectForLayer } from '@/lib/fabric-selection';
import { getShapeDef } from '@/lib/shape-catalog';
import { ArcTextObject, type ArcDrawing } from '@/lib/arc-text-object';
import { canvasText, loadOverlayFonts, loadRingFonts, overlayFontStack, ringFontStack } from '@/lib/overlay-fonts';
import { textBoxWidthPx, textOriginX } from '@/lib/overlay-text';
import { ownIconUrl } from '@/lib/icon-source';
import { hideTextBoxVerticalHandles, shapeBoxFromObject, shapeRepresentation, shapeScaleForBox, textBoxFromObject } from '@/lib/overlay-geometry';
import {
  createShapeFromOverlay,
  centerCanvasViewport,
  createCenterGuides,
  createGridLines,
  updateRelativeClipPath,
} from '@/lib/fabric-utils';
import { endAbandonedGesture, objectInHand, quietDiscard, quietSelect, transformTarget } from '@/lib/fabric-gesture';
import {
  groupIndices, groupRefusal, placesOf, shiftOverlays, splitGroupMembers,
  type GroupBox, type GroupRefusal, type OverlayId,
} from './group-selection';
import { makeCutAwayShade } from './frame-cut-shade';
import { isEmptyFrame } from './blank-design';
import { makeUploadPrompt } from './upload-prompt';

// ─── Handle type exposed to parent ──────────────────────────────────────────

export interface FabricEditorHandle {
  toDataURL: (includeShadow?: boolean) => string | null;
  toFullResDataURL: (includeShadow?: boolean) => string | null;
  toMockupDataURL: () => string | null;
  getZoomToFit: () => number;
  /** Ends the typing in a text box on the canvas, as a click elsewhere does:
   *  what was typed is reported through onCanvasChange before this returns.
   *  While a text box is being typed in the canvas ignores every change to
   *  the design, so Undo and Redo call this first. */
  finishTextEditing: () => void;
  // No way to save and reload the canvas itself (Fabric's toJSON /
  // loadFromJSON), on purpose: reloaded objects lose every mark this editor
  // puts on them (__fabricEditor, __frameIdx, __clipRect, ...) and with them
  // selectable: false on the paper and the guides. The design in
  // editingCanvas is the one thing the canvas is drawn from; undo and redo
  // hand an earlier design back (CanvasEditorModal).
}

// ─── Props ───────────────────────────────────────────────────────────────────

interface FabricEditorProps {
  editingCanvas: CanvasItem;
  layout: any;
  viewZoom: number;
  selectedLayer: LayerSelection | null;
  onCanvasChange: (updated: CanvasItem) => void;
  onLayerSelect: (layer: LayerSelection) => void;
  getFileUrl: (file: File) => string;
  canvasWidth?: number;
  canvasHeight?: number;
  /** Two-finger pinch commits a frame scale+pan through this (Phase 3 —
   *  mobile). Wired by CanvasEditorModal to handleUpdateTransform. */
  onPinchTransform?: (frameIdx: number, updates: { scale: number; x: number; y: number }) => void;
  /** The items selected together (group-selection.ts), by id; empty or
   *  absent when there is no such group. The canvas follows it. */
  selectedGroup?: readonly OverlayId[];
  /** The customer selected several items together on the canvas, changed
   *  which, or let go of them (an empty list). `box` is the box round them. */
  onGroupSelect?: (ids: OverlayId[], box: GroupBox | null) => void;
  /** A Shift + click landed on something that cannot be in a group. */
  onGroupRefused?: (what: Exclude<GroupRefusal, 'other'>) => void;
  /** When given, an empty print area shows the upload prompt and a
   *  click on it calls this. On screen only: cards and prints never draw it. */
  onUploadPrompt?: (frameIdx: number) => void;
  /** Leaves a sideways trackpad swipe to the browser (Back) instead of taking
   *  it as zoom. Fixed for the editor's life. */
  allowBackSwipe?: boolean;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const PAPER_KEY   = '__paper';
const BG_KEY      = '__bgLayer';
const BLEED_KEY   = '__bleedLayer';
const SAFE_KEY    = '__safeLayer';

// Guide colours. These must stay in sync with the "Safe Area" / "Bleed Zone"
// legend swatches on the ops layout editor page (editor/layouts/page.tsx),
// which have always advertised green and red. The strokes here were near-black
// (#0f172a safe, #450a0a bleed), so the legend and the canvas disagreed.
const SAFE_ZONE_COLOR  = '#10b981'; // emerald-500, kept bright; the line is thicker and more opaque instead
const SAFE_GUIDE_OPACITY = 0.95;
const SAFE_GUIDE_DRAG_OPACITY = 0.5;
const BLEED_ZONE_COLOR = '#f43f5e'; // rose-500
// The strip between the two lines: printed, but hidden under a frame, trimmed
// off or wrapped round a side. While a photo is being moved it is tinted rose
// (a warning, with the dashed line); the rest of the time the photo is only
// softly faded towards the paper, as a quiet reminder that the edge may not show.
// Preview only; the print is sharp in the strip.
const BLEED_STRIP_TINT = 'rgba(244, 63, 94, 0.45)';
const BLEED_STRIP_IDLE_OPACITY = 0.3;
const BLEED_STRIP_DRAG_OPACITY = 0.8;
const bleedStripLook = (
  dragging: boolean, paperColor: string | undefined, seeThrough: boolean,
): { fill: string; opacity: number } => dragging
  ? { fill: BLEED_STRIP_TINT, opacity: BLEED_STRIP_DRAG_OPACITY }
  : { fill: seeThrough ? '#ffffff' : (paperColor || '#ffffff'), opacity: BLEED_STRIP_IDLE_OPACITY };

// A pinch and the zoom and rotate sliders commit a new state on every frame,
// and one ring is several canvases and a blur: it is redrawn this long after
// the photo last changed, not on each of those frames.
const WRAP_REDRAW_DELAY_MS = 180;

/**
 * A photo's clip lives in the photo's own scaled space, and its corner radius
 * is not rescaled with it, so the corner is drawn at radius x photo scale. On
 * other layouts the paper overlay's hole hides that; on a print that wraps the
 * photo is held inside the hole, where the corner shows and has to match the
 * print. So there, and only there, the clip's radius follows the photo's scale.
 */
function keepWrapClipCorner(img: FabricObject): void {
  const clip = img.clipPath;
  const rect = img.__clipRect;
  if (!img.__wrapOuter || !clip || !rect) return;
  const scale = img.scaleX || 1;
  const radius = (rect.fr ?? 0) / scale;
  if (clip.get('rx') === radius && clip.get('ry') === radius) return;
  clip.set({ rx: radius, ry: radius });
  img.set('dirty', true);
}

/** What a wrapped photo's ring was drawn for: it is redrawn when any of it changes. */
function wrapSignature(fs: FrameState, paperColor: string | undefined): string {
  return [fs.fitMode, fs.fillStyle || '', fs.rotation || 0, fs.scale, fs.offset.x, fs.offset.y, paperColor || ''].join('|');
}

const tenth = (v: number): number => Math.round(v * 10) / 10;

/**
 * A dashed guide line round `rect`, an ellipse when its corners meet. The
 * stroke is centred on the rectangle's edge; pass `inside` for a line that
 * must stay within it (the paper overlay covers everything outside a print
 * area, so a line on the print edge would be half hidden).
 */
function guideOutline(
  rect: PxRect, radius: number, stroke: number, colour: string, dash: number[], inside: boolean,
  extra: { opacity: number; visible?: boolean },
): FabricObject {
  const inset = inside ? stroke / 2 : 0;
  const w = Math.max(0, rect.width - 2 * inset);
  const h = Math.max(0, rect.height - 2 * inset);
  const r = Math.max(0, Math.min(w / 2, h / 2, radius - inset));
  const base = {
    left: rect.x + inset - stroke / 2, top: rect.y + inset - stroke / 2,
    originX: 'left' as const, originY: 'top' as const,
    fill: 'transparent', stroke: colour, strokeWidth: stroke, strokeDashArray: dash,
    selectable: false, evented: false, strokeUniform: true, ...extra,
  };
  return r > 0 && r > w / 2 - 1 && r > h / 2 - 1
    ? new Ellipse({ ...base, rx: w / 2, ry: h / 2 })
    : new Rect({ ...base, width: w, height: h, rx: r, ry: r });
}

// ─── Several items selected together ─────────────────────────────────────────

// A group is moved, lined up and deleted, never resized or turned
// (group-selection.ts): it has no handles, and the locks are there for any
// way of scaling or turning that needs none.
const GROUP_LOOK = {
  hasControls: false,
  lockRotation: true, lockScalingX: true, lockScalingY: true, lockSkewingX: true, lockSkewingY: true,
  borderColor: '#6366f1', borderDashArray: [6, 4],
};

/** The selection of several items, when that is what is selected. */
function activeGroup(fc: Canvas): ActiveSelection | null {
  const active = fc.getActiveObject();
  return active instanceof ActiveSelection ? active : null;
}

/** Which items of the design a group holds, bottom to top. */
function groupMemberIndices(group: ActiveSelection): number[] {
  return group.getObjects()
    .map(o => o.__overlayIdx)
    .filter((idx): idx is number => typeof idx === 'number')
    .sort((a, b) => a - b);
}

const isPress = (e: Event | undefined): boolean =>
  e?.type === 'mousedown' || e?.type === 'touchstart' || e?.type === 'pointerdown';

// ─── Interactive shape controls styling ──────────────────────────────────────

const INTERACTIVE_SHAPE_OPTS = {
  cornerColor: '#6366f1',
  cornerSize: 14,
  cornerStyle: 'circle' as const,
  transparentCorners: false,
  borderColor: '#a855f7',
};

/** Create a Fabric shape from overlay state — delegates to shared factory */
function makeShapeObject(
  overlay: Extract<CanvasItem['overlays'][number], { type: 'shape' }>,
  canvasW: number,
  canvasH: number,
): FabricObject | null {
  return createShapeFromOverlay(overlay, canvasW, canvasH, INTERACTIVE_SHAPE_OPTS);
}

/** What a ring is drawn from: its overlay, the card's size and the ring font. */
function ringDrawing(overlay: Extract<CanvasItem['overlays'][number], { type: 'arcText' }>, canvasW: number, canvasH: number): ArcDrawing {
  return {
    text: canvasText(overlay.text), x: overlay.x, y: overlay.y, radius: overlay.radius, centerAngle: overlay.centerAngle,
    reading: overlay.reading, letterSpacing: overlay.letterSpacing, fontSize: overlay.fontSize,
    color: overlay.color || '#000000', fontStack: ringFontStack(overlay.fontFamily), canvasW, canvasH,
  };
}

// ─── Helper: apply overlay state to an existing Fabric object in-place ───────

function applyOverlayToObject(
  obj: FabricObject,
  overlay: CanvasItem['overlays'][number],
  canvasW: number,
  canvasH: number,
) {
  if (overlay.type === 'text') {
    const textObj = obj as Textbox;
    // A corner-handle drag scaled the object; handleModified folded that into
    // fontSize and width, so the object goes back to scale 1 here.
    textObj.set({
      text: canvasText(overlay.text),
      fontSize: overlay.fontSize,
      width: textBoxWidthPx(overlay, canvasW),
      scaleX: 1, scaleY: 1,
      fill: overlay.color || '#000000',
      fontFamily: overlayFontStack(overlay.fontFamily),
      textAlign: (overlay.textAlign || 'center') as Textbox['textAlign'],
      originX: textOriginX(overlay.textAlign),
      left: (overlay.x / 100) * canvasW,
      top: (overlay.y / 100) * canvasH,
      angle: overlay.rotation || 0,
    });
  } else if (overlay.type === 'arcText') {
    (obj as ArcTextObject).setDrawing(ringDrawing(overlay, canvasW, canvasH));
  } else if (overlay.type === 'shape') {
    const sx = (overlay.x / 100) * canvasW;
    const sy = (overlay.y / 100) * canvasH;
    const sw = (overlay.width / 100) * canvasW;
    const sh = (overlay.height / 100) * canvasH;
    if (_DEV) log('Shape Overlay Calculation (In-place Update):', { overlay, sx, sy, sw, sh });
    const def = getShapeDef(overlay.shapeType);
    const rep = shapeRepresentation(overlay.shapeType);
    if (def?.fabricType === 'circle') {
      const radius = Math.min(sw, sh) / 2;
      obj.set({ radius, left: sx + sw / 2, top: sy + sh / 2, scaleX: 1, scaleY: 1 } as Partial<CircleProps>);
    } else if (def?.fabricType === 'ellipse') {
      obj.set({ rx: sw / 2, ry: sh / 2, left: sx + sw / 2, top: sy + sh / 2, scaleX: 1, scaleY: 1 } as Partial<EllipseProps>);
    } else if (rep === 'path' || rep === 'polygon') {
      // A path or polygon keeps its geometry and is scaled to the box, as
      // createShapeFromOverlay made it; setting width on it would not resize it.
      obj.set({ left: sx, top: sy, ...shapeScaleForBox(overlay.shapeType, obj.width ?? 0, obj.height ?? 0, sw, sh) });
    } else {
      obj.set({ left: sx, top: sy, width: sw, height: sh, scaleX: 1, scaleY: 1 });
    }
    obj.set({
      fill: overlay.fill || 'transparent',
      stroke: overlay.strokeWidth > 0 ? (overlay.stroke || '#000000') : undefined,
      strokeWidth: overlay.strokeWidth > 0 ? overlay.strokeWidth : 0,
      opacity: overlay.opacity ?? 1,
      angle: overlay.rotation || 0,
    });
  } else if (overlay.type === 'image') {
    const left = (overlay.x / 100) * canvasW;
    const top = (overlay.y / 100) * canvasH;
    if (_DEV) log('Image Overlay Calculation (In-place Update):', { overlay, left, top });
    obj.set({
      left,
      top,
      angle: overlay.rotation || 0,
      opacity: overlay.opacity ?? 1,
    });
    const newW = (overlay.width / 100) * canvasW;
    const newH = (overlay.height / 100) * canvasH;
    const scaleX = newW / (obj.width || 1);
    const scaleY = newH / (obj.height || 1);
    obj.set({ scaleX, scaleY });

    // Update image source in-place using setSrc if changed
    const imgObj = obj as FabricImage;
    const src = ownIconUrl(overlay.src);
    if ((imgObj.getElement() as HTMLImageElement | undefined)?.src !== src) {
      imgObj.setSrc(src, { crossOrigin: 'anonymous' });
    }
  }
}

// ─── Which photo a print area holds ──────────────────────────────────────────

// One number per File, so a print area that was given another photo (or
// lost its photo) is told apart from one whose photo only moved. The
// in-place update can move, size and turn a photo; only a rebuild can put a
// different one in its place.
const photoNumbers = new WeakMap<File, number>();
let photosSeen = 0;
function photoKey(frame: FrameState): string {
  const file = frame.originalFile;
  if (!file) return (frame as FrameState & { url?: string }).url ?? '';
  let n = photoNumbers.get(file);
  if (n === undefined) {
    n = ++photosSeen;
    photoNumbers.set(file, n);
  }
  return `#${n}`;
}

// ─── Component ───────────────────────────────────────────────────────────────

export const FabricEditor = forwardRef<FabricEditorHandle, FabricEditorProps>(function FabricEditor({
  editingCanvas,
  layout,
  viewZoom,
  selectedLayer,
  onCanvasChange,
  onLayerSelect,
  getFileUrl,
  canvasWidth,
  canvasHeight,
  onPinchTransform,
  selectedGroup,
  onGroupSelect,
  onGroupRefused,
  onUploadPrompt, allowBackSwipe,
}, ref) {
  const onUploadPromptRef = useRef(onUploadPrompt);
  useEffect(() => { onUploadPromptRef.current = onUploadPrompt; });
  const canvasElRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = React.useState({ width: 0, height: 0 });
  const [isTransforming, setIsTransforming] = React.useState(false);

  // A text is drawn with the blank font behind its own only once both are
  // loaded (overlayFontStack), since a canvas never waits for a font. Load
  // them for the text on this card and, when that changes what a text would
  // be drawn with, run the sync below once more.
  const [fontsTick, setFontsTick] = React.useState(0);
  const textFonts = editingCanvas.overlays.map(o => (o.type === 'text' ? o.fontFamily ?? '' : o.type === 'arcText' ? `ring:${o.fontFamily ?? ''}` : '')).join('\u0001');
  useEffect(() => {
    const texts = editingCanvas.overlays.filter((o): o is Extract<CanvasItem['overlays'][number], { type: 'text' }> => o.type === 'text');
    const rings = editingCanvas.overlays.filter((o): o is Extract<CanvasItem['overlays'][number], { type: 'arcText' }> => o.type === 'arcText');
    if (texts.length === 0 && rings.length === 0) return;
    const drawnWith = () => texts.map(o => overlayFontStack(o.fontFamily)).concat(rings.map(o => ringFontStack(o.fontFamily))).join('|');
    const before = drawnWith();
    let cancelled = false;
    void Promise.all([loadOverlayFonts(texts), loadRingFonts(rings)]).then(() => {
      if (!cancelled && drawnWith() !== before) setFontsTick(t => t + 1);
    });
    return () => { cancelled = true; };
    // Keyed on the fonts, not on the card object, which is new on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textFonts]);
  const fabricRef = useRef<Canvas | null>(null);
  const editingCanvasRef = useRef(editingCanvas);
  // Refs must be written from an effect, not synchronously during render
  // (React 19 / concurrent rendering can call render twice — the second pass
  // would see a ref value pulled from the first pass before commit). Effects
  // run before any event handler, so `editingCanvasRef.current` is always
  // current by the time a Fabric event callback fires.
  useEffect(() => {
    editingCanvasRef.current = editingCanvas;
  });

  // Guards to prevent rebuild loops
  const interactingRef = useRef(false);
  const isEditingRef = useRef(false);       // TRUE while Fabric inline text editing is active
  const buildGenRef = useRef(0);

  // ── Pinch-zoom (Phase 3 — mobile) ─────────────────────────────────────────
  // Fabric 7 discards the second touch entirely (mainTouchId gate), so pinch
  // did nothing on phones. We track pointers ourselves via React props on the
  // container (pointer events bubble up from Fabric's canvas); when two land,
  // Fabric's own drag is suspended and the gesture drives FrameState through
  // onPinchTransform — the same state path as the sidebar Zoom slider.
  const activePointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ frameIdx: number; start: PinchStart } | null>(null);
  const pinchRafRef = useRef<number | null>(null);
  // A ring of a print that wraps waiting to be redrawn, by print area.
  const wrapTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const gestureActiveRef = useRef(false);
  // What to do when the browser takes a gesture away; set where the canvas handlers are bound.
  const releaseGestureRef = useRef<() => void>(() => {});

  const handlePinchPointerDown = (e: React.PointerEvent) => {
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointersRef.current.size === 2 && onPinchTransform) {
      const [p1, p2] = Array.from(activePointersRef.current.values());
      // Target: the selected frame, else frame 0 (single-frame products are
      // the dominant mobile case).
      const frameIdx = selectedLayer?.type === 'frame' ? selectedLayer.index : 0;
      const frame = editingCanvasRef.current.frames[frameIdx];
      if (!frame) return;
      const fc = fabricRef.current;
      // Stop Fabric's primary-pointer object drag from fighting the gesture.
      fc?.discardActiveObject();
      if (fc) fc.selection = false;
      gestureActiveRef.current = true;
      pinchRef.current = {
        frameIdx,
        start: {
          distance: pointerDistance(p1, p2),
          midpoint: pointerMidpoint(p1, p2),
          frameScale: frame.scale,
          frameOffset: { ...frame.offset },
        },
      };
    }
  };

  // Puts what the two fingers ask for now into the design.
  const commitPinch = () => {
    const pts = Array.from(activePointersRef.current.values());
    const pinch = pinchRef.current;
    if (pts.length < 2 || !pinch || !onPinchTransform) return;
    const result = computePinch(
      pinch.start,
      { distance: pointerDistance(pts[0], pts[1]), midpoint: pointerMidpoint(pts[0], pts[1]) },
      fabricRef.current?.getZoom() || viewZoom || 1,
    );
    onPinchTransform(pinch.frameIdx, result);
  };

  const handlePinchPointerMove = (e: React.PointerEvent) => {
    if (!activePointersRef.current.has(e.pointerId)) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinchRef.current || activePointersRef.current.size < 2 || !onPinchTransform) return;
    // The pinch owns the photo: a drag Fabric started with the first finger
    // must not run beside it (see the mouse:down handler).
    const fc = fabricRef.current;
    if (fc) endAbandonedGesture(fc);
    if (pinchRafRef.current != null) return; // one commit per animation frame
    pinchRafRef.current = requestAnimationFrame(() => {
      pinchRafRef.current = null;
      commitPinch();
    });
  };

  const endPinchPointer = (e: React.PointerEvent) => {
    // The fingers' last move may still be waiting for its frame. Lifting
    // first must not lose it: on a busy phone that can be the whole pinch.
    if (pinchRef.current && pinchRafRef.current != null) {
      cancelAnimationFrame(pinchRafRef.current);
      pinchRafRef.current = null;
      commitPinch();
    }
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2 && pinchRef.current) {
      pinchRef.current = null;
      gestureActiveRef.current = false;
      const fc = fabricRef.current;
      if (fc) fc.selection = true;
    }
  };
  const fitZoomRef = useRef(1);
  const spacePressedRef = useRef(false);
  // TRUE during toDataURL export — suppresses selection:cleared so the active object is not lost
  const suppressSelectionEventsRef = useRef(false);

  // Canvas logical dimensions (passed from surface or fallback)
  const canvasW = canvasWidth || layout?.canvas?.width || layout?.surfaces?.[0]?.width || 1200;
  const canvasH = canvasHeight || layout?.canvas?.height || layout?.surfaces?.[0]?.height || 1800;

  // Guide strokes and dashes live in canvas-pixel space, but the canvas is
  // zoomed to fit the viewport — so a large layout (more canvas px) shrinks
  // them on screen until the dashes read as a solid hairline. Scaling them
  // with the canvas keeps their on-screen size roughly constant at any layout
  // size. GUIDE_REF_W is the canvas width the raw stroke and dash values
  // (rose bleed line 2px / [6,4], green safe line 5px / [6,6]) are tuned against.
  const GUIDE_REF_W = 1200;
  const guideScale = Math.min(6, Math.max(1, canvasW / GUIDE_REF_W));

  // Track structural state for smart rebuild vs in-place update
  const prevOverlayCountRef = useRef(-1);
  const prevFrameCountRef = useRef(-1);
  const prevOverlayTypesRef = useRef<string>('');
  const prevLayoutNameRef = useRef<string>('');
  const prevIsTransformingRef = useRef(false);
  const prevFillSigRef = useRef<string>('');
  const prevPhotoSigRef = useRef<string>('');

  // ✅ Helper to generate paper overlay path string (punched holes)
  //
  // Each hole is the print area as stored, bleed included: that is where the
  // photo is clipped and where the print ends. The hole used to grow by one
  // more bleed while the photo was being moved, which showed a ring outside
  // the print as though it were part of it.
  const getPaperPath = useCallback(() => {
    let path = `M 0 0 L ${canvasW} 0 L ${canvasW} ${canvasH} L 0 ${canvasH} Z`;
    const frames = layout?.frames?.length > 0
      ? layout.frames
      : [{ x: 0, y: 0, width: canvasW, height: canvasH }];

    frames.forEach((frameSpec: any, _fIdx: number) => {
        const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
        let fx = isPercent ? frameSpec.x * canvasW : frameSpec.x;
        let fy = isPercent ? frameSpec.y * canvasH : frameSpec.y;
        let fw = isPercent ? frameSpec.width * canvasW : frameSpec.width;
        let fh = isPercent ? frameSpec.height * canvasH : frameSpec.height;

      const pxPerMm = canvasW / (layout?.canvas?.widthMm || 1);
      const frMm = frameRadiusMm(frameSpec);
      const bleed = Number(frameSpec.bleedMm || 0);

      // Round all coordinates to avoid floating point precision issues in SVG path strings
      fx = Math.round(fx * 10) / 10;
      fy = Math.round(fy * 10) / 10;
      fw = Math.round(fw * 10) / 10;
      fh = Math.round(fh * 10) / 10;

      const fr = Math.round(Math.min(fw / 2, fh / 2, frMm * pxPerMm) * 10) / 10;

      if (_DEV) {
        log(
          `[getPaperPath] Frame[${_fIdx}]:`,
          `isPercent=${isPercent}`,
          `| raw=(x:${frameSpec.x}, y:${frameSpec.y}, w:${frameSpec.width}, h:${frameSpec.height})`,
          `| hole px=(x:${fx}, y:${fy}, w:${fw}, h:${fh})`,
          `| coverage=${(fw / canvasW * 100).toFixed(1)}%×${(fh / canvasH * 100).toFixed(1)}%`,
          `| pxPerMm=${pxPerMm.toFixed(3)} bleed=${bleed}mm fr=${fr}px`,
        );
      }

      path += roundedRectSubpath(fx, fy, fw, fh, fr);
    });
    return path;
  }, [canvasW, canvasH, layout]);
  
  // ✅ Stabilize callbacks with refs to prevent listener churn in useEffect
  const onCanvasChangeRef = useRef(onCanvasChange);
  const onLayerSelectRef = useRef(onLayerSelect);
  useEffect(() => { onCanvasChangeRef.current = onCanvasChange; }, [onCanvasChange]);
  const splitPanelsRef = useRef<SplitPanel[]>([]);
  useEffect(() => {
    splitPanelsRef.current = layout?.splitPanels ?? [];
    fabricRef.current?.requestRenderAll();
  }, [layout?.splitPanels]);
  useEffect(() => { onLayerSelectRef.current = onLayerSelect; }, [onLayerSelect]);
  const onGroupSelectRef = useRef(onGroupSelect);
  const onGroupRefusedRef = useRef(onGroupRefused);
  useEffect(() => { onGroupSelectRef.current = onGroupSelect; }, [onGroupSelect]);
  useEffect(() => { onGroupRefusedRef.current = onGroupRefused; }, [onGroupRefused]);

  // ── Several items selected together (group-selection.ts) ──────────────────
  // Where a group and each of its items stood when the group was last formed
  // from the saved design. A move is saved as the distance the group has gone
  // from there, added to each item's place.
  const groupAnchorRef = useRef<{ left: number; top: number; at: Map<number, { x: number; y: number }> } | null>(null);

  /** Tells the sidebar which items are selected together and the box round them (none: an empty list). */
  const reportGroup = useCallback((group: ActiveSelection | null) => {
    if (!group) {
      onGroupSelectRef.current?.([], null);
      return;
    }
    const overlays = editingCanvasRef.current.overlays;
    const ids = groupMemberIndices(group)
      .map(idx => overlays[idx]?.id)
      .filter((id): id is OverlayId => id !== undefined);
    const box = group.getBoundingRect();
    onGroupSelectRef.current?.(ids, {
      left: (box.left / canvasW) * 100, top: (box.top / canvasH) * 100,
      width: (box.width / canvasW) * 100, height: (box.height / canvasH) * 100,
    });
  }, [canvasW, canvasH]);

  /** Gives a group its look and notes where it and its items stand in the saved design. */
  const holdGroup = useCallback((group: ActiveSelection) => {
    group.set(GROUP_LOOK);
    group.setCoords();
    groupAnchorRef.current = {
      left: group.left, top: group.top,
      at: placesOf(editingCanvasRef.current.overlays, groupMemberIndices(group)),
    };
  }, []);

  /**
   * Selects these items together, or nothing when fewer than two of them are
   * on the canvas. Quietly: no selection event, so the sidebar is told only
   * by whoever calls this.
   */
  const formGroup = useCallback((fc: Canvas, indices: readonly number[]): ActiveSelection | null => {
    quietDiscard(fc);
    groupAnchorRef.current = null;
    const members = indices
      .map(idx => fc.getObjects().find(o => o.__overlayIdx === idx))
      .filter((o): o is FabricObject => !!o);
    if (members.length < 2) return null;
    const group = new ActiveSelection(members, { canvas: fc });
    quietSelect(fc, group);
    holdGroup(group);
    return group;
  }, [holdGroup]);

  // ── Initialize Fabric canvas ──────────────────────────────────────────────

  useEffect(() => {
    const el = canvasElRef.current;
    const container = containerRef.current;
    if (!el || !container) return;

    const wrapTimers = wrapTimersRef.current;
    const fc = new Canvas(el, {
      width: 100, height: 100,
      backgroundColor: 'transparent', // Allow CSS background to show through workspace
      selection: true,
      preserveObjectStacking: true, // ✅ Keep images behind the white paper mask even when selected/dragged
      controlsAboveOverlay: true,
      fireRightClick: true,
      stopContextMenu: true,
      imageSmoothingEnabled: true,
      renderOnAddRemove: false,
    });

    log(
      '[FabricEditor] Canvas element created | logical size: %d×%d px | clipPath: absolutePositioned=false',
      canvasW, canvasH,
    );

    // ✅ Keep content strictly within the layout logical bounds to stop infinite bleeding
    fc.clipPath = new Rect({
      left: 0, top: 0, width: canvasW, height: canvasH,
      originX: 'left', originY: 'top',
      absolutePositioned: false, // This ensures it scales flawlessly with viewport zoom
    });

    fabricRef.current = fc;

    // A split canvas: where the panels divide, over everything.
    fc.on('after:render', ({ ctx }) => drawPanelLines(ctx, fc.viewportTransform, splitPanelsRef.current, canvasW, canvasH));

    // ── Viewport Centering Helper ──────────────────────────────────────────
    const centerViewport = (width: number, height: number, zoom: number) => {
      if (!fc || width === 0 || height === 0) return;
      if (!interactingRef.current) {
        fitZoomRef.current = centerCanvasViewport(fc, width, height, canvasW, canvasH, zoom);
        fc.requestRenderAll();
      }
    };

    // ── Handle resizing ──────────────────────────────────────────────────
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width === 0 || height === 0) return;

      setContainerSize(prev => {
        if (Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1) return prev;
        return { width, height };
      });

      if (!fc.lowerCanvasEl) return;
      fc.setDimensions({ width, height });
      centerViewport(width, height, viewZoom);
    });
    observer.observe(container);

    // ── #1 Native Zoom (mouse wheel) ─────────────────────────────────────
    fc.on('mouse:wheel', (opt) => {
      if (allowBackSwipe && Math.abs(opt.e.deltaX) > Math.abs(opt.e.deltaY)) return;
      const delta = opt.e.deltaY;
      let zoom = fc.getZoom();
      zoom *= 0.999 ** delta;
      if (zoom > 20) zoom = 20;
      if (zoom < 0.01) zoom = 0.01;
      fc.zoomToPoint(new Point(opt.e.offsetX, opt.e.offsetY), zoom);
      fc.requestRenderAll();
      opt.e.preventDefault();
      opt.e.stopPropagation();
    });

    // ── #2 Native Pan with relativePan() (Alt/Cmd/Space+drag) ──────────────
    fc.on('mouse:down', (opt) => {
      // Two fingers that land in the same instant reach Fabric as one touch
      // after the pinch has begun, and it starts a drag with the first. The
      // pinch owns the photo, so that drag ends here, before it moves anything:
      // left running it pulled the photo towards one finger while the pinch
      // placed it between the two, and the release saved its place over the
      // pinch's.
      if (gestureActiveRef.current) endAbandonedGesture(fc);
      interactingRef.current = true;
      const isSpace = spacePressedRef.current;
      const isMod = opt.e.altKey || opt.e.metaKey; // Alt/Option or Cmd/Ctrl
      // ✅ Allow panning if Alt/Cmd/Space is held OR clicking background (no target)
      if (isSpace || isMod || (!opt.target && !opt.e.shiftKey)) {
        fc.__isPanning = true;
        fc.selection = false; // Disable selection box while panning
        fc.defaultCursor = 'grabbing';
        fc.setCursor('grabbing');
      }
    });
    fc.on('mouse:move', (opt) => {
      if (fc.__isPanning) {
        const me = opt.e as MouseEvent;
        // ✅ Use Fabric's built-in relativePan instead of manual viewportTransform mutation
        fc.relativePan(new Point(me.movementX ?? 0, me.movementY ?? 0));
        fc.setViewportTransform(fc.viewportTransform!); // Force recalc of clipPath and bbox cache
        fc.renderAll(); // Force visual update to avoid delay
      }
    });
    fc.on('mouse:up', () => {
      interactingRef.current = false;
      if (fc.__isPanning) {
        fc.__isPanning = false;
        fc.selection = true; // Re-enable selection
        const newCursor = spacePressedRef.current ? 'grab' : 'default';
        fc.defaultCursor = newCursor;
        fc.setCursor(newCursor);
        fc.setViewportTransform(fc.viewportTransform!);
        fc.renderAll();
      }
      setTimeout(() => { interactingRef.current = false; }, 200);
    });

    // Keyboard listeners for space-panning
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditingRef.current) {
        spacePressedRef.current = true;
        fc.defaultCursor = 'grab';
        if (!fc.getActiveObject()) fc.setCursor('grab');
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spacePressedRef.current = false;
        fc.defaultCursor = 'default';
        fc.setCursor('default');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      observer.disconnect();
      wrapTimers.forEach(clearTimeout);
      wrapTimers.clear();
      fc.dispose();
      fabricRef.current = null;
    };
    // Mount-once init: canvasW/canvasH/viewZoom are read at init time only.
    // Adding them to deps would tear down + rebuild the Fabric.js canvas
    // every time the user pans/zooms — exactly the behaviour we don't want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Smart rebuild or in-place update ──────────────────────────────────────

  useEffect(() => {
    const fc = fabricRef.current;
    if (!fc || containerSize.width === 0) return;

    if (isEditingRef.current) return;

    // Printed straight onto the product (printSheet.background
    // 'transparent'): no background or paper colour, no 'border' fill, and
    // the frame picture goes underneath as the product.
    const seeThrough = transparentBackground(layout?.printSheet);
    const currentOverlayCount = editingCanvas.overlays.length;
    const currentFrameCount = editingCanvas.frames.length;
    // An image's src is part of it: re-uploading an image that couldn't be
    // recovered gives it a src, but it never loaded, so there's no Fabric
    // object for the in-place update to set it on.
    const currentTypeSig = editingCanvas.overlays.map(o => (o.type === 'image' ? `image:${o.src}` : o.type)).join(',');
    const currentLayoutName = layout?.name || '';
    // Fill changes don't alter frame/overlay counts, so without this
    // they'd slip through as an in-place update and never add/remove the fill
    // object. Fold fitMode + fillStyle into the rebuild signature.
    const currentFillSig = editingCanvas.frames
      .map(f => `${f.fitMode}:${f.fillStyle || ''}`)
      .join('|');
    // Which photo each print area holds. A photo put into an empty area, or
    // taken out again by an undo, has no Fabric object to update (or one too
    // many), so it is a rebuild too.
    const currentPhotoSig = editingCanvas.frames.map(photoKey).join('|');

    // An empty print area that asks for an image: the words alone, so no guide or
    // tint round it. A vector design has no main photo, so its prompt goes once
    // the customer adds anything (a template's decoration does not count).
    const showsPrompt = (idx: number) => {
      const state = editingCanvas.frames[idx];
      if (!onUploadPromptRef.current || !state || !isEmptyFrame(state)) return false;
      return !(layout?.vectorOutput && editingCanvas.overlays.some(o => !o.templateId));
    };
    const needsFullRebuild =
      currentOverlayCount !== prevOverlayCountRef.current ||
      currentFrameCount !== prevFrameCountRef.current ||
      currentTypeSig !== prevOverlayTypesRef.current ||
      currentLayoutName !== prevLayoutNameRef.current ||
      currentFillSig !== prevFillSigRef.current ||
      currentPhotoSig !== prevPhotoSigRef.current;

    const transformChanged = isTransforming !== prevIsTransformingRef.current;

    prevOverlayCountRef.current = currentOverlayCount;
    prevFrameCountRef.current = currentFrameCount;
    prevOverlayTypesRef.current = currentTypeSig;
    prevLayoutNameRef.current = currentLayoutName;
    prevIsTransformingRef.current = isTransforming;
    prevFillSigRef.current = currentFillSig;
    prevPhotoSigRef.current = currentPhotoSig;

    // ── Canvas Build Debug Summary (dev only) ───────────────────────────────
    // Gated explicitly: `log()` is a no-op in prod but JS still evaluates the
    // arguments at the call site — JSON.stringify(layout) and the per-frame
    // forEach below would otherwise run on every editingCanvas tick (i.e.
    // every keystroke + every drag frame). For a 12-frame layout that's
    // ~0.5–2 ms of pure dead computation per effect run.
    if (_DEV) {
      const _pxPerMm = canvasW / (layout?.canvas?.widthMm || 1);
      logGroupCollapsed(
        `[FabricEditor] Render | canvas=${canvasW}×${canvasH}px | frames=${editingCanvas.frames.length} | overlays=${editingCanvas.overlays.length} | needsFullRebuild=${needsFullRebuild}`,
      );
      log('Canvas logical WxH (used):', canvasW, '×', canvasH,
        '| from props:', canvasWidth, '×', canvasHeight,
        '| from layout.canvas:', layout?.canvas?.width, '×', layout?.canvas?.height);
      log('layout.canvas object:', JSON.stringify(layout?.canvas));
      log('pxPerMm:', _pxPerMm.toFixed(3), '(canvasW / widthMm =', canvasW, '/', layout?.canvas?.widthMm, ')');
      log('layout.frames:', JSON.stringify(layout?.frames));
      if (Array.isArray(layout?.frames) && layout.frames.length > 0) {
        (layout.frames as Array<{ x: number; y: number; width: number; height: number }>).forEach((f, i: number) => {
          const _isP = f.width <= 1 && f.height <= 1;
          const _fx = _isP ? f.x * canvasW : f.x;
          const _fy = _isP ? f.y * canvasH : f.y;
          const _fw = _isP ? f.width * canvasW : f.width;
          const _fh = _isP ? f.height * canvasH : f.height;
          log(
            `  Frame[${i}]: isPercent=${_isP}`,
            `| raw=(x:${f.x}, y:${f.y}, w:${f.width}, h:${f.height})`,
            `| px=(x:${_fx.toFixed(1)}, y:${_fy.toFixed(1)}, w:${_fw.toFixed(1)}, h:${_fh.toFixed(1)})`,
            `| % of canvas: ${(_fw / canvasW * 100).toFixed(1)}% wide × ${(_fh / canvasH * 100).toFixed(1)}% tall`,
          );
        });
      }
      logGroupEnd();
    }
    // ─────────────────────────────────────────────────────────────────────────

    if (!needsFullRebuild) {
      // ── #3 In-place property update ─────────────
      if (_DEV) {
        log(
          `[FabricEditor] ↻ In-place update | canvas=${canvasW}×${canvasH}px | transformChanged=${transformChanged} | isTransforming=${isTransforming} | frames=${editingCanvas.frames.length} | overlays=${editingCanvas.overlays.length}`,
        );
      }
      const objs = fc.getObjects();

      // ✅ Update paper overlay in-place if transform status changed
      const paperObj = objs.find((o: any) => o[PAPER_KEY]) as Path;
      if (paperObj) {
        if (transformChanged || !paperObj.path) {
          // Use Path constructor to parse string into array of commands to avoid TypeError in toDataURL/toJSON
          const updatedPath = getPaperPath();
          if (_DEV) log(`  [Paper In-place] transformChanged=${transformChanged} | path (first 80 chars): "${updatedPath.substring(0, 80)}..."`);
          const tempPath = new Path(updatedPath);
          paperObj.set({ path: tempPath.path });
        }
        paperObj.set({
          fill: seeThrough ? 'transparent' : (editingCanvas.paperColor || '#ffffff'),
          shadow: isTransforming 
            ? new Shadow({ color: 'rgba(0,0,0,0.15)', blur: 25, offsetX: 0, offsetY: 0 }) 
            : undefined,
        });
      }

      // ✅ The bleed strip is always there (soft when idle, rose while a photo is
      // being moved); its dashed line shows only while a photo is being moved
      objs.forEach((o: any) => {
        if (o[BLEED_KEY]) {
          if (_DEV) log(`  [Bleed update] Frame[${o.__frameIdx ?? '?'}] dragging=${isTransforming}`);
          o.set(o.__bleedStrip
            ? { visible: true, ...bleedStripLook(isTransforming, editingCanvas.paperColor, seeThrough) }
            : { visible: isTransforming, opacity: 0.8 });
        }
        if (o[SAFE_KEY]) {
          const _safeOpacity = isTransforming ? SAFE_GUIDE_DRAG_OPACITY : SAFE_GUIDE_OPACITY;
          if (_DEV) log(`  [SafeZone update] Frame[${o.__frameIdx ?? '?'}] opacity=${_safeOpacity}`);
          o.set({ visible: !layout?.vectorOutput && !showsPrompt(o.__frameIdx), opacity: _safeOpacity });
        }
      });

      // Whatever a hand is moving, sizing or turning keeps the place the hand
      // has given it: the saved values are from before the gesture, and this
      // update also runs in the middle of one (the first move sets
      // isTransforming, the preview refresh follows every change by 80 ms).
      // The release saves the object and runs this again. See objectInHand.
      // Not during a two-finger pinch: that gesture is the editor's own and
      // sizes the photo through the saved design, so the canvas must follow
      // the design. Fabric knows one finger only, and when both land in the
      // same instant it starts a drag with the first, which is not a hold.
      const inHand = gestureActiveRef.current ? null : objectInHand(fc);

      // Items selected together are held by their group in the group's own
      // coordinates, so the saved places cannot be written onto them as they
      // stand. A group under the pointer (pressed, or being moved) is left
      // alone like any object in the hand: the release saves it and runs this
      // again. Any other group is let go of, its items take the saved design,
      // and the same items are selected together again below.
      const group = activeGroup(fc);
      const groupHeld = !!group && transformTarget(fc) === group;
      const regroup = group && !groupHeld ? groupMemberIndices(group) : null;
      if (regroup) quietDiscard(fc);

      const overlayObjs = objs
        .filter((o: any) => typeof o.__overlayIdx === 'number')
        .sort((a: any, b: any) => a.__overlayIdx - b.__overlayIdx);

      editingCanvas.overlays.forEach((overlay, idx) => {
        const obj = overlayObjs.find((o: any) => o.__overlayIdx === idx);
        if (obj && obj !== inHand && !(groupHeld && obj.group === group)) {
          applyOverlayToObject(obj, overlay, canvasW, canvasH);
          obj.setCoords();
        }
      });

      const bgObj = objs.find((o: any) => o[BG_KEY]);
      if (bgObj) bgObj.set({ fill: seeThrough ? '#ffffff' : (editingCanvas.bgColor || '#ffffff') });

      const frameObjs = objs
        .filter((o: any) => o.__fabricEditor === 'frame')
        .sort((a: any, b: any) => a.__frameIdx - b.__frameIdx);

      editingCanvas.frames.forEach((frameState, idx) => {
        const img = frameObjs.find((o: any) => o.__frameIdx === idx) as FabricImage;
        if (!img) return;

        const clip = img.__clipRect;
        if (!clip) return;

        const imgW = img.width!;
        const imgH = img.height!;
        let scale = frameState.scale;

        if (frameState.fitMode === 'contain' || frameState.fitMode === 'cover') {
          // Rotation-aware, exactly as the initial build and the thumbnail
          // renderer compute it — see frameBaseScale.
          scale = frameBaseScale(
            imgW, imgH, frameState.rotation || 0, clip.fw, clip.fh, frameState.fitMode,
          ) * frameState.scale;
        }

        const { effW, effH } = rotatedBounds(imgW, imgH, frameState.rotation || 0);
        const imgX = clip.fx + (clip.fw - effW * scale) / 2 + frameState.offset.x;
        const imgY = clip.fy + (clip.fh - effH * scale) / 2 + frameState.offset.y;

        if (_DEV) {
          log('Frame Image Calculation (In-place Update):', {
            frameState, clip, imgW, imgH, effW, effH, scale, imgX, imgY,
            left: imgX + (effW * scale) / 2,
            top: imgY + (effH * scale) / 2,
          });
        }

        if (img !== inHand) {
          img.set({
            left: imgX + (effW * scale) / 2,
            top: imgY + (effH * scale) / 2,
            scaleX: scale, scaleY: scale,
            angle: frameState.rotation,
          });
        }
        updateRelativeClipPath(img, clip.fx, clip.fy, clip.fw, clip.fh);
        keepWrapClipCorner(img);
        img.setCoords();

        // The fill is a picture of the photo at the quarter turn nearest to
        // how it stood when it was drawn. Turning the photo past the next one
        // redraws it, as the thumbnail and the print do.
        const fillTurn = nearestQuarterTurn(frameState.rotation || 0);
        const oldFill = objs.find(o => o.__fabricEditor === 'frameFill' && o.__frameIdx === idx);
        if (oldFill && oldFill.__fillRotation !== fillTurn) {
          const newFill = buildFrameFill(
            fillStateFor(frameState, seeThrough), { fx: clip.fx, fy: clip.fy, fw: clip.fw, fh: clip.fh, fr: clip.fr ?? 0 }, imgW, imgH,
            img.getElement() as CanvasImageSource, editingCanvas.paperColor,
          );
          fc.remove(oldFill);
          if (newFill) {
            newFill.__fabricEditor = 'frameFill';
            newFill.__frameIdx = idx;
            newFill.__fillRotation = fillTurn;
            fc.add(newFill);
            fc.moveObjectTo(newFill, fc.getObjects().indexOf(img));
          }
        }

        // The ring of a print that wraps mirrors the print area, so it is
        // redrawn once the photo has been moved, sized, turned or refilled:
        // when the move ends, not on every frame of it.
        const oldWrap = fc.getObjects().find(o => o.__fabricEditor === 'frameWrap' && o.__wrapIdx === idx);
        const wrapSig = wrapSignature(frameState, editingCanvas.paperColor);
        const waiting = wrapTimersRef.current.get(idx);
        if (waiting !== undefined) {
          clearTimeout(waiting);
          wrapTimersRef.current.delete(idx);
        }
        if (oldWrap && img.__wrapOuter && !isTransforming && oldWrap.__wrapSig !== wrapSig) {
          const outer = img.__wrapOuter;
          const face = { fx: clip.fx, fy: clip.fy, fw: clip.fw, fh: clip.fh, fr: clip.fr ?? 0 };
          const placed = {
            el: img.getElement() as CanvasImageSource, imgW, imgH,
            cx: imgX + (effW * scale) / 2, cy: imgY + (effH * scale) / 2, scale, rotation: frameState.rotation || 0,
          };
          const fill = fillStateFor(frameState, seeThrough);
          const paper = editingCanvas.paperColor;
          wrapTimersRef.current.set(idx, setTimeout(() => {
            wrapTimersRef.current.delete(idx);
            // The canvas may have been rebuilt, or the photo replaced, while this waited.
            const stale = fc.getObjects().find(o => o.__fabricEditor === 'frameWrap' && o.__wrapIdx === idx);
            if (!stale || !fc.getObjects().includes(img)) return;
            const newWrap = buildBleedWrap(fill, outer, face, placed, paper, 1);
            const at = fc.getObjects().indexOf(stale);
            fc.remove(stale);
            stale.dispose();
            if (newWrap) {
              newWrap.__fabricEditor = 'frameWrap';
              newWrap.__wrapIdx = idx;
              newWrap.__wrapSig = wrapSig;
              fc.add(newWrap);
              fc.moveObjectTo(newWrap, at);
            }
            fc.requestRenderAll();
          }, WRAP_REDRAW_DELAY_MS));
        }
      });

      if (regroup) reportGroup(formGroup(fc, regroup));

      fc.requestRenderAll();
      return;
    }

    // ── Full structural rebuild ──────────────────────────────────────────
    const gen = ++buildGenRef.current;
    // Every object is about to be replaced: no ring is left waiting to be redrawn.
    wrapTimersRef.current.forEach(clearTimeout);
    wrapTimersRef.current.clear();

    // A group is let go of quietly: the same items are selected together
    // again once the canvas is rebuilt, and the sidebar keeps showing them.
    if (activeGroup(fc)) quietDiscard(fc);
    groupAnchorRef.current = null;
    fc.getObjects().forEach(o => fc.remove(o));
    fc.discardActiveObject();
    fc.backgroundColor = 'transparent';
    fc.set({ renderOnAddRemove: false });

    if (_DEV) {
      logGroup(`[FabricEditor] 🔨 Full Rebuild (gen=${gen}) | canvas=${canvasW}×${canvasH}px | frames=${editingCanvas.frames.length} | overlays=${editingCanvas.overlays.length}`);
      log('bgColor:', editingCanvas.bgColor || '#ffffff', '| paperColor:', editingCanvas.paperColor || '#ffffff');
      log('layout.canvas:', JSON.stringify(layout?.canvas));
      log('layout.maskUrl:', layout?.maskUrl ?? '(none)');
    }

    let zIndex = 0;

    const bgRect = new Rect({
      left: 0, top: 0,
      originX: 'left', originY: 'top',
      width: canvasW, height: canvasH,
      fill: seeThrough ? '#ffffff' : (editingCanvas.bgColor || '#ffffff'),
      selectable: false, evented: false,
    });
    bgRect.__bgLayer = true;
    fc.add(bgRect);
    fc.moveObjectTo(bgRect, zIndex++); 

    const frames = layout?.frames?.length > 0
      ? layout.frames
      : [{ x: 0, y: 0, width: canvasW, height: canvasH }];

    const frameZStart = zIndex; 
    
    // ── Guide lines ─────────────────────────
    // A stored print area already includes its bleed, so the photo fills it
    // to the edge and that edge is where the print ends (windowGuidesPx in
    // lib/print-sheet.ts). Green marks what stays in view. While the photo
    // is being moved, rose marks the print edge and the strip between the
    // two is tinted: printed, but hidden under a frame, trimmed off or
    // wrapped round a side. Until 2026-12-01 green sat on the print edge and
    // rose a further bleed outside it, where nothing prints.
    const guideStroke = 2 * guideScale;
    const safeStroke = 5 * guideScale;
    const guidesFor = (frameSpec: any) => windowGuidesPx(
      frameSpec, { width: canvasW, height: canvasH }, canvasW / (layout?.canvas?.widthMm || 1),
    );

    // ── Safe Areas ──────────────────────────
    frames.forEach((frameSpec: any, frameIdx: number) => {
      const g = guidesFor(frameSpec);
      if (_DEV) log(`  [SafeZone Frame ${frameIdx}]`, g);

      // ✅ Safe Zone Guide. Without a bleed the visible window IS the print
      // edge, so the line is drawn inside it like the rose one; centred on
      // that edge, its outer half would be under the paper overlay.
      const sr = guideOutline(
        g.visible, g.visibleRadius, safeStroke, SAFE_ZONE_COLOR, [6 * guideScale, 6 * guideScale], g.bleedPx <= 0,
        // A vector layout takes no photo, so there is no safe area to mark.
        { opacity: isTransforming ? SAFE_GUIDE_DRAG_OPACITY : SAFE_GUIDE_OPACITY, visible: !layout?.vectorOutput && !showsPrompt(frameIdx) },
      );
      sr.__safeLayer = true;
      sr.__frameIdx = frameIdx;
      fc.add(sr);
    });

    // ── Bleed Zones ──────────────────────────
    frames.forEach((frameSpec: any, frameIdx: number) => {
      const g = guidesFor(frameSpec);
      if (g.bleedPx <= 0) return;
      if (_DEV) log('Bleed Zone Calculation:', { frameSpec, canvasW, canvasH, ...g });

      // The strip: everything between the print edge and the visible window.
      const strip = new Path(
        (roundedRectSubpath(tenth(g.print.x), tenth(g.print.y), tenth(g.print.width), tenth(g.print.height), tenth(g.printRadius))
          + roundedRectSubpath(tenth(g.visible.x), tenth(g.visible.y), tenth(g.visible.width), tenth(g.visible.height), tenth(g.visibleRadius))).trim(),
        {
          left: tenth(g.print.x), top: tenth(g.print.y), originX: 'left', originY: 'top',
          ...bleedStripLook(isTransforming, editingCanvas.paperColor, seeThrough), fillRule: 'evenodd', strokeWidth: 0,
          selectable: false, evented: false, visible: true,
        },
      );
      strip.__bleedStrip = true;
      // ✅ Bleed Zone Guide: on the print edge, drawn inside it so the paper overlay cannot hide it
      const br = guideOutline(
        g.print, g.printRadius, guideStroke, BLEED_ZONE_COLOR, [6 * guideScale, 4 * guideScale], true,
        { opacity: 0.8, visible: isTransforming },
      );
      for (const o of [strip, br]) {
        o.__bleedLayer = true;
        o.__frameIdx = frameIdx;
        fc.add(o);
      }
    });

    const loadFramePromises = editingCanvas.frames.map(async (frameState, frameIdx) => {
      const frameSpec = frames[frameIdx];
      if (!frameSpec || !frameState) return;
      const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
      // The saved frame: the print area plus its bleed.
      const boxX = isPercent ? frameSpec.x * canvasW : frameSpec.x;
      const boxY = isPercent ? frameSpec.y * canvasH : frameSpec.y;
      const boxW = isPercent ? frameSpec.width * canvasW : frameSpec.width;
      const boxH = isPercent ? frameSpec.height * canvasH : frameSpec.height;
      const pxPerMm = canvasW / (layout?.canvas?.widthMm || 1);
      const boxR = Math.min(boxW / 2, boxH / 2, frameRadiusMm(frameSpec) * pxPerMm);
      // Where the photo is fitted and clipped: the saved frame, or on a print
      // that wraps (printSheet.bleedFill 'blur', a canvas on a bar) the print
      // area inside it, with the bleed round it drawn as a blurred mirror of
      // that print area (buildBleedWrap).
      const guides = wrapGuidesPx(layout?.printSheet, layout?.canvas, frameSpec, canvasW, canvasH);
      const wrapOuter: FrameGeom | null = guides
        ? { fx: guides.print.x, fy: guides.print.y, fw: guides.print.width, fh: guides.print.height, fr: guides.printRadius }
        : null;
      const fx = guides ? guides.visible.x : boxX;
      const fy = guides ? guides.visible.y : boxY;
      const fw = guides ? guides.visible.width : boxW;
      const fh = guides ? guides.visible.height : boxH;
      const fr = guides ? guides.visibleRadius : boxR;
      const imgSource = frameState.originalFile ? getFileUrl(frameState.originalFile) : (frameState as FrameState & { url?: string }).url;
      if (!imgSource) return;
      try {
        const img = await FabricImage.fromURL(imgSource, { crossOrigin: 'anonymous' });
        if (buildGenRef.current !== gen) return;
        const imgW = img.width!;
        const imgH = img.height!;
        const rot = frameState.rotation || 0;
        const { effW, effH } = rotatedBounds(imgW, imgH, rot);

        let scale = frameState.scale;
        if (frameState.fitMode === 'contain' || frameState.fitMode === 'cover') {
          scale = frameBaseScale(imgW, imgH, rot, fw, fh, frameState.fitMode) * frameState.scale;
        }
        img.__clipRect = { fx, fy, fw, fh };
        const w = effW * scale;
        const h = effH * scale;
        const imgX = fx + (fw - w) / 2 + frameState.offset.x;
        const imgY = fy + (fh - h) / 2 + frameState.offset.y;

        // ✅ Add clipPath to images in editor for robust circular/rounded layout support
        const clipRect = new Rect({
          left: 0, top: 0, width: fw, height: fh,
          originX: 'center', originY: 'center',
          rx: fr, ry: fr,
        });

        img.set({
          left: imgX + w / 2, top: imgY + h / 2,
          originX: 'center', originY: 'center',
          scaleX: scale, scaleY: scale, angle: rot,
          selectable: true, hasControls: true,
          cornerColor: '#6366f1', cornerSize: 12, cornerStyle: 'circle',
          transparentCorners: false, borderColor: '#6366f1',
          clipPath: clipRect,
        });
        updateRelativeClipPath(img, fx, fy, fw, fh);
        img.__fabricEditor = 'frame';
        img.__frameIdx = frameIdx;
        fc.add(img);
        fc.moveObjectTo(img, frameZStart + frameIdx);

        // Fill sides (blur/border) behind the photo,
        // built by the SAME shared helper as the thumbnail/print renderer
        // (frame-fill.ts) so the live editor can't drift from the output.
        // Added here (float to top); final z-order is set in the Promise.all
        // below, relative to each photo — see "Fill z-order".
        const _geom = { fx, fy, fw, fh, fr };
        const fillObj = buildFrameFill(
          fillStateFor(frameState, seeThrough), _geom, imgW, imgH,
          img.getElement() as CanvasImageSource, editingCanvas.paperColor,
        );
        img.__clipRect = { fx, fy, fw, fh, fr };
        if (fillObj) {
          fillObj.__fabricEditor = 'frameFill';
          fillObj.__frameIdx = frameIdx;
          fillObj.__fillRotation = nearestQuarterTurn(frameState.rotation || 0);
          fc.add(fillObj);
        }
        // The ring of a print that wraps: behind the fill and the photo
        // (slotted there with them once every load has settled). It carries
        // its print area as __wrapIdx, never __frameIdx: the selection looks
        // a print area's object up by __frameIdx alone and would pick the ring.
        img.__wrapOuter = wrapOuter ?? undefined;
        keepWrapClipCorner(img);
        if (wrapOuter) {
          const wrapObj = buildBleedWrap(
            fillStateFor(frameState, seeThrough), wrapOuter, _geom,
            { el: img.getElement() as CanvasImageSource, imgW, imgH, cx: imgX + w / 2, cy: imgY + h / 2, scale, rotation: rot },
            editingCanvas.paperColor, 1,
          );
          if (wrapObj) {
            wrapObj.__fabricEditor = 'frameWrap';
            wrapObj.__wrapIdx = frameIdx;
            wrapObj.__wrapSig = wrapSignature(frameState, editingCanvas.paperColor);
            fc.add(wrapObj);
          }
        }
      } catch (err) { console.error(err); }
    });

    // ── Center Guides & Grid ──
    const centerGuides = createCenterGuides(canvasW, canvasH);
    centerGuides.forEach((g, i) => {
      g.__guideLayer = true; g.visible = false; fc.add(g);
      fc.moveObjectTo(g, 1 + frames.length + i);
    });
    const gridLines = createGridLines(canvasW, canvasH, 50); 
    gridLines.forEach((l, i) => {
      l.__gridLayer = true; l.visible = false; fc.add(l);
      fc.moveObjectTo(l, 1 + frames.length + centerGuides.length + i);
    });
    const guidesCount = centerGuides.length + gridLines.length;

    // ── Paper Overlay ──
    const _paperPathStr = getPaperPath();
    if (_DEV) {
      log(
        `  [Paper Overlay] fill=${editingCanvas.paperColor || '#ffffff'} | fillRule=evenodd | isTransforming=${isTransforming}`,
        `| path (first 120 chars): "${_paperPathStr.substring(0, 120)}..."`,
      );
    }
    const paperOverlay = new Path(_paperPathStr, {
      left: 0, top: 0, originX: 'left', originY: 'top',
      fill: seeThrough ? 'transparent' : (editingCanvas.paperColor || '#ffffff'),
      selectable: false, evented: false, fillRule: 'evenodd',
      shadow: isTransforming 
        ? new Shadow({ color: 'rgba(0,0,0,0.15)', blur: 25, offsetX: 0, offsetY: 0 }) 
        : undefined
    });
    paperOverlay.__paper = true;
    fc.add(paperOverlay);
    log(`  [Paper Overlay] added to canvas | path commands: ${(paperOverlay.path as unknown[] | undefined)?.length ?? 'n/a'}`);
    const paperOverlayZ = 1 + frames.length + guidesCount + (frames.length * 2);
    fc.moveObjectTo(paperOverlay, paperOverlayZ);

    // ── Frame shape outlines — visible boundary indicator ────────────────────
    // Stroke-only rects drawn above the paper mask so the product shape is
    // always visible regardless of bg/paper color. No fill, no shadow, no glow.
    const outlineStrokeW = Math.max(1, Math.round(canvasW * 0.0025));
    frames.forEach((frameSpec: any, frameIdx: number) => {
      const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
      const fx = isPercent ? frameSpec.x * canvasW : frameSpec.x;
      const fy = isPercent ? frameSpec.y * canvasH : frameSpec.y;
      const fw = isPercent ? frameSpec.width * canvasW : frameSpec.width;
      const fh = isPercent ? frameSpec.height * canvasH : frameSpec.height;
      const pxPerMm = canvasW / (layout?.canvas?.widthMm || 1);
      const fr = Math.min(fw / 2, fh / 2, frameRadiusMm(frameSpec) * pxPerMm);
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
      outlineRect.__outlineLayer = true;
      fc.add(outlineRect);
      fc.moveObjectTo(outlineRect, paperOverlayZ + 1);
      // No cut-away tint on an empty area: with nothing to cut, it reads as a box.
      const shade = showsPrompt(frameIdx) ? null : makeCutAwayShade({ fx, fy, fw, fh, fr }, seeThrough);
      if (shade) {
        shade.__outlineLayer = true;
        fc.add(shade);
        fc.moveObjectTo(shade, paperOverlayZ + 1);
      }
    });

    // ── Overlays ──
    const overlayZStart = paperOverlayZ + 1;
    const loadOverlayPromises = editingCanvas.overlays.map(async (overlay, oIdx) => {
      let fabricObj: FabricObject | null = null;
      if (overlay.type === 'text') {
        const left = (overlay.x / 100) * canvasW;
        const top = (overlay.y / 100) * canvasH;
        if (_DEV) log('Text Overlay Calculation (Full Rebuild):', { overlay, left, top });
        // The box the text wraps in is saved on the overlay (80% of the canvas
        // when it has none) and words are never broken inside, so the thumbnail
        // and the print, which follow the same rules, wrap on the same words.
        fabricObj = new Textbox(canvasText(overlay.text), {
          left, top,
          originX: textOriginX(overlay.textAlign),
          originY: 'center', fontSize: overlay.fontSize, fill: overlay.color || '#000000',
          fontFamily: overlayFontStack(overlay.fontFamily), textAlign: (overlay.textAlign || 'center') as Textbox['textAlign'],
          width: textBoxWidthPx(overlay, canvasW), editable: true,
          cornerColor: '#6366f1', cornerSize: 14, cornerStyle: 'circle', transparentCorners: false, borderColor: '#f97316',
          angle: overlay.rotation || 0,
        });
        hideTextBoxVerticalHandles(fabricObj as Textbox);
        fabricObj.__fabricEditor = 'text';
      } else if (overlay.type === 'arcText') {
        fabricObj = new ArcTextObject(ringDrawing(overlay, canvasW, canvasH), { borderColor: '#f97316' });
        fabricObj.__fabricEditor = 'arcText';
      } else if (overlay.type === 'shape') {
        fabricObj = makeShapeObject(overlay, canvasW, canvasH);
        if (fabricObj) {
          if (_DEV) log('Shape Overlay Calculation (Full Rebuild):', { overlay, fabricObj });
          fabricObj.__fabricEditor = 'shape';
        }
      } else if (overlay.type === 'image') {
        try {
          const img = await FabricImage.fromURL(ownIconUrl(overlay.src), { crossOrigin: 'anonymous' });
          if (buildGenRef.current !== gen) return;
          const left = (overlay.x / 100) * canvasW;
          const top = (overlay.y / 100) * canvasH;
          log('Image Overlay Calculation (Full Rebuild):', { overlay, left, top });
          img.set({
            left, top,
            originX: 'left', originY: 'top', scaleX: ((overlay.width / 100) * canvasW) / (img.width || 1), scaleY: ((overlay.height / 100) * canvasH) / (img.height || 1),
            angle: overlay.rotation || 0, opacity: overlay.opacity ?? 1,
            cornerColor: '#6366f1', cornerSize: 14, cornerStyle: 'circle', transparentCorners: false, borderColor: '#10b981',
            // A template's full-sheet artwork covers the photos with transparent
            // holes: a click on a hole must reach the photo (or the paper, to
            // pan), not select the sheet. Its opaque parts still select it.
            perPixelTargetFind: overlay.label === ARTWORK_LABEL,
          });
          img.__fabricEditor = 'image'; img.__overlayIdx = oIdx;
          fc.add(img); fc.moveObjectTo(img, overlayZStart + oIdx);
          return;
        } catch (err) { console.error(err); return; }
      }
      if (fabricObj) {
        fabricObj.__overlayIdx = oIdx; fc.add(fabricObj); fc.moveObjectTo(fabricObj, overlayZStart + oIdx);
      }
    });

    // ── Masks ──
    // Two slots, both above photos and overlays: the artwork (inside the
    // bleed area, printed) and the frame picture (outside it, preview only)
    // on top of it, whatever order the two files arrive in.
    const { frameMaskUrl, artworkMaskUrl } = resolveMaskSlots(layout);
    // crossOrigin, as in fabric-renderer.ts: the mask is served from the CDN,
    // and without it the picture taints the canvas, so every toDataURL throws.
    //
    // On a see-through layout (printSheet.background 'transparent') the frame
    // picture is the product itself: it goes UNDER everything, just above the
    // white base, and shows wherever the customer placed nothing. It is drawn
    // on top as well only on a Bleed area print, with the bleed area cut out
    // of it, hiding whatever the print file leaves out (engine.py _mock_image).
    const seeThroughBox = seeThrough
      ? seeThroughPrintBoxPx(layout?.printSheet, { width: canvasW, height: canvasH }, frames, layout?.canvas?.width)
      : null;
    const loadMask = (src: string, role: 'artwork' | 'frame' | 'product') => FabricImage.fromURL(src, { crossOrigin: 'anonymous' }).then(maskImg => {
      if (fc !== fabricRef.current || buildGenRef.current !== gen) return;
      const scaleX = canvasW / maskImg.width!;
      const scaleY = canvasH / maskImg.height!;
      log(
        `  [Mask:${role}] Loaded: naturalSize=${maskImg.width}×${maskImg.height}px`,
        `→ scaled to ${canvasW}×${canvasH}px (scaleX=${scaleX.toFixed(3)}, scaleY=${scaleY.toFixed(3)})`,
      );
      maskImg.set({
        left: 0, top: 0, originX: 'left', originY: 'top', scaleX, scaleY,
        selectable: false, evented: false, opacity: 1,
        // Hidden until the stack has settled and it can be put at the bottom.
        visible: role !== 'product',
      });
      if (role === 'frame' && seeThroughBox) {
        maskImg.clipPath = new Rect({
          left: seeThroughBox.x, top: seeThroughBox.y, width: seeThroughBox.width, height: seeThroughBox.height,
          originX: 'left', originY: 'top', absolutePositioned: true, inverted: true,
        });
      }
      maskImg.__fabricEditor = 'mask'; maskImg.__maskRole = role; fc.add(maskImg);
    });
    if (artworkMaskUrl) log(`  [Mask:artwork] Loading from: ${artworkMaskUrl}`);
    if (frameMaskUrl) log(`  [Mask:frame] Loading from: ${frameMaskUrl}`);
    if (!artworkMaskUrl && !frameMaskUrl) log('  [Mask] No mask in either slot — skipping mask overlay');
    const maskPromise = Promise.all([
      artworkMaskUrl ? loadMask(artworkMaskUrl, 'artwork') : Promise.resolve(),
      frameMaskUrl && (!seeThrough || seeThroughBox) ? loadMask(frameMaskUrl, 'frame') : Promise.resolve(),
      frameMaskUrl && seeThrough ? loadMask(frameMaskUrl, 'product') : Promise.resolve(),
    ]).then(() => {
      if (fc !== fabricRef.current || buildGenRef.current !== gen) return;
      for (const role of ['artwork', 'frame'] as const) {
        fc.getObjects()
          .filter(o => o.__fabricEditor === 'mask' && o.__maskRole === role)
          .forEach(o => fc.bringObjectToFront(o));
      }
    });

    Promise.all([...loadFramePromises, ...loadOverlayPromises, maskPromise]).then(() => {
      if (fc !== fabricRef.current || buildGenRef.current !== gen) return;

      // ── Fill z-order ──────────────────────────────────────────────
      // Slot each frame's fill directly BELOW its photo, using the photo's LIVE
      // index so we never disturb the carefully ordered guide / paper / outline /
      // mask layers stacked above the frames.
      const findFramePhoto = (idx: number | undefined) => fc.getObjects().find(
        (o: any) => o.__fabricEditor === 'frame' && o.__frameIdx === idx,
      );
      fc.getObjects()
        .filter((o: any) => o.__fabricEditor === 'frameFill')
        .forEach((fill) => {
          const photo = findFramePhoto(fill.__frameIdx);
          if (photo) fc.moveObjectTo(fill, fc.getObjects().indexOf(photo));
        });
      // The ring of a print that wraps goes under its photo's fill, or under
      // the photo when there is none.
      fc.getObjects()
        .filter(o => o.__fabricEditor === 'frameWrap')
        .forEach((ring) => {
          const under = fc.getObjects().find(o => o.__fabricEditor === 'frameFill' && o.__frameIdx === ring.__wrapIdx)
            ?? findFramePhoto(ring.__wrapIdx);
          if (under) fc.moveObjectTo(ring, fc.getObjects().indexOf(under));
        });

      // The prompt of an empty print area: over the paper and guides, under
      // everything the customer has added (restacked just below).
      editingCanvas.frames.forEach((_, idx) => {
        if (frames[idx] && showsPrompt(idx)) fc.add(...makeUploadPrompt(guidesFor(frames[idx]).visible, idx));
      });

      // ── Overlay z-order ────────────────────────────────────────────────────
      // Overlays were slotted at overlayZStart + index as they were built, but
      // an image overlay arrives later than the text and shapes, and when its
      // planned index is past the end of the stack at that moment Fabric
      // appends it on top: whichever image loaded last sat above everything
      // and took every click meant for the text drawn over it. Re-stack them
      // in layer order now that every load has settled, with the masks back
      // on top of them.
      fc.getObjects()
        .filter((o: any) => typeof o.__overlayIdx === 'number')
        .sort((a: any, b: any) => a.__overlayIdx - b.__overlayIdx)
        .forEach(o => fc.bringObjectToFront(o));
      for (const role of ['artwork', 'frame'] as const) {
        fc.getObjects()
          .filter(o => o.__fabricEditor === 'mask' && o.__maskRole === role)
          .forEach(o => fc.bringObjectToFront(o));
      }
      // The product picture of a see-through layout: directly above the
      // white base, under every photo, fill, guide and overlay.
      fc.getObjects()
        .filter(o => o.__fabricEditor === 'mask' && o.__maskRole === 'product')
        .forEach(o => {
          const base = fc.getObjects().findIndex(b => b.__bgLayer);
          fc.moveObjectTo(o, base + 1);
          o.set({ visible: true });
        });

      // The bleed ring sits outside the frame, where the paper layer is drawn
      // over it at rest, so it is brought to the front once the stack is built.
      fc.getObjects().filter((o: any) => o[BLEED_KEY]).forEach(o => fc.bringObjectToFront(o));

      logGroupEnd(); // close 🔨 Full Rebuild group
      const { width: cW, height: cH } = containerSize;
      if (cW > 0 && cH > 0) fitZoomRef.current = centerCanvasViewport(fc, cW, cH, canvasW, canvasH, viewZoom);
      
      // The photo, never the fill, guide or bleed layer that shares its
      // print area's index (objectForLayer).
      const objs = fc.getObjects();
      // Items that were selected together are selected together again.
      // When they no longer can be (one was deleted), the sidebar is told.
      const wanted = groupIndices(editingCanvas.overlays, selectedGroup ?? []);
      const regrouped = wanted.length > 0 ? formGroup(fc, wanted) : null;
      if ((selectedGroup?.length ?? 0) > 0) reportGroup(regrouped);
      let targetObj = regrouped ? undefined : objectForLayer(objs, selectedLayer);
      // The page itself chosen (a click on the background, a group deleted)
      // stays chosen: the photo is picked for the customer only when nothing
      // was chosen at all.
      if (!regrouped && !targetObj && selectedLayer?.type !== 'canvas'
        && editingCanvas.frames.length === 1 && editingCanvas.overlays.length === 0) {
        targetObj = objectForLayer(objs, { type: 'frame', index: 0 });
        if (targetObj) onLayerSelect({ type: 'frame', index: 0 });
      }
      if (targetObj) fc.setActiveObject(targetObj);
      fc.renderAll();
    });
    // The smart-rebuild effect is keyed on canvas CONTENT (editingCanvas /
    // layout / dimensions / containerSize / isTransforming). Selection
    // (selectedLayer/onLayerSelect) and viewport (viewZoom/getPaperPath)
    // are intentionally NOT in the dep array — selection changes shouldn't
    // re-build the canvas, and viewport changes are handled by the
    // dedicated effect below (line ~905).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingCanvas, layout, canvasW, canvasH, getFileUrl, containerSize, isTransforming, fontsTick]);

  useEffect(() => {
    const fc = fabricRef.current;
    if (!fc || containerSize.width === 0) return;
    fitZoomRef.current = centerCanvasViewport(fc, containerSize.width, containerSize.height, canvasW, canvasH, viewZoom);
    fc.requestRenderAll();
  }, [viewZoom, canvasW, canvasH, containerSize]);

  // ── The canvas follows the sidebar's group ────────────────────────────────
  // The sidebar let go of the group (a Layers row picked, an item added), or
  // its items changed places in the list: select what it names now. A group
  // the customer makes on the canvas is reported up first and comes back
  // here as the same items, so this then has nothing to do. Declared after
  // the effect above that draws the design, so it sees the canvas up to date.
  const wantedGroupKey = groupIndices(editingCanvas.overlays, selectedGroup ?? []).join(',');
  useEffect(() => {
    const fc = fabricRef.current;
    if (!fc) return;
    const group = activeGroup(fc);
    if ((group ? groupMemberIndices(group).join(',') : '') === wantedGroupKey) return;
    // Under the pointer: the release reports what it holds.
    if (group && transformTarget(fc) === group) return;
    formGroup(fc, wantedGroupKey ? wantedGroupKey.split(',').map(Number) : []);
    fc.requestRenderAll();
  }, [wantedGroupKey, formGroup]);

  useEffect(() => {
    const fc = fabricRef.current;
    if (!fc) return;

    const handleModified = (e: any) => {
      // A pinch owns the transform — Fabric's stale object:modified from the
      // abandoned single-finger drag must not clobber the gesture result.
      if (gestureActiveRef.current) return;
      const target = e.target as FabricObject;
      if (target instanceof ActiveSelection) {
        // Several items moved together: the distance the group has gone since
        // it was formed from the saved design, added to each item's saved
        // place. Nothing else about an item changes (group-selection.ts).
        setIsTransforming(false);
        const anchor = groupAnchorRef.current;
        if (!anchor) return;
        const design = editingCanvasRef.current;
        const moved = shiftOverlays(
          design.overlays, anchor.at,
          ((target.left - anchor.left) / canvasW) * 100, ((target.top - anchor.top) / canvasH) * 100,
        );
        if (moved.some((o, i) => o.x !== design.overlays[i].x || o.y !== design.overlays[i].y)) {
          onCanvasChangeRef.current({ ...design, overlays: moved });
        }
        return;
      }
      if (!target || !target.__fabricEditor) return;
      const type = target.__fabricEditor as string;
      const current = editingCanvasRef.current;
      setIsTransforming(false);

      if (type === 'frame') {
        const idx = target.__frameIdx as number;
        const clip = target.__clipRect;
        if (!clip) return;
        const frameState = current.frames[idx];
        // target.scaleX is Fabric's ABSOLUTE scale on the native image; the
        // in-place update effect (and the slider) instead store/apply a
        // multiplier RELATIVE to the fit-mode base scale (baseScale *
        // frameState.scale — see the mirrored formula a few dozen lines
        // below). Corner-handle drags must invert the same formula or the
        // saved scale is off by a factor of baseScale, which the next
        // in-place update then reapplies — visually snapping the image back
        // and shifting it, since the offset WAS captured at the dragged size.
        const imgW = target.width ?? 1;
        const imgH = target.height ?? 1;
        const baseScale = frameBaseScale(
          imgW, imgH, target.angle ?? frameState.rotation, clip.fw, clip.fh, frameState.fitMode,
        );
        const newScale = baseScale > 0 && target.scaleX != null ? target.scaleX / baseScale : frameState.scale;
        const newOffsetX = (target.left ?? 0) - (clip.fx + clip.fw / 2);
        const newOffsetY = (target.top ?? 0) - (clip.fy + clip.fh / 2);
        const newFrames = current.frames.map((f, i) => i !== idx ? f : {
          ...f,
          scale: newScale,
          offset: { x: Math.abs(newOffsetX) < 8 ? 0 : newOffsetX, y: Math.abs(newOffsetY) < 8 ? 0 : newOffsetY },
          rotation: Math.round(target.angle ?? f.rotation)
        });
        onCanvasChangeRef.current({ ...current, frames: newFrames });
      } else {
        const idx = target.__overlayIdx as number;
        const geom = {
          left: target.left ?? 0, top: target.top ?? 0,
          width: target.width ?? 100, height: target.height ?? 100,
          scaleX: target.scaleX ?? 1, scaleY: target.scaleY ?? 1,
        };
        const rotation = Math.round(target.angle ?? 0);
        const newOverlays = current.overlays.map((o, i) => {
          if (i !== idx) return o;
          if (o.type === 'arcText') {
            // A ring is only moved: its place is its centre, nothing else is read back.
            return { ...o, x: Math.round(((target.left ?? 0) / canvasW) * 1000) / 10, y: Math.round(((target.top ?? 0) / canvasH) * 1000) / 10 };
          }
          if (o.type === 'text') {
            const t = target as Textbox;
            return { ...o, ...textBoxFromObject({ ...geom, fontSize: t.fontSize ?? o.fontSize }, canvasW, canvasH), rotation, text: t.text || o.text };
          }
          if (o.type === 'shape') {
            // A circle's left/top is its centre and a path's size is its scale
            // (lib/overlay-geometry.ts) — read the box back the way it was built.
            return { ...o, ...shapeBoxFromObject(geom, o.shapeType, canvasW, canvasH), rotation };
          }
          const newW = ((geom.width * geom.scaleX) / canvasW) * 100;
          const newH = ((geom.height * geom.scaleY) / canvasH) * 100;
          return {
            ...o, rotation,
            x: Math.round((geom.left / canvasW) * 1000) / 10, y: Math.round((geom.top / canvasH) * 1000) / 10,
            width: Math.round(newW * 10) / 10, height: Math.round(newH * 10) / 10,
          };
        });
        onCanvasChangeRef.current({ ...current, overlays: newOverlays });
      }
    };

    const handleSelection = (e: { e?: Event; selected?: FabricObject[] } = {}) => {
      // Several items selected together (Shift + click, Shift + drag a box):
      // only items that can be moved across the page stay in the group.
      const formed = activeGroup(fc);
      if (formed) {
        const overlays = editingCanvasRef.current.overlays;
        const { keep, drop } = splitGroupMembers(formed.getObjects(), overlays);
        if (drop.length > 0) {
          // Said only when a click asked for it. A drag box, and a click made
          // while the main photo happened to be the selected one, leave it out
          // without a word.
          const asked = isPress(e.e) ? drop.find(o => e.selected?.includes(o)) : undefined;
          const why = asked ? groupRefusal(asked, overlays) : null;
          if (why === 'mainPhoto' || why === 'artwork') onGroupRefusedRef.current?.(why);
          if (keep.length >= 2) {
            formed.remove(...drop);
          } else {
            // Nothing left to hold together: the one item that may be in a
            // group stays selected, else whatever was selected before.
            const stay = keep[0] ?? formed.getObjects().find(o => !e.selected?.includes(o)) ?? drop[0];
            quietDiscard(fc);
            if (stay) quietSelect(fc, stay);
          }
          fc.requestRenderAll();
        }
      }
      const group = activeGroup(fc);
      if (group) {
        holdGroup(group);
        reportGroup(group);
        return;
      }
      groupAnchorRef.current = null;
      reportGroup(null);

      const selected = fc.getActiveObject();
      if (!selected || !selected.__fabricEditor) {
        if (suppressSelectionEventsRef.current) return;
        onLayerSelect({ type: 'canvas', index: -1 }); return;
      }
      const type = selected.__fabricEditor;
      if (type === 'frame' && typeof selected.__frameIdx === 'number') {
        onLayerSelectRef.current({ type: 'frame', index: selected.__frameIdx });
      } else if ((type === 'text' || type === 'arcText' || type === 'shape' || type === 'image') && typeof selected.__overlayIdx === 'number') {
        onLayerSelectRef.current({ type, index: selected.__overlayIdx });
      }
    };

    const handleTextChanged = (e: any) => {
      const target = e.target as Textbox;
      if (!target || target.__overlayIdx === undefined || isEditingRef.current) return;
      const current = editingCanvasRef.current;
      const newOverlays = current.overlays.map((o, i) => (i !== target.__overlayIdx || o.type !== 'text') ? o : { ...o, text: target.text || o.text });
      onCanvasChangeRef.current({ ...current, overlays: newOverlays });
    };

    const hideGuides = () => {
      const objs = fc.getObjects();
      let changed = false;
      objs.forEach(obj => { if ((obj.__guideLayer || obj.__gridLayer) && obj.visible) { obj.set({ visible: false }); changed = true; } });
      if (changed) fc.requestRenderAll();
    };

    const handleMoving = (e: { target?: FabricObject } = {}) => {
      // Frame images carry an image-local clipPath that defines the visible
      // window through the frame. Fabric updates left/top in real time during
      // drag, so the clipPath (anchored at image-local origin) drifts with
      // the image — without recomputing it, the user sees the same cropped
      // center of the image throughout the drag instead of the image scrolling
      // through a fixed frame window.
      const target = e.target;
      if (target?.__fabricEditor === 'frame' && target.__clipRect) {
        const clip = target.__clipRect;
        updateRelativeClipPath(target, clip.fx, clip.fy, clip.fw, clip.fh);
        keepWrapClipCorner(target);
      }

      const objs = fc.getObjects();
      let changed = false;
      objs.forEach(obj => { if ((obj.__guideLayer || obj.__gridLayer) && !obj.visible) { obj.set({ visible: true }); changed = true; } });
      if (!isTransforming) setIsTransforming(true);
      if (changed) fc.requestRenderAll();
    };

    const handleScalingOrRotating = (e: { target?: FabricObject } = {}) => {
      // Same reason as handleMoving: scale/rotate also invalidate the
      // image-local clipPath placement.
      const target = e.target;
      if (target?.__fabricEditor === 'frame' && target.__clipRect) {
        const clip = target.__clipRect;
        updateRelativeClipPath(target, clip.fx, clip.fy, clip.fw, clip.fh);
        keepWrapClipCorner(target);
      }
      if (!isTransforming) setIsTransforming(true);
    };

        const handleMouseUp = () => {
      interactingRef.current = false;
      setIsTransforming(false);
      hideGuides();
      if (fc.__isPanning) {
        fc.__isPanning = false; fc.selection = true;
        const newCursor = spacePressedRef.current ? 'grab' : 'default';
        fc.defaultCursor = newCursor; fc.setCursor(newCursor);
        fc.setViewportTransform(fc.viewportTransform!); fc.renderAll();
      }
    };

    // A gesture the browser takes away (a system gesture on a phone, another
    // window coming to the front) never gets its release. Treat the loss as
    // one: save the move so far, let go of the object, clear the drag look.
    const releaseAbandonedGesture = () => {
      endAbandonedGesture(fc);
      handleMouseUp();
    };
    releaseGestureRef.current = releaseAbandonedGesture;
    window.addEventListener('blur', releaseAbandonedGesture);

    fc.on('object:modified', (e) => { handleModified(e); hideGuides(); });
    fc.on('object:moving', handleMoving);
    fc.on('object:scaling', handleScalingOrRotating);
    fc.on('object:rotating', handleScalingOrRotating);
    fc.on('mouse:up', handleMouseUp);
    fc.on('mouse:up', (opt) => {
      const slot = opt.target?.__promptIdx;
      if (slot !== undefined && opt.isClick && !gestureActiveRef.current && !spacePressedRef.current) onUploadPromptRef.current?.(slot);
    });
    fc.on('selection:created', handleSelection);
    fc.on('selection:updated', handleSelection);
    fc.on('selection:cleared', handleSelection);
    fc.on('text:changed', handleTextChanged);
    fc.on('text:editing:entered', () => { isEditingRef.current = true; });
    fc.on('text:editing:exited', () => { isEditingRef.current = false; const active = fc.getActiveObject(); if (active) handleModified({ target: active }); });

    return () => {
      window.removeEventListener('blur', releaseAbandonedGesture);
      releaseGestureRef.current = () => {};
      fc.off('object:modified'); fc.off('object:moving'); fc.off('object:scaling'); fc.off('object:rotating');
      fc.off('mouse:up'); fc.off('selection:created'); fc.off('selection:updated'); fc.off('selection:cleared');
      fc.off('text:changed'); fc.off('text:editing:entered'); fc.off('text:editing:exited');
    };
    // Event-handler binding effect — re-runs only on canvas size change.
    // The handlers close over `isTransforming` + `onLayerSelect` deliberately:
    // re-binding on every state flip would cause Fabric to lose mid-drag
    // state. The latest values are captured via refs (editingCanvasRef etc.)
    // for cases where a handler genuinely needs a fresh closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasW, canvasH]);

    useImperativeHandle(ref, () => ({
    toDataURL: (includeShadow = true) => {
      const fc = fabricRef.current;
      if (!fc) return null;
      const paperObj = fc.getObjects().find((o: any) => o[PAPER_KEY]);
      const originalShadow = paperObj?.shadow;
      if (paperObj && !includeShadow) {
        paperObj.set({ shadow: undefined });
        fc.renderAll();
      }
      const dataUrl = fc.toDataURL({ format: 'png', quality: 1, multiplier: 2 });
      if (paperObj && !includeShadow) {
        paperObj.set({ shadow: originalShadow });
        fc.renderAll();
      }
      return dataUrl;
    },
    toFullResDataURL: (includeShadow = true) => {
      const fc = fabricRef.current;
      if (!fc) return null;
      const paperObj = fc.getObjects().find((o: any) => o[PAPER_KEY]);
      const originalShadow = paperObj?.shadow;
      if (paperObj && !includeShadow) {
        paperObj.set({ shadow: undefined });
        fc.renderAll();
      }
      const dataUrl = fc.toDataURL({ format: 'png', quality: 1, multiplier: 4 });
      if (paperObj && !includeShadow) {
        paperObj.set({ shadow: originalShadow });
        fc.renderAll();
      }
      return dataUrl;
    },
    toMockupDataURL: () => {
      const fc = fabricRef.current;
      if (!fc) return null;
      const dataUrl = fc.toDataURL({ format: 'png', quality: 0.5, multiplier: 1 });
      return dataUrl;
    },
    getZoomToFit: () => fitZoomRef.current,
    finishTextEditing: () => {
      const active = fabricRef.current?.getActiveObject();
      if (active instanceof Textbox && active.isEditing) active.exitEditing();
    },
  }));

  return (
        <div
      ref={containerRef}
      className="w-full h-full relative overflow-hidden bg-[#f1f5f9] select-none touch-none"
      onPointerDown={handlePinchPointerDown}
      onPointerMove={handlePinchPointerMove}
      onPointerUp={endPinchPointer}
      onPointerCancel={(e) => { endPinchPointer(e); releaseGestureRef.current(); }}
      onTouchCancel={() => releaseGestureRef.current()}
    >
      <canvas ref={canvasElRef} />
    </div>
  );
});
