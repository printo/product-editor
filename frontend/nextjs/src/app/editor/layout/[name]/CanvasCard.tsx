'use client';

import type React from 'react';
import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { clsx } from 'clsx';
import { AlertTriangle, ArrowLeftRight, Droplets, ImagePlus, Layout, Loader2, Maximize, Pencil, Plus, RotateCw, Trash2 } from 'lucide-react';
import { LazyImg } from '@/components/LazyImg';
import type { LowDpiFrame } from '@/lib/dpi-utils';
import { FEW_CARDS, activatesCard, canvasCardWidthClass, canvasCardStyle, isLostLocalImage, photoZoneOf, surfaceCardStyle } from './editor-utils';
import { UNPRINTABLE_HELP } from './EditorNotices';
import { restoreNoteForCard, type RestoredPhotoStatus } from './restored-photos';
import { isUntouchedCard } from './blank-design';
import type { LayoutTemplate } from './layout-template';
import type { CanvasItem, SurfaceState } from './types';
import { useQuickRailBelow } from './useQuickRailBelow';
import { transparentBackground } from '@/lib/print-sheet';

type CardTarget = { idx: number; surfaceKey: string | null } | null;

// A photo this browser does not hold (the design was started on another
// device or browser, or the browser cleared its store). The badge names the
// cause in a few words, on the card, because a phone never shows a hover
// tooltip. It hugs its text and wraps only on a card too narrow for one line,
// stopping short of the quick-action rail.
const LOST_PHOTO_TEXT = 'Photo not on this device — tap to add';
const LOST_IMAGE_TEXT = 'Image not on this device — tap to fix';
// Text with characters the print can't draw (an emoji in a script font). The
// thumbnail leaves them out as the print will; the badge says why, in words,
// for the same phone reason as above.
const UNPRINTABLE_TEXT = 'Some text won’t print — tap to fix';
const LOST_BADGE_CLASS ='absolute bottom-2 left-2 max-w-[calc(100%-4rem)] z-20 flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-bold leading-tight text-left shadow-sm bg-amber-50/90 border-amber-300 text-amber-800 hover:bg-amber-100 transition-colors';
// The quick-action rail: a column down the picture's right edge. When the
// picture is too short to hold it (`useQuickRailBelow`; a mug on a phone is
// 86vw wide and about 150px tall) the same buttons become a row under the
// picture instead, so nothing is clipped and nothing covers the photo. Until
// 2026-11-22 the preview box cut the rail off after four buttons and Swap
// and Remove could not be reached (seen on an iPhone inside printo.in). The
// touch reach is the long way along the free axis and half the gap along the
// other, so two neighbours never overlap.
const QUICK_RAIL_CLASS = 'absolute top-2 right-2 flex flex-col gap-1.5 z-20 p-1.5 [--touch-hit:-3px_-7px] bg-white/40 backdrop-blur-md rounded-[10px] border border-white/40 shadow-sm';
const QUICK_ROW_CLASS = 'flex flex-wrap justify-end gap-1.5 px-2 py-2 [--touch-hit:-7px_-3px] bg-white border-t border-slate-100';

/** What every card needs from the page: drag and pan, the quick actions, tap-to-swap. */
export type CardProps = {
  /** A vector layout: its cards hold no photo, so they have no photo actions. */
  vector?: boolean;
  layout: { canvas?: { width?: number; height?: number }; frames?: unknown[]; printSheet?: unknown; singleDesign?: boolean };
  dragOverIdx: CardTarget;
  setDragOverIdx: Dispatch<SetStateAction<CardTarget>>;
  repositionMode: boolean;
  handleDragStart: (e: React.DragEvent, idx: number, surfaceKey?: string | null) => void;
  handleDragOver: (e: React.DragEvent, idx: number, surfaceKey?: string | null) => void;
  handleDrop: (e: React.DragEvent, idx: number, surfaceKey?: string | null) => void;
  openEditor: (idx: number, surfaceKey?: string) => void;
  handleCardClick: (idx: number, surfaceKey?: string | null) => void;
  handlePanStart: (e: React.PointerEvent<HTMLDivElement>, idx: number, surfaceKey?: string | null) => void;
  handlePanMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  handlePanEnd: (e: React.PointerEvent<HTMLDivElement>) => void;
  requestReplacePhoto: (canvasIdx: number, frameIdx: number, surfaceKey?: string | null) => void;
  lowDpiByCard: Map<string, LowDpiFrame>;
  /** Cards whose text holds characters the print can't draw, keyed like
   *  lowDpiByCard (useUnprintableText.ts). */
  unprintableByCard: Map<string, string[]>;
  handleQuickRotate: (idx: number, surfaceKey?: string | null) => void;
  handleQuickToggleFit: (idx: number, surfaceKey?: string | null) => void;
  handleQuickToggleBlur: (idx: number, surfaceKey?: string | null) => void;
  swapSource: CardTarget;
  setSwapSource: Dispatch<SetStateAction<CardTarget>>;
  handleQuickDelete: (idx: number, surfaceKey?: string | null) => void;
  /** A design restored from the embedding company's copy: which of its photos
   *  are still on their way or could not be loaded (useParentRestore). */
  restoredPhotoStatus?: ReadonlyMap<string, RestoredPhotoStatus>;
  retryRestoredPhotos?: (fileIds: string[]) => void;
  /** The card (`<surfaceKey>:<idx>`) whose full-size photo is being loaded
   *  before its editor opens. */
  openingCard?: string | null;
  /** The template the design uses: its decoration is not the customer's work. */
  template?: LayoutTemplate | null;
  activeSurfaceKey?: string;
};

const RESTORE_FAILED_TEXT = "Couldn't load this photo. Tap to try again.";
const QUIET_BADGE_CLASS = 'absolute bottom-2 left-2 max-w-[calc(100%-4rem)] z-20 flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-bold leading-tight text-left shadow-sm bg-white/90 border-slate-200 text-slate-600';

/** A restored card's own note, shown in place of the "not on this device"
 *  badge: its photos are still arriving, one could not be loaded (tap to try
 *  again), or its full-size photo is loading before the editor opens. Null
 *  when the card has nothing of the kind to say. */
function restoreNote(
  card: CanvasItem | null | undefined, cardKey: string,
  { restoredPhotoStatus, retryRestoredPhotos, openingCard }: Pick<CardProps, 'restoredPhotoStatus' | 'retryRestoredPhotos' | 'openingCard'>,
) {
  const note = restoreNoteForCard(card, restoredPhotoStatus);
  if (note?.state === 'failed') {
    return (
      <button
        onClick={(e) => { e.stopPropagation(); retryRestoredPhotos?.(note.fileIds); }}
        className={LOST_BADGE_CLASS}
      >
        <AlertTriangle className="w-3 h-3 shrink-0" />
        <span>{RESTORE_FAILED_TEXT}</span>
      </button>
    );
  }
  if (note?.state === 'arriving' || openingCard === cardKey) {
    return (
      <div className={QUIET_BADGE_CLASS} role="status">
        <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
        <span>{note ? 'Loading photo…' : 'Opening…'}</span>
      </div>
    );
  }
  return null;
}

/** One side of a multi-surface product (front/back, or a book page), with its own label and Edit button. */
/** "Click to edit" affordance over a card's photo: a tint and an Edit pill
 *  that appear while the pointer is over the photo (`group/photo`), on
 *  devices with a hover pointer only — a phone tap opens the editor without
 *  flashing a hint, and in tap-to-swap it would mislead. Pointer events pass
 *  through, so the card's own click, drag and pan handling is untouched. */
function EditHint({ placement = 'center' }: {
  /** `top` keeps the pill in the upper photo area when something else
   *  (a calendar month's date grid) sits over the lower part of the card. */
  placement?: 'center' | 'top';
}) {
  return (
    <div
      aria-hidden
      className={clsx(
        'pointer-events-none absolute inset-0 z-[5] flex justify-center bg-indigo-900/0 opacity-0 transition-all duration-200 [@media(hover:hover)]:group-hover/photo:bg-indigo-900/20 [@media(hover:hover)]:group-hover/photo:opacity-100',
        placement === 'top' ? 'items-start pt-[10%]' : 'items-center',
      )}
    >
      <span className="flex items-center gap-1.5 rounded-full border border-indigo-100 bg-white/95 px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-indigo-600 shadow-md">
        <Pencil className="w-3.5 h-3.5" aria-hidden />
        Edit photo
      </span>
    </div>
  );
}

export function SurfaceCard({
  surface, sideCount, dragOverIdx, setDragOverIdx, repositionMode, handleDragStart, handleDragOver, handleDrop, openEditor,
  handleCardClick, handlePanStart, handlePanMove, handlePanEnd, requestReplacePhoto, lowDpiByCard, unprintableByCard,
  handleQuickRotate, handleQuickToggleFit, handleQuickToggleBlur, swapSource, setSwapSource, handleQuickDelete,
  restoredPhotoStatus, retryRestoredPhotos, openingCard, vector, template,
}: CardProps & { surface: SurfaceState; sideCount: number }) {
    const restoreProps = { restoredPhotoStatus, retryRestoredPhotos, openingCard };
    const [previewRef, railBelow] = useQuickRailBelow();
    const cw = surface.def.canvas?.width || 1200;
    const ch = surface.def.canvas?.height || 1800;
    const surfaceCanvas = surface.canvases[0] || null;
    // A side with no photo yet: tapping it opens the photo picker for that side
    // (useCardActions' onEmptySide), or the canvas editor when a card is on it, so it says "Add photo", always visible
    // (a phone shows no hover), and carries none of the photo actions.
    // So is one whose photo was removed again.
    const isEmpty = !surfaceCanvas || (!vector && isUntouchedCard(surfaceCanvas, template, surface.key));
    const sideName = surface.label || surface.key;
    const fewSides = sideCount <= FEW_CARDS;
    const rail = (
      <div className={railBelow ? QUICK_ROW_CLASS : QUICK_RAIL_CLASS}>
        <button onClick={(e) => { e.stopPropagation(); handleQuickRotate(0, surface.key); }} className="touch-hit p-2 bg-indigo-50/80 text-indigo-600 rounded-lg hover:bg-indigo-100 motion-safe:hover:scale-105 transition-all" title="Rotate 90°">
          <RotateCw className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); handleQuickToggleFit(0, surface.key); }}
          className="touch-hit p-2 bg-emerald-50/80 text-emerald-600 rounded-lg hover:bg-emerald-100 motion-safe:hover:scale-105 transition-all"
          title={surfaceCanvas?.frames.some(f => f.fitMode === 'contain')
            ? 'Switch to Cover'
            : 'Switch to Fit'}
        >
          <Maximize className="w-3.5 h-3.5" />
        </button>
        {/* Set Background Color — hidden from the UI on request, kept in
            source in case it needs to come back. handleQuickSetBg itself
            is untouched.
        <div className="relative">
          <button onClick={(e) => { e.stopPropagation(); const el = e.currentTarget.nextElementSibling as HTMLInputElement; if (el) el.click(); }} className="touch-hit p-2 bg-amber-50/80 text-amber-600 rounded-lg hover:bg-amber-100 motion-safe:hover:scale-105 transition-all" title="Set Background Color">
            <Palette className="w-3.5 h-3.5" />
          </button>
          <input
            type="color"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer pointer-events-none"
            value={surfaceCanvas?.bgColor || '#ffffff'}
            onChange={(e) => handleQuickSetBg(0, e.target.value, surface.key)}
            onClick={(e) => e.stopPropagation()}
          />
        </div>
        */}
        {/* No Blur on a side printed on a transparent background: nothing is
            filled in behind a photo there (frame-fill.ts fillStateFor). */}
        {!transparentBackground(surface.def.printSheet) && (
        <button
          onClick={(e) => { e.stopPropagation(); handleQuickToggleBlur(0, surface.key); }}
          aria-label="Blur effect" aria-pressed={surfaceCanvas?.frames.some(f => f.fillStyle === 'blur') ?? false}
          className={clsx('touch-hit p-2 rounded-lg motion-safe:hover:scale-105 transition-all',
            surfaceCanvas?.frames.some(f => f.fillStyle === 'blur')
              ? 'bg-indigo-600 text-white'
              : 'bg-cyan-50/80 text-cyan-600 hover:bg-cyan-100')}
          title={surfaceCanvas?.frames.some(f => f.fillStyle === 'blur')
            ? 'Remove Blur'
            : 'Add Blur'}
        >
          <Droplets className="w-3.5 h-3.5" />
        </button>
        )}
        <button
          onClick={(e) => {
            e.stopPropagation();
            setSwapSource(prev =>
              prev && prev.idx === 0 && prev.surfaceKey === surface.key ? null : { idx: 0, surfaceKey: surface.key }
            );
          }}
          className={clsx('touch-hit p-2 rounded-lg motion-safe:hover:scale-105 transition-all block md:hidden',
            swapSource?.idx === 0 && swapSource?.surfaceKey === surface.key
              ? 'bg-indigo-600 text-white'
              : 'bg-violet-50/80 text-violet-600 hover:bg-violet-100')}
          aria-pressed={swapSource?.idx === 0 && swapSource?.surfaceKey === surface.key}
          title="Swap Photo"
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
        </button>
        {/* Quick-download — hidden from the UI on request, kept in
            source in case it needs to come back. handleQuickDownload
            itself is untouched.
        <button onClick={(e) => { e.stopPropagation(); handleQuickDownload(0, surface.key); }} className="touch-hit p-2 bg-slate-100/80 text-slate-700 rounded-lg hover:bg-slate-200 motion-safe:hover:scale-105 transition-all" title="Download">
          <Download className="w-3.5 h-3.5" />
        </button>
        */}
        <button onClick={(e) => { e.stopPropagation(); handleQuickDelete(0, surface.key); }} className="touch-hit p-2 bg-rose-50/80 text-rose-600 rounded-lg hover:bg-rose-100 motion-safe:hover:scale-105 transition-all" title="Remove Photo">
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    );

    return (
      <div 
        // On a phone the sides are stacked, and a side as wide as a single
        // card filled the screen, hiding the next side below the fold: each
        // side is held to about half the screen's height, so the next side's
        // heading and the top of its card show on the first screen. The
        // limit is a max-width beside a plain width, so a browser that
        // rejects it keeps the 86vw card instead of shrinking it to fit its
        // heading (a single min() width did that on an iPhone).
        className="shrink-0 flex flex-col gap-3 w-[86vw] max-w-[min(24rem,calc(50vh*var(--side-ratio)))] sm:max-w-none sm:w-[var(--card-w)]"
        style={{
          ...(fewSides ? surfaceCardStyle(cw, ch, sideCount) : { '--card-w': cw > ch ? '400px' : '280px' } as React.CSSProperties),
          '--side-ratio': (cw / ch).toFixed(4),
        } as React.CSSProperties}
        draggable={!repositionMode}
        onDragStart={(e) => handleDragStart(e, 0, surface.key)}
        onDragOver={(e) => handleDragOver(e, 0, surface.key)}
        onDragLeave={() => setDragOverIdx(null)}
        onDrop={(e) => handleDrop(e, 0, surface.key)}
      >
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-black text-slate-900 uppercase tracking-tight truncate">{surface.label}</h3>
          <button onClick={() => openEditor(0, surface.key)} className="touch-hit [--touch-hit:-11px_-6px] text-[9px] font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1 rounded-full border border-indigo-100 uppercase tracking-wide">{isEmpty ? 'Add' : 'Edit'}</button>
        </div>
        <div className={clsx(
          "bg-white rounded-xl border-2 transition-all overflow-hidden cursor-pointer group/card relative",
          dragOverIdx?.idx === 0 && dragOverIdx?.surfaceKey === surface.key 
            ? "border-indigo-500 bg-indigo-50/50 scale-[1.02] shadow-xl shadow-indigo-100" 
            : "border-slate-100 hover:border-indigo-400"
        )} onClick={() => handleCardClick(0, surface.key)}
          role="button"
          tabIndex={0}
          aria-label={isEmpty ? `Add a photo to ${sideName}` : `Edit ${sideName}`}
          onKeyDown={(e) => { if (activatesCard(e)) { e.preventDefault(); handleCardClick(0, surface.key); } }}
        >
          <div
            ref={previewRef}
            className={clsx(
              'relative overflow-hidden bg-slate-100',
              repositionMode && 'cursor-grab active:cursor-grabbing touch-none',
            )}
            style={{ aspectRatio: `${cw} / ${ch}` }}
            onPointerDown={(e) => handlePanStart(e, 0, surface.key)}
            onPointerMove={handlePanMove}
            onPointerUp={handlePanEnd}
            onPointerCancel={handlePanEnd}
          >
            <div className="absolute inset-0 group/photo">
              {isEmpty ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-indigo-600">
                  <span className="flex items-center justify-center w-10 h-10 rounded-full bg-white shadow-sm ring-1 ring-indigo-100 group-hover/card:bg-indigo-50 transition-colors">
                    <Plus className="w-5 h-5" aria-hidden />
                  </span>
                  <span className="text-[11px] font-bold uppercase tracking-wide">Add photo</span>
                </div>
              ) : surfaceCanvas.dataUrl ? <img src={surfaceCanvas.dataUrl} style={vector ? ONE_INK : undefined} className="absolute inset-0 w-full h-full object-fill" alt={surface.label} /> : <div className="absolute inset-0 flex items-center justify-center text-slate-300"><Layout className="w-10 h-10 opacity-20" /></div>}
              {!repositionMode && !isEmpty && <EditHint />}
            </div>

            {restoreNote(surfaceCanvas, `${surface.key}:0`, restoreProps) ?? (surfaceCanvas?.frames.some(f => (f.fileId || f.fileName) && !f.originalFile) ? (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  const missingIdx = surfaceCanvas.frames.findIndex(f => (f.fileId || f.fileName) && !f.originalFile);
                  requestReplacePhoto(0, Math.max(0, missingIdx), surface.key);
                }}
                className={LOST_BADGE_CLASS}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>{LOST_PHOTO_TEXT}</span>
              </button>
            ) : surfaceCanvas?.overlays.some(isLostLocalImage) ? (
              <button
                onClick={(e) => { e.stopPropagation(); openEditor(0, surface.key); }}
                className={LOST_BADGE_CLASS}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>{LOST_IMAGE_TEXT}</span>
              </button>
            ) : unprintableByCard.has(`${surface.key}:0`) ? (
              <button
                onClick={(e) => { e.stopPropagation(); openEditor(0, surface.key); }}
                className={LOST_BADGE_CLASS}
                title={UNPRINTABLE_HELP}
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                <span>{UNPRINTABLE_TEXT}</span>
              </button>
            ) : lowDpiByCard.has(`${surface.key}:0`) && (
              <div
                className={clsx(
                  'absolute bottom-2 left-2 z-20 flex items-center gap-1 px-2 py-1 rounded-full border text-[10px] font-bold shadow-sm',
                  lowDpiByCard.get(`${surface.key}:0`)!.severity === 'critical'
                    ? 'bg-rose-50/90 border-rose-200 text-rose-700'
                    : 'bg-amber-50/90 border-amber-200 text-amber-700'
                )}
                title="This photo is below print resolution — it may look soft or pixelated when printed. Use a larger photo or zoom out."
              >
                <AlertTriangle className="w-3 h-3" />
                Low res ~{Math.round(lowDpiByCard.get(`${surface.key}:0`)!.dpi)} DPI
              </div>
            ))}

            {!railBelow && !isEmpty && !vector && rail}
          </div>
          {railBelow && !isEmpty && !vector && rail}
          <div className="px-3 py-2 flex items-center justify-between bg-white border-t border-slate-50">
            <span className="text-[10px] font-bold text-slate-500">{surface.def.canvas?.widthMm}×{surface.def.canvas?.heightMm}mm</span>
          </div>
        </div>
      </div>
    );
}

/** A vector design prints in one ink: its card shows every colour but white as black. */
const ONE_INK = { filter: 'url(#pe-one-ink)' };

/** Black unless red, green and blue are all near full (`black_ink` in vector_print.py). */
export function OneInkFilter() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden>
      <filter id="pe-one-ink" colorInterpolationFilters="sRGB">
        <feComponentTransfer>
          <feFuncR type="linear" slope="255" intercept="-249" />
          <feFuncG type="linear" slope="255" intercept="-249" />
          <feFuncB type="linear" slope="255" intercept="-249" />
        </feComponentTransfer>
        <feColorMatrix type="matrix" values="1 1 1 0 -2  1 1 1 0 -2  1 1 1 0 -2  0 0 0 1 0" />
      </filter>
    </svg>
  );
}

/** The heading over a card: the caller's own, else "Image N", or for a vector design (no photo) "Your design". */
function cardTitle(title: string | undefined, oneDesign: boolean | undefined, idx: number, cardCount: number): string {
  if (title) return title;
  if (!oneDesign) return `Image ${idx + 1}`;
  return cardCount === 1 ? 'Your design' : `Design ${idx + 1}`;
}

/** One card of a single-surface product's grid: the print preview and its quick-action rail. */
export function CanvasCard({
  canvas, idx, cardCount, layout, dragOverIdx, setDragOverIdx, repositionMode, handleDragStart, handleDragOver, handleDrop,
  openEditor, handleCardClick, handlePanStart, handlePanMove, handlePanEnd, requestReplacePhoto, lowDpiByCard, unprintableByCard,
  handleQuickRotate, handleQuickToggleFit, handleQuickToggleBlur, swapSource, setSwapSource, handleQuickDelete,
  restoredPhotoStatus, retryRestoredPhotos, openingCard, vector, template, activeSurfaceKey = 'default',
  title, subtitle, children,
}: CardProps & {
  canvas: CanvasItem;
  idx: number;
  /** How many cards the row holds; a few get a size of their own, many share the row. */
  cardCount: number;
  /** Card heading; "Image N" when absent. */
  title?: string;
  subtitle?: string;
  /** Drawn over the print preview, e.g. a calendar month's date grid. */
  children?: ReactNode;
}) {
  // A calendar page also carries its date grid and blank paper, so the
  // edit hint covers the photo windows only, as the grid's own hover covers
  // the grid only.
  const photoZone = children ? photoZoneOf(layout.frames, layout.canvas) : null;
  const restoreProps = { restoredPhotoStatus, retryRestoredPhotos, openingCard };
  // A one-design product with nothing on it yet: the card asks for the design and has no photo to act on.
  const untouched = Boolean(layout.singleDesign) && isUntouchedCard(canvas, template, activeSurfaceKey);
  const [previewRef, railBelow] = useQuickRailBelow();
  const rail = (
    <div className={railBelow ? QUICK_ROW_CLASS : QUICK_RAIL_CLASS}>
      <button onClick={(e) => { e.stopPropagation(); handleQuickRotate(idx); }} className="touch-hit p-2 bg-indigo-50/80 text-indigo-600 rounded-lg hover:bg-indigo-100 motion-safe:hover:scale-105 transition-all" title="Rotate 90°">
        <RotateCw className="w-3.5 h-3.5" />
      </button>
      <button
        onClick={(e) => { e.stopPropagation(); handleQuickToggleFit(idx); }}
        className="touch-hit p-2 bg-emerald-50/80 text-emerald-600 rounded-lg hover:bg-emerald-100 motion-safe:hover:scale-105 transition-all"
        title={canvas.frames.some(f => f.fitMode === 'contain')
          ? 'Switch to Cover'
          : 'Switch to Fit'}
      >
        <Maximize className="w-3.5 h-3.5" />
      </button>
      {/* Set Background Color — hidden from the UI on request, kept in
          source in case it needs to come back. handleQuickSetBg itself
          is untouched.
      <div className="relative">
        <button onClick={(e) => { e.stopPropagation(); const el = e.currentTarget.nextElementSibling as HTMLInputElement; if (el) el.click(); }} className="touch-hit p-2 bg-amber-50/80 text-amber-600 rounded-lg hover:bg-amber-100 motion-safe:hover:scale-105 transition-all" title="Set Background Color">
          <Palette className="w-3.5 h-3.5" />
        </button>
        <input
          type="color"
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer pointer-events-none"
          value={canvas.bgColor || '#ffffff'}
          onChange={(e) => handleQuickSetBg(idx, e.target.value)}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
      */}
      {(layout.frames?.length || 1) === 1 && (
        <button onClick={(e) => { e.stopPropagation(); requestReplacePhoto(idx, 0); }} className="touch-hit p-2 bg-sky-50/80 text-sky-600 rounded-lg hover:bg-sky-100 motion-safe:hover:scale-105 transition-all" title="Replace Photo">
          <ImagePlus className="w-3.5 h-3.5" />
        </button>
      )}
      {!transparentBackground(layout.printSheet) && (
      <button
        onClick={(e) => { e.stopPropagation(); handleQuickToggleBlur(idx); }}
        aria-label="Blur effect" aria-pressed={canvas.frames.some(f => f.fillStyle === 'blur')}
        className={clsx('touch-hit p-2 rounded-lg motion-safe:hover:scale-105 transition-all',
          canvas.frames.some(f => f.fillStyle === 'blur')
            ? 'bg-indigo-600 text-white'
            : 'bg-cyan-50/80 text-cyan-600 hover:bg-cyan-100')}
        title={canvas.frames.some(f => f.fillStyle === 'blur')
          ? 'Remove Blur'
          : 'Add Blur'}
      >
        <Droplets className="w-3.5 h-3.5" />
      </button>
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          setSwapSource(prev =>
            prev && prev.idx === idx && prev.surfaceKey === null ? null : { idx, surfaceKey: null }
          );
        }}
        className={clsx('touch-hit p-2 rounded-lg motion-safe:hover:scale-105 transition-all block md:hidden',
          swapSource?.idx === idx && swapSource?.surfaceKey === null
            ? 'bg-indigo-600 text-white'
            : 'bg-violet-50/80 text-violet-600 hover:bg-violet-100')}
        aria-pressed={swapSource?.idx === idx && swapSource?.surfaceKey === null}
        title="Swap Photo"
      >
        <ArrowLeftRight className="w-3.5 h-3.5" />
      </button>
      {/* Quick-download — hidden from the UI on request, kept in
          source in case it needs to come back. handleQuickDownload
          itself is untouched.
      <button onClick={(e) => { e.stopPropagation(); handleQuickDownload(idx); }} className="touch-hit p-2 bg-slate-100/80 text-slate-700 rounded-lg hover:bg-slate-200 motion-safe:hover:scale-105 transition-all" title="Download">
        <Download className="w-3.5 h-3.5" />
      </button>
      */}
      <button onClick={(e) => { e.stopPropagation(); handleQuickDelete(idx); }} className="touch-hit p-2 bg-rose-50/80 text-rose-600 rounded-lg hover:bg-rose-100 motion-safe:hover:scale-105 transition-all" title="Remove Photo">
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  return (
    <div className={canvasCardWidthClass(cardCount)} style={canvasCardStyle(layout.canvas?.width || 1200, layout.canvas?.height || 1800)}>
      {/* Deliberately outside the bordered card below — this is a UI
          label, not part of the printed design, and boxing it together
          with the photo made it read as if it were. Dimensions/frame
          count are shown once already, in the page header above — not
          repeated per card. */}
      <div className="px-1 py-1.5 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight truncate">
          {cardTitle(title, vector || layout.singleDesign, idx, cardCount)}
        </h3>
        {subtitle && (
          <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide text-slate-500">{subtitle}</span>
        )}
      </div>
      <div
        className={clsx(
          // Mobile: one card per row, capped so ~1.5 cards show per
          // viewport (portrait prints) — a full-width 2-col card was
          // too short and clipped the quick-action rail.
          // Square corners throughout, no exceptions — this card is a
          // preview of the actual print shape (e.g. retro polaroid
          // layouts are square-cornered), and rounding any part of it,
          // even just the frame around the photo, reads as if the
          // print itself had rounded corners.
          "bg-white border-2 transition-all cursor-pointer group/card relative",
          dragOverIdx?.idx === idx && dragOverIdx?.surfaceKey === null
            ? "border-indigo-500 bg-indigo-50/50 scale-[1.02] shadow-xl shadow-indigo-100"
            : photoZone ? "border-slate-200" : "border-slate-200 hover:border-indigo-400"
        )}
        onClick={() => handleCardClick(idx)}
        role="button"
        tabIndex={0}
        aria-label={`Edit canvas ${idx + 1}`}
        onKeyDown={(e) => { if (activatesCard(e)) { e.preventDefault(); handleCardClick(idx); } }}
        draggable={!repositionMode}
        onDragStart={(e) => handleDragStart(e, idx)}
        onDragOver={(e) => handleDragOver(e, idx)}
        onDragLeave={() => setDragOverIdx(null)}
        onDrop={(e) => handleDrop(e, idx)}
      >
        <div
          ref={previewRef}
          className={clsx(
            'relative overflow-hidden bg-slate-100',
            repositionMode && 'cursor-grab active:cursor-grabbing touch-none',
          )}
          style={{ aspectRatio: `${layout.canvas?.width || 1200} / ${layout.canvas?.height || 1800}` }}
          onPointerDown={(e) => handlePanStart(e, idx)}
          onPointerMove={handlePanMove}
          onPointerUp={handlePanEnd}
          onPointerCancel={handlePanEnd}
        >
          {photoZone ? (
            <>
              {canvas.dataUrl && <LazyImg src={canvas.dataUrl} style={vector ? ONE_INK : undefined} className="absolute inset-0 w-full h-full object-fill" alt={`Image ${idx + 1}`} />}
              <div
                className={clsx(
                  'absolute group/photo transition-shadow',
                  !repositionMode && '[@media(hover:hover)]:hover:ring-2 [@media(hover:hover)]:hover:ring-indigo-500',
                )}
                style={{
                  left: `${photoZone.x * 100}%`,
                  top: `${photoZone.y * 100}%`,
                  width: `${photoZone.width * 100}%`,
                  height: `${photoZone.height * 100}%`,
                }}
                data-testid="calendar-photo-zone"
              >
                {!repositionMode && <EditHint />}
              </div>
            </>
          ) : (
            <div className="absolute inset-0 group/photo">
              {canvas.dataUrl && <LazyImg src={canvas.dataUrl} style={vector ? ONE_INK : undefined} className="absolute inset-0 w-full h-full object-fill" alt={`Image ${idx + 1}`} />}
              {untouched ? (
                <span className="absolute inset-0 z-[5] flex items-center justify-center p-3">
                  <span className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-md">
                    <Pencil className="w-3.5 h-3.5 shrink-0" aria-hidden />
                    Add your design
                  </span>
                </span>
              ) : !repositionMode && <EditHint placement={children ? 'top' : 'center'} />}
            </div>
          )}
          {children}

        {restoreNote(canvas, `:${idx}`, restoreProps) ?? (canvas.frames.some(f => (f.fileId || f.fileName) && !f.originalFile) ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              const missingIdx = canvas.frames.findIndex(f => (f.fileId || f.fileName) && !f.originalFile);
              requestReplacePhoto(idx, Math.max(0, missingIdx));
            }}
            className={LOST_BADGE_CLASS}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>{LOST_PHOTO_TEXT}</span>
          </button>
        ) : canvas.overlays.some(isLostLocalImage) ? (
          <button
            onClick={(e) => { e.stopPropagation(); openEditor(idx); }}
            className={LOST_BADGE_CLASS}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>{LOST_IMAGE_TEXT}</span>
          </button>
        ) : unprintableByCard.has(`:${idx}`) ? (
          <button
            onClick={(e) => { e.stopPropagation(); openEditor(idx); }}
            className={LOST_BADGE_CLASS}
            title={UNPRINTABLE_HELP}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span>{UNPRINTABLE_TEXT}</span>
          </button>
        ) : lowDpiByCard.has(`:${idx}`) && (
          <div
            className={clsx(
              'absolute bottom-2 left-2 z-20 flex items-center gap-1 px-2 py-1 rounded-full border text-[10px] font-bold shadow-sm',
              lowDpiByCard.get(`:${idx}`)!.severity === 'critical'
                ? 'bg-rose-50/90 border-rose-200 text-rose-700'
                : 'bg-amber-50/90 border-amber-200 text-amber-700'
            )}
            title="This photo is below print resolution — it may look soft or pixelated when printed. Use a larger photo or zoom out."
          >
            <AlertTriangle className="w-3 h-3" />
            Low res ~{Math.round(lowDpiByCard.get(`:${idx}`)!.dpi)} DPI
          </div>
        ))}

        {!railBelow && !vector && !untouched && rail}
      </div>
      {railBelow && !vector && !untouched && rail}
    </div>
  </div>
  );
}
