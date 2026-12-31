'use client';

import { transparentBackground, wrapGuidesPx } from '@/lib/print-sheet';
import React, { useEffect, useId, useState, useRef } from 'react';
import { Minus, Plus, AlignLeft, AlignCenter, AlignRight, Trash2, Type, ImagePlus, Image, Sparkles, RotateCw, AlignCenterHorizontal, AlignCenterVertical, CheckCircle2, AlertTriangle, Layers, Palette, Spline } from 'lucide-react';
import { clsx } from 'clsx';
import { ColorPicker } from '@/components/ColorPicker';
import { Dropdown } from '@/components/ui/Dropdown';
import { LayersPanel, type LayerSelection } from './LayersPanel';
import { IconBrowser } from './IconBrowser';
import { AlignmentToolbar } from './AlignmentToolbar';
import { randomId } from '@/lib/random-id';
import { extraImageName, isLostLocalImage, mainPhotoName, type OverlayAlignment } from './editor-utils';
import { ARTWORK_LABEL, artworkOverlayFor } from './template-authoring';
import { UnprintableTextNote } from './EditorNotices';
import { IMAGE_AND_PDF_ACCEPT_ATTR } from '@/lib/upload-utils';
import { convertAndPartitionFiles, type ServerHeicConverter } from '@/lib/heic-convert';
import { useIsPhone } from '@/lib/use-is-phone';
import { MIN_RASTER_PX, rasterFileName, rasterizeSvgUrl } from '@/lib/icon-raster';
import { ownIconUrl } from '@/lib/icon-source';
import { fetchColourArt, fetchLineArt } from '@/lib/line-art';
import { useDarkProduct } from '@/lib/dark-product';
import { resolveMaskSlots } from '@/lib/mask-slots';
import { DEFAULT_OVERLAY_FONT, fontOptionLabel, loadRingFonts, overlayFontFamily } from '@/lib/overlay-fonts';
import { editRing, newRing, positionPatch, ringLetters, sideHasRoom, SIDE_FULL, type RingPatch } from '@/lib/arc-text-edit';
import { ringEditEnv } from '@/lib/arc-text-env';
import { colourVersions, inColour, versionName } from './colour-versions';
import { ColourVersions } from './ColourVersions';
import { CurvePanel } from './CurvePanel';
import { isImageComplete } from '@/lib/image-utils';
import { withoutPhoto } from './blank-design';
import { frameWithPhoto } from './card-photos';
import type { CanvasItem, FitMode, FrameState, Overlay, TextOverlay, ImageOverlay } from './types';

// ─── Props ────────────────────────────────────────────────────────────────────

export interface CanvasEditorSidebarProps {
  /** Leaves a sideways trackpad swipe to the browser (Back); off in the embed. */
  allowBackSwipe?: boolean;
  editingCanvas: CanvasItem | null;
  layout: any;
  selectedLayer: LayerSelection;
  setSelectedLayer: React.Dispatch<React.SetStateAction<LayerSelection>>;
  /** Items selected together on the canvas (group-selection.ts), by id; absent
   *  when there is no such group. The sidebar then shows the group, which
   *  can be lined up and deleted, in place of one item's settings. */
  selectedGroupIds?: ReadonlyArray<Overlay['id']>;
  onGroupAlign?: (alignment: OverlayAlignment) => void;
  /** Which Position buttons the group offers (group-selection.ts, groupAlignments). */
  groupAlignments?: readonly OverlayAlignment[];
  onGroupDelete?: () => void;
  handleAlign: (fIdx: number, alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  handleOverlayAlign: (oIdx: number, alignment: OverlayAlignment) => void;
  handleUpdateTransform: (fIdx: number, updates: Partial<{ scale: number; x: number; y: number; rotation: number }>) => void;
  handleSaveChanges: () => void;
  getFileUrl: (file: File) => string;
  debouncedRender: (updated: CanvasItem) => void;
  pushUndo: (canvas: CanvasItem, isMajor?: boolean) => void;
  loadGoogleFont: (name: string) => void;
  selectedFonts: string[];
  fontLanguages?: Record<string, string[]>;
  getImageMetadata: (file: File) => Promise<{ width: number; height: number; orientation: number; element: HTMLImageElement }>;
  calculateSmartCropOffsets: (img: HTMLImageElement | HTMLCanvasElement, frameW: number, frameH: number, rotation: number, cacheKey?: string) => Promise<{ x: number; y: number }>;
  /** Expands any PDFs in a picked file list into customer-chosen page
   *  images, showing a picker modal when needed — see use-pdf-page-import. */
  expandPdfPages: (files: File[], opts: { maxSelectable: number | null }) => Promise<File[]>;
  /** Server-side HEIC decode, used when the browser decoders fail — see
   *  lib/heic-convert.ts. Optional so the component still renders in
   *  isolation (tests, storybook) without an API base. */
  serverHeicConvert?: ServerHeicConverter;
  /** Why some picked files were not added; null clears the last message. */
  onUploadWarning: (message: string | null) => void;
  /** The pieces of a text overlay the print can't draw in its font
   *  (useUnprintableText.ts); shown under the text box. Optional like the
   *  converter above. */
  unprintableFor?: (overlay: Overlay) => string[];
  /** Unsupported characters were taken out of a text box while this editor
   *  was open; say so under the text box. */
  textRemoved?: boolean;
  /** The Curve section is offered (lib/curved-text.ts: the setting, the product and the side). */
  curveEnabled?: boolean;
  /** On a product that takes one design (CanvasEditorModal's placeMainPhoto):
   *  the main photo's picker and how a photo is placed. Absent elsewhere,
   *  where the main photo is changed on the page. */
  mainPhoto?: {
    place: (file: File, frameIdx: number, fitMode: FitMode) => Promise<FrameState>;
    pick: (frameIdx: number) => void;
    /** A picked photo is being prepared. */
    busy: boolean;
    setBusy: (busy: boolean) => void;
  };
  /** On a one-design vector product: opened by the canvas prompt, adds an image. */
  addImageInputRef?: React.RefObject<HTMLInputElement | null>;
  mainPhotoInputRef?: React.RefObject<HTMLInputElement | null>;
  mainPhotoSlotRef?: React.RefObject<number>;
  /** The page's API proxy and its auth headers, for the icon search. */
  apiBase?: string;
  getAuthHeaders?: () => Record<string, string>;
}

// ─── Tab config ───────────────────────────────────────────────────────────────

type TabKey = 'background' | 'text' | 'icon' | 'image';

const ADD_TABS: { key: TabKey; label: string; icon: React.ElementType; activeClass: string; gradient: string }[] = [
  { key: 'image',      label: 'Uploads', icon: Image,    activeClass: 'text-violet-600', gradient: 'from-violet-500 to-fuchsia-500' },
  { key: 'background', label: 'BG',      icon: Sparkles, activeClass: 'text-violet-600', gradient: 'from-violet-500 to-fuchsia-500' },
  { key: 'text',       label: 'Text',    icon: Type,     activeClass: 'text-violet-600', gradient: 'from-violet-500 to-fuchsia-500' },
  { key: 'icon',       label: 'Icons',   icon: Sparkles, activeClass: 'text-violet-600', gradient: 'from-violet-500 to-fuchsia-500' },
];

// On a phone the sheet shows one section at a time, chosen from one pinned row
// of tabs: the photo's own controls, one of the add tabs above, or the layers.
type PhoneView = 'photo' | 'add' | 'layers';

const PHONE_TAB_ICONS: Record<TabKey, React.ElementType> = {
  background: Palette, text: Type, icon: Sparkles, image: ImagePlus,
};

function SheetTab({ label, icon: Icon, active, onClick, phone = false }: {
  label: string; icon: React.ElementType; active: boolean; onClick: () => void; phone?: boolean;
}) {
  return (
    <button onClick={onClick} aria-pressed={active}
      className={clsx('flex-1 min-w-0 flex flex-col items-center justify-center gap-1 py-1.5 rounded-lg transition-all duration-300 relative overflow-hidden',
        active
          ? 'bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white shadow-md shadow-violet-200'
          : 'text-slate-500 hover:text-slate-600 scale-95')}>
      <Icon className={clsx('w-4 h-4 transition-all', active ? 'text-white' : 'text-slate-500')} />
      <span className={clsx('font-medium uppercase transition-all', phone ? 'text-[10px]' : 'text-[9px]', active ? 'text-white' : 'text-slate-500')}>
        {label}
      </span>
    </button>
  );
}

// ─── Shared sub-components ────────────────────────────────────────────────────

/** A number box that lets the customer finish typing. The value is applied as
 *  soon as it is a whole number within [min, max], and corrected into the range
 *  only when the box loses focus or Enter is pressed: correcting it on every
 *  keystroke turned "16" into 86 (the "1" was raised to the minimum first). */
function DraftNumberInput({ value, min, max, onCommit, onFocus, className, label }: {
  value: number; min: number; max: number;
  onCommit: (v: number) => void; onFocus?: () => void; className?: string; label: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    if (draft === null) return;
    const n = parseInt(draft, 10);
    if (Number.isFinite(n)) onCommit(Math.max(min, Math.min(max, n)));
    setDraft(null);
  };
  return (
    <input type="number" inputMode="numeric" min={min} max={max}
      value={draft ?? String(value)}
      onFocus={onFocus}
      aria-label={label}
      onChange={e => {
        setDraft(e.target.value);
        const n = parseInt(e.target.value, 10);
        if (Number.isFinite(n) && n >= min && n <= max) onCommit(n);
      }}
      onBlur={finish}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); finish(); }
        else if (e.key === 'Escape' && draft !== null) { e.stopPropagation(); setDraft(null); }
      }}
      className={className} />
  );
}

/** The box of a photo or icon added on top of the design, in percent of the
 *  canvas: the picture's own shape, `widthPct` (30) of the canvas wide, made
 *  smaller when that would be taller than 60% of it. */
export function addedPhotoBox(imgW: number, imgH: number, canvasW: number, canvasH: number, widthPct = 30): { width: number; height: number } {
  if (!(imgW > 0 && imgH > 0 && canvasW > 0 && canvasH > 0)) return { width: widthPct, height: widthPct };
  let width = widthPct;
  let height = width * (canvasW / canvasH) * (imgH / imgW);
  if (height > 60) { width *= 60 / height; height = 60; }
  return { width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100 };
}

// The phone's way to add another icon or photo while one is selected: its
// settings fill the sheet, and the add controls below them went unseen.
const PHONE_ADD_BUTTON = 'shrink-0 h-9 px-3 flex items-center gap-1.5 rounded-lg bg-indigo-600 text-white text-[11px] font-medium uppercase cursor-pointer';

/** Opacity of an added picture: its label, value and slider, on one line on a
 *  phone. */
function OpacityControl({ value, tone, onChange }: { value: number; tone: 'emerald' | 'rose'; onChange: (v: number) => void }) {
  const percent = Math.round(value * 100);
  return (
    <div className="flex items-center gap-4 py-1 md:block md:space-y-3 md:py-0">
      <div className="flex items-center justify-between gap-2 md:gap-0">
        <label className="text-[11px] font-medium text-slate-500 uppercase min-w-[50px]">Opacity</label>
        <span className={clsx('hidden md:inline text-[11px] font-mono font-medium', tone === 'emerald' ? 'text-emerald-600' : 'text-rose-600')}>{percent}%</span>
      </div>
      <input type="range" min="0" max="100" step="5" value={percent}
        onChange={e => onChange(parseInt(e.target.value) / 100)}
        aria-label="Opacity" aria-valuetext={`${percent} percent`}
        className={clsx('flex-1 md:w-full h-1 bg-slate-100 rounded-full appearance-none cursor-pointer', tone === 'emerald' ? 'accent-emerald-500' : 'accent-rose-500')} />
      <span className={clsx('md:hidden w-10 text-right text-[11px] font-mono font-medium', tone === 'emerald' ? 'text-emerald-600' : 'text-rose-600')}>{percent}%</span>
    </div>
  );
}

/** A picture's own pixel size, read from an image that is never put on the
 *  page; null when it does not load within a moment (the icon is then taken
 *  as square, which nearly all are). */
function pictureSize(src: string): Promise<{ width: number; height: number } | null> {
  return new Promise(resolve => {
    const img = new window.Image();
    const timer = setTimeout(() => resolve(null), 1500);
    const done = (size: { width: number; height: number } | null) => { clearTimeout(timer); resolve(size); };
    img.onload = () => done(img.naturalWidth > 0 && img.naturalHeight > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = src;
  });
}

/** A step button that keeps stepping while it is held, for a finger or the
 *  mouse; a keyboard press steps once. */
function HoldButton({ onStep, label, className, children }: {
  onStep: () => void; label: string; className?: string; children: React.ReactNode;
}) {
  const stepRef = useRef(onStep);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { stepRef.current = onStep; });
  const stop = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  useEffect(() => stop, []);
  const start = () => {
    stop();
    stepRef.current();
    const tick = () => { stepRef.current(); timerRef.current = setTimeout(tick, 80); };
    timerRef.current = setTimeout(tick, 400);
  };
  return (
    <button type="button" aria-label={label}
      onPointerDown={e => { if (e.button === 0) start(); }}
      onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      onContextMenu={e => e.preventDefault()}
      // A click with no pointer behind it is the keyboard's.
      onClick={e => { if (e.detail === 0) onStep(); }}
      className={clsx('select-none touch-manipulation [-webkit-touch-callout:none]', className)}>
      {children}
    </button>
  );
}

/** Rotation slider + 90deg increment + number input — Premium version */
/** Centre and middle only: what a text offers, alone or in a group (its box is its wrap width). */
function CentreButtons({ onAlign }: { onAlign: (key: 'center' | 'middle') => void }) {
  return (
    <div className="flex items-center gap-2">
      <button onClick={() => onAlign('center')} title="Center" className="flex-1 flex items-center justify-center gap-2 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-100 rounded-lg text-[10px] font-bold text-slate-600 uppercase transition-all">
        <AlignCenterHorizontal className="w-3.5 h-3.5" /> Center H
      </button>
      <button onClick={() => onAlign('middle')} title="Middle" className="flex-1 flex items-center justify-center gap-2 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-100 rounded-lg text-[10px] font-bold text-slate-600 uppercase transition-all">
        <AlignCenterVertical className="w-3.5 h-3.5" /> Center V
      </button>
    </div>
  );
}

function RotationControl({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const sliderId = useId();
  return (
    <div className="flex items-center gap-4 py-1 md:py-2 bg-transparent">
      <label htmlFor={sliderId} className="text-[11px] font-medium text-slate-500 uppercase min-w-[50px]">Rotate</label>
      
      <div className="flex-1 relative h-6 flex items-center group">
        <div className="absolute inset-0 bg-slate-100 rounded-full h-1 my-auto" />
        <input id={sliderId} type="range" min="0" max="359" step="1" value={value} aria-valuetext={`${value} degrees`}
          onChange={e => onChange(parseInt(e.target.value))}
          className="w-full relative z-10 appearance-none bg-transparent cursor-pointer accent-indigo-500" />
      </div>
      
      <div className="flex items-center gap-2">
        <button onClick={() => onChange((value + 90) % 360)} aria-label="Rotate 90 degrees"
          className="w-8 h-8 flex items-center justify-center bg-white text-slate-500 border border-slate-200 rounded-lg hover:text-indigo-600 hover:border-indigo-100 transition-all group/btn">
          <RotateCw className="w-3.5 h-3.5 motion-safe:group-hover/btn:rotate-90 transition-transform duration-500" />
        </button>
        
        <div className="relative">
          <DraftNumberInput min={0} max={359} value={value} onCommit={onChange} label="Rotation in degrees"
            className="w-11 h-8 px-0 text-base md:text-[11px] font-mono font-medium text-center border border-slate-200 rounded-lg bg-white text-slate-700 focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none transition-all" />
          <span className="absolute right-1 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 pointer-events-none">°</span>
        </div>
      </div>
    </div>
  );
}

/** Proportional scale slider + number input — Premium version */
function ScaleControl({ label = "Zoom", width, height, onScale }: { label?: string; width: number; height: number; onScale: (w: number, h: number) => void }) {
  const baseRef = useRef<{ w: number; h: number } | null>(null);
  const sliderId = useId();
  return (
    <div className="flex items-center gap-4 py-1 md:py-2 bg-transparent">
      <label htmlFor={sliderId} className="text-[11px] font-medium text-slate-500 uppercase min-w-[50px]">{label}</label>
      
      <div className="flex-1 relative h-6 flex items-center group">
        <div className="absolute inset-0 bg-slate-100 rounded-full h-1 my-auto" />
        <input id={sliderId} type="range" min="5" max="250" step="1" value={Math.round(width)} aria-valuetext={`${Math.round(width)} percent`}
          onPointerDown={() => { baseRef.current = { w: width, h: height }; }}
          onChange={e => {
            const newW = parseInt(e.target.value);
            const base = baseRef.current ?? { w: width, h: height };
            const ratio = base.h / (base.w || 1);
            onScale(newW, Math.max(1, Math.min(250, Math.round(newW * ratio))));
          }}
          className="w-full relative z-10 appearance-none bg-transparent cursor-pointer accent-indigo-500" />
      </div>
      
      <div className="relative">
        <DraftNumberInput min={5} max={250} value={Math.round(width)} label={`${label} in percent`}
          onFocus={() => { baseRef.current = { w: width, h: height }; }}
          onCommit={newW => {
            const base = baseRef.current ?? { w: width, h: height };
            const ratio = base.h / (base.w || 1);
            onScale(newW, Math.max(1, Math.min(250, Math.round(newW * ratio))));
          }}
          className="w-11 h-8 px-0 text-base md:text-[11px] font-mono font-medium text-center border border-slate-200 rounded-lg bg-white text-slate-700 focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none transition-all" />
        <span className="absolute right-1 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 pointer-events-none">%</span>
      </div>
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export function CanvasEditorSidebar({
  allowBackSwipe,
  editingCanvas,
  layout,
  selectedLayer,
  setSelectedLayer,
  selectedGroupIds,
  onGroupAlign,
  groupAlignments,
  onGroupDelete,
  handleAlign,
  handleOverlayAlign,
  handleUpdateTransform,
  handleSaveChanges,
  getFileUrl,
  debouncedRender,
  pushUndo,
  loadGoogleFont,
  selectedFonts,
  fontLanguages,
  getImageMetadata,
  calculateSmartCropOffsets,
  expandPdfPages,
  serverHeicConvert,
  onUploadWarning,
  unprintableFor,
  textRemoved = false,
  curveEnabled, mainPhoto, addImageInputRef, mainPhotoInputRef, mainPhotoSlotRef, apiBase,
  getAuthHeaders,
}: CanvasEditorSidebarProps) {

  // An image the customer added is controlled on the Image tab, with the photos
  // in the print areas; Uploads only adds. Icons and stickers keep their tab.
  const isAddedImage = (sel: LayerSelection): boolean => {
    if (sel.type !== 'image') return false;
    const ov = editingCanvas?.overlays[sel.index];
    return ov?.type === 'image' && ov.source === 'local';
  };
  const tabForSelection = (sel: LayerSelection): TabKey | null => {
    if (sel.type === 'text' || sel.type === 'arcText') return 'text';
    if (sel.type !== 'image') return null;
    return isAddedImage(sel) ? null : 'icon';
  };
  // The modal can open with an image already selected (one that couldn't be
  // recovered), so the first tab follows the selection too.
  const [activeAddTab, setActiveAddTab] = useState<TabKey>(() => tabForSelection(selectedLayer) ?? 'image');
  const isPhone = useIsPhone();
  // A product printed straight onto its material has no background colour
  // and no Blur Effect: where nothing is placed, nothing prints
  // (printSheet.background).
  const seeThrough = transparentBackground(layout?.printSheet);
  // A vector print has no background and no main photo.
  const vector = Boolean(layout?.vectorOutput);
  // How many colours its file may hold (1 is black only); undefined for any.
  const colourLimit: number | undefined = vector ? layout.vectorColours : undefined;
  // White shows on a product that is not white paper. Where one ink prints, it
  // may be any colour only when every side is such a product.
  const everySide: boolean = layout?.surfaces?.length
    ? layout.surfaces.every((side: { printSheet?: unknown }) => transparentBackground(side.printSheet as never))
    : seeThrough;
  const whiteOffered = colourLimit === 1 ? everySide : seeThrough;
  const anyColour = colourLimit === 1 && everySide;
  // Black would hardly show on a dark product, so things there start white.
  const darkProduct = useDarkProduct(seeThrough ? resolveMaskSlots(layout).frameMaskUrl : null, layout);
  const startColour = darkProduct ? '#ffffff' : '#000000';
  const addTabs = seeThrough || vector ? ADD_TABS.filter(t => t.key !== 'background') : ADD_TABS;
  const [phoneView, setPhoneView] = useState<PhoneView>(() => (tabForSelection(selectedLayer) || layout?.vectorOutput ? 'add' : 'photo'));

  // ── Auto-switch tab when overlay is selected on canvas ───────────────────
  // React docs' "adjust state when a prop changes" pattern — guard a
  // render-phase setState with a stable identity check on the dependency.
  // Avoids the cascading-render hazard of doing this inside useEffect
  // (https://react.dev/learn/you-might-not-need-an-effect).
  const selectionKey = `${selectedLayer.type}:${selectedLayer.index}`;
  const [lastSelectionKey, setLastSelectionKey] = useState(selectionKey);
  const fieldId = useId();
  const iconBrowserRef = useRef<HTMLDivElement>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const [iconOpenSignal, setIconOpenSignal] = useState(0);
  const [converting, setConverting] = useState(false);
  // The card as it is now, for work that finishes after further edits.
  // Null once the editor is closed.
  const latestCanvas = useRef<CanvasItem | null>(editingCanvas);
  useEffect(() => {
    latestCanvas.current = editingCanvas;
    return () => { latestCanvas.current = null; };
  });

  // ── Curved text (docs/CURVED_TEXT_PRD.md): every change goes through editRing,
  // so a ring is never saved at a size or radius the print would refuse.
  const [ringRefused, setRingRefused] = useState<string | null>(null);
  const baseRingEnv = ringEditEnv(layout?.canvas);
  /** Curved letters on this side in rings other than `except` (the per-side cap is on all rings together). */
  const lettersElsewhere = (card: CanvasItem, except = -1) =>
    card.overlays.reduce((n, o, i) => (o.type === 'arcText' && i !== except ? n + ringLetters(o.text) : n), 0);
  const ringEnv = baseRingEnv && editingCanvas
    ? { ...baseRingEnv, lettersElsewhere: lettersElsewhere(editingCanvas, selectedLayer.type === 'arcText' ? selectedLayer.index : -1) }
    : null;
  // While a ring's font loads (the one wait, so the ring is measured in the font it is drawn in) the
  // controls are locked: nothing from the sidebar can change the card in between.
  const [ringBusy, setRingBusy] = useState(false);
  // Fetch the ring's font as the editor opens, so the first curved text does not wait for it.
  const warmRingFamily = selectedFonts[0] || DEFAULT_OVERLAY_FONT;
  useEffect(() => { if (curveEnabled) void loadRingFonts([{ fontFamily: warmRingFamily }]); }, [curveEnabled, warmRingFamily]);
  const afterRingFont = async (family: string, then: () => void) => {
    setRingBusy(true);
    try { await loadRingFonts([{ fontFamily: family }]); } finally { setRingBusy(false); }
    then();
  };
  // They act on the card as the control found it; the font wait above locks the controls meanwhile.
  const addRing = (card: CanvasItem) => {
    if (!ringEnv) return;
    if (!sideHasRoom(lettersElsewhere(card))) { setRingRefused(SIDE_FULL); return; }
    pushUndo(card, true);
    const ring = { ...newRing(selectedFonts[0] || DEFAULT_OVERLAY_FONT, randomId(), ringEnv), color: startColour };
    const updated: CanvasItem = { ...card, overlays: [...card.overlays, { type: 'arcText', ...ring }] };
    debouncedRender(updated);
    setRingRefused(null);
    setSelectedLayer({ type: 'arcText', index: updated.overlays.length - 1 });
  };
  const editRingAt = (idx: number, patch: RingPatch, card: CanvasItem) => {
    const current = card.overlays[idx];
    if (!ringEnv || !current || current.type !== 'arcText') return;
    const { type: _type, ...ring } = current;
    const result = editRing(ring, patch, { ...ringEnv, lettersElsewhere: lettersElsewhere(card, idx) });
    if (!result.accepted) { setRingRefused(result.reason ?? null); return; }
    setRingRefused(result.notice ?? null);
    pushUndo(card, true);
    debouncedRender({ ...card, overlays: card.overlays.map((o, i) => (i === idx ? { type: 'arcText', ...result.overlay } : o)) });
  };
  // Opens the icon search and brings it to the top of the sheet's own scroll
  // area. Not scrollIntoView: that also scrolled the sheet itself, which is
  // clipped, and the tabs went off the top with no way to bring them back.
  const showIconSearch = () => {
    setIconOpenSignal(n => n + 1);
    requestAnimationFrame(() => {
      const body = scrollBodyRef.current;
      const target = iconBrowserRef.current;
      if (!body || !target) return;
      body.scrollTo({ top: body.scrollTop + target.getBoundingClientRect().top - body.getBoundingClientRect().top, behavior: 'smooth' });
    });
  };
  if (selectionKey !== lastSelectionKey) {
    setLastSelectionKey(selectionKey);
    setRingRefused(null);
    const tab = tabForSelection(selectedLayer);
    if (tab) setActiveAddTab(tab);
    // The phone sheet follows a tap on the canvas, except from the Layers
    // tab, where picking a row only selects it so the list stays in view.
    if (phoneView !== 'layers') {
      if (tab) setPhoneView('add');
      else if (selectedLayer.type === 'frame' || selectedLayer.type === 'canvas' || isAddedImage(selectedLayer)) setPhoneView('photo');
    }
  }

  if (!editingCanvas) return null;

  // ── Shared delete helper ─────────────────────────────────────────────────
  const deleteOverlay = (idx: number) => {
    pushUndo(editingCanvas, true);
    debouncedRender({ ...editingCanvas, overlays: editingCanvas.overlays.filter((_, i) => i !== idx) });
    // Nothing selected afterwards, as after deleting several items together.
    setSelectedLayer({ type: 'canvas', index: -1 });
  };

  // A print-area photo as a floating image sitting where its print area is.
  // Used when the photo is moved up in Layers and when another image takes its
  // print area, so the replaced photo is never simply lost.
  const overlayFromFrame = (fIdx: number): Overlay | null => {
    const frame = editingCanvas.frames[fIdx];
    if (!frame || !frame.originalFile) return null;
    const canvasW = layout?.canvas?.width || 1200;
    const canvasH = layout?.canvas?.height || 1800;
    const layoutFrame = layout?.frames?.[fIdx] || { x: 0, y: 0, width: canvasW, height: canvasH };
    // Normalize layout dimensions if they are percentages
    const isPercent = layoutFrame.width <= 1 && layoutFrame.height <= 1;
    // On a print that wraps the photo sits in the print area inside the saved frame.
    const wrapBox = wrapGuidesPx(layout?.printSheet, layout?.canvas, layoutFrame, canvasW, canvasH)?.visible;
    const fw = wrapBox?.width ?? (isPercent ? layoutFrame.width * canvasW : layoutFrame.width);
    const fh = wrapBox?.height ?? (isPercent ? layoutFrame.height * canvasH : layoutFrame.height);
    const fx = wrapBox?.x ?? (isPercent ? layoutFrame.x * canvasW : layoutFrame.x);
    const fy = wrapBox?.y ?? (isPercent ? layoutFrame.y * canvasH : layoutFrame.y);
    // Overlay expects percentages 0-100
    return {
      type: 'image',
      id: `ov-${randomId()}`,
      src: getFileUrl(frame.originalFile),
      originalFile: frame.originalFile,
      fileId: frame.fileId,
      source: 'local',
      x: (fx / canvasW) * 100,
      y: (fy / canvasH) * 100,
      width: (fw / canvasW) * 100,
      height: (fh / canvasH) * 100,
      rotation: frame.rotation,
      opacity: 1,
      label: frame.originalFile.name || 'Moved Image',
    };
  };

  // Puts a photo into a print area at the default fit: the area keeps the Fit /
  // Cover choice it has, the photo starts unzoomed, unturned and (in Cover)
  // smart-cropped, whatever the photo it replaces was set to. An added image it
  // came from (removeOverlayIdx) is swapped for the photo that was in the area,
  // which floats where the added image was: nothing is lost, and it is not there twice.
  const placeInFrame = async (fIdx: number, file: File, fileId?: string, removeOverlayIdx?: number) => {
    const current = editingCanvas.frames[fIdx];
    if (!current) return;
    pushUndo(editingCanvas, true);
    let offset = { x: 0, y: 0 };
    if (current.fitMode === 'cover') {
      const { element } = await getImageMetadata(file);
      const canvasW = layout?.canvas?.width || 1200;
      const canvasH = layout?.canvas?.height || 1800;
      const frameSpec = layout?.frames?.[fIdx] || { x: 0, y: 0, width: canvasW, height: canvasH };
      const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
      const wrapBox = wrapGuidesPx(layout?.printSheet, layout?.canvas, frameSpec, canvasW, canvasH)?.visible;
      const fw = wrapBox?.width ?? (isPercent ? frameSpec.width * canvasW : frameSpec.width);
      const fh = wrapBox?.height ?? (isPercent ? frameSpec.height * canvasH : frameSpec.height);
      offset = await calculateSmartCropOffsets(element, fw, fh, 0, fileId ? `${fileId}:${fw}x${fh}:0` : undefined);
    }
    const frames = editingCanvas.frames.map((f, i) => i === fIdx
      ? { ...f, originalFile: file, fileId, fileName: file.name, fileSize: file.size, autoRepeat: undefined, offset, scale: 1, rotation: 0 }
      : f);
    let overlays = editingCanvas.overlays;
    if (removeOverlayIdx !== undefined) {
      let replaced = overlayFromFrame(fIdx);
      const taken = editingCanvas.overlays[removeOverlayIdx];
      if (replaced && taken?.type === 'image') {
        // It floats where the added image was, as big as that was across and in its own
        // shape. At the size of the print area it sat on top of the new main photo and hid it.
        let size: { width: number; height: number } | null = null;
        try {
          const meta = await getImageMetadata(current.originalFile as File);
          size = { width: meta.width, height: meta.height };
        } catch { /* keep the added image's box */ }
        const box = size
          ? addedPhotoBox(size.width, size.height, layout?.canvas?.width || 1200, layout?.canvas?.height || 1800, taken.width)
          : { width: taken.width, height: taken.height };
        replaced = { ...replaced, x: taken.x, y: taken.y, ...box };
      }
      overlays = replaced
        ? editingCanvas.overlays.map((o, i) => (i === removeOverlayIdx ? replaced : o))
        : editingCanvas.overlays.filter((_, i) => i !== removeOverlayIdx);
    }
    debouncedRender({ ...editingCanvas, frames, overlays });
    setSelectedLayer({ type: 'frame', index: fIdx });
  };

  // PDF pages are expanded first (see pdf-import.ts), then iPhone HEIC photos
  // are converted to JPEG (see heic-convert.ts), then unsupported types (e.g.
  // .svg) are dropped — they'd preview in the browser but fail to render
  // server-side.
  const prepareImageFiles = async (picked: File[], maxSelectable: number | null) => {
    onUploadWarning(null);
    const expandedFiles = await expandPdfPages(picked, { maxSelectable });
    const { accepted, warning } = await convertAndPartitionFiles(expandedFiles, serverHeicConvert);
    onUploadWarning(warning);
    return accepted;
  };

  const handleMainPhotoPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    const slot = mainPhotoSlotRef?.current ?? 0;
    if (!mainPhoto || picked.length === 0) return;
    mainPhoto.setBusy(true);
    try {
      const [file] = await prepareImageFiles(picked, 1);
      if (!file) return;
      if (!(await isImageComplete(file))) {
        onUploadWarning('That image appears incomplete. Please export it again and try once more.');
        return;
      }
      const placed = await mainPhoto.place(file, slot, latestCanvas.current?.frames[slot]?.fitMode ?? 'contain');
      // The card as it is now; null when the editor was closed meanwhile.
      const card = latestCanvas.current;
      if (!card?.frames[slot]) return;
      pushUndo(card, true);
      debouncedRender({ ...card, frames: card.frames.map((f, i) => (i === slot ? frameWithPhoto(f, placed) : f)) });
      setSelectedLayer({ type: 'frame', index: slot });
    } catch (err) {
      console.error('[main-photo]', err);
      onUploadWarning('That image could not be opened. Please try another one.');
    } finally {
      mainPhoto.setBusy(false);
    }
  };

  const convertToLineArt = async (files: File[]) => {
    setConverting(true);
    try {
      // One at a time: each is decoded whole on a web worker.
      const drawn: (File | null)[] = [];
      for (const f of files) drawn.push(colourLimit
        ? await fetchColourArt(f, apiBase ?? '', getAuthHeaders, { colours: colourLimit, white: seeThrough })
        : await fetchLineArt(f, apiBase ?? '', getAuthHeaders));
      return drawn;
    } finally {
      setConverting(false);
    }
  };

  // Where the colours are limited the picture prints only converted, so one that
  // could not be is not added.
  const convertedOnly = (picked: File[], drawn: (File | null)[]) => {
    if (drawn.includes(null)) onUploadWarning(`That picture could not be prepared for this product. ${
      colourLimit === 1 && !seeThrough ? 'It prints in black only, and there is nothing dark in it to print. ' : ''}Please try again or use another one.`);
    return picked.map((from, i) => ({ from, file: drawn[i] })).filter((p): p is { from: File; file: File } => p.file !== null);
  };

  const convertArt = (source: File, colours: number, recolour?: ReadonlyMap<string, string>) =>
    fetchColourArt(source, apiBase ?? '', getAuthHeaders, { colours, white: seeThrough || Boolean(recolour), recolour });

  // Where the colours are limited, a picture goes on the card as the layout and
  // the order's number of colours made it; its other ways to print are kept for
  // "Print as" beside it.
  const withVersions = async (kept: { from: File; file: File }[]) => {
    const made: { from: File; file: File; versions: File[] }[] = [];
    for (const { from, file } of kept) {
      setConverting(true);
      try {
        const versions = await colourVersions(from, file, whiteOffered, convertArt);
        const asMade = versions.includes(file) ? file : versions[0] ?? file;
        const white = darkProduct && versionName(asMade) === 'Black' && versions.find(v => versionName(v) === 'White');
        made.push({ from, file: white || asMade, versions });
      } finally {
        setConverting(false);
      }
    }
    return made;
  };

  const applyVersion = (oIdx: number, file: File, versions?: File[]) => {
    const card = latestCanvas.current;
    if (!card) return;
    pushUndo(card, true);
    debouncedRender({ ...card, overlays: card.overlays.map((o, i) => i === oIdx && o.type === 'image'
      ? { ...o, src: getFileUrl(file), originalFile: file, versions: versions ?? o.versions, fileId: undefined }
      : o) });
  };

  const applyOwnColour = async (oIdx: number, colour: string, black: File, versions: File[]) => {
    setConverting(true);
    try {
      const made = await inColour(black, colour, convertArt);
      if (made) applyVersion(oIdx, made, [...versions, made]);
      else onUploadWarning('That colour could not be applied. Please try again.');
    } finally {
      setConverting(false);
    }
  };

  // An icon goes through the same conversion as a picture, so any icon fits the limit.
  const convertedIcon = async (icon: ImageOverlay, size: { width: number; height: number } | null) => {
    const longest = Math.max(size?.width ?? 1, size?.height ?? 1);
    const px = (side?: number) => Math.max(MIN_RASTER_PX, Math.round(((side ?? 1) / longest) * 1024));
    try {
      const picture = await rasterizeSvgUrl(ownIconUrl(icon.src), px(size?.width), px(size?.height), rasterFileName(icon.label));
      const art = convertedOnly([picture], await convertToLineArt([picture]))[0]?.file;
      if (art && darkProduct && colourLimit && whiteOffered && versionName(art) === 'Black') {
        return await convertArt(art, 1, new Map([['#000000', '#ffffff']])) ?? art;
      }
      return art;
    } catch (err) {
      console.error('[icon]', err);
      onUploadWarning('That icon could not be prepared. Please try again or choose another one.');
    }
  };

  // Keeps the lost image's place, size and rotation. The fileId is cleared so
  // the new File is stored for the next restore.
  const replaceLostImage = async (picked: File[], oIdx: number) => {
    const [from] = await prepareImageFiles(picked, 1);
    if (!from) return;
    const [made] = colourLimit
      ? await withVersions(convertedOnly([from], await convertToLineArt([from])))
      : [{ file: from, versions: undefined }];
    const file = made?.file;
    const card = latestCanvas.current;
    if (!file || !card) return;
    pushUndo(card, true);
    const newOverlays = card.overlays.map((o, i) => i === oIdx && o.type === 'image'
      ? { ...o, src: getFileUrl(file), originalFile: file, versions: made.versions, fileId: undefined, label: from.name }
      : o);
    debouncedRender({ ...card, overlays: newOverlays });
  };

  // The add controls of the Icons and Uploads tabs. Shown on their own when
  // nothing of that kind is selected, and under the selected image's settings
  // otherwise: until 2026-10-13 selecting an icon or sticker hid them, so a
  // second one could only be added after selecting some other layer.
  const handleAddPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
                        if (!e.target.files?.length) return;
                        const rawFiles = Array.from(e.target.files);
                        e.target.value = '';
                        let picked = await prepareImageFiles(rawFiles, null);
                        if (picked.length === 0) return;
                        // A vector layout shows each picture as it will print
                        // (line art, or a logo without its paper), from the start.
                        let drawn = vector ? await convertToLineArt(picked) : [];
                        let versions: (File[] | undefined)[] = [];
                        if (colourLimit) {
                          const kept = await withVersions(convertedOnly(picked, drawn));
                          if (kept.length === 0) return;
                          versions = kept.map(k => k.versions);
                          picked = kept.map(k => k.from);
                          drawn = kept.map(k => k.file);
                        }
                        const files = picked.map((file, i) => drawn[i] ?? file);
                        // The box takes the photo's own shape. Its sides are
                        // percentages of a canvas that is rarely square, so
                        // equal numbers squeezed every photo into the
                        // canvas's shape.
                        const canvasW = layout?.canvas?.width || 1200;
                        const canvasH = layout?.canvas?.height || 1800;
                        const boxes = await Promise.all(files.map(async file => {
                          try {
                            const { width, height } = await getImageMetadata(file);
                            return addedPhotoBox(width, height, canvasW, canvasH);
                          } catch {
                            return { width: 30, height: 30 };
                          }
                        }));
                        // Converting takes seconds: add to the card as it is now.
                        // Null when the editor was closed (Escape) meanwhile.
                        const card = latestCanvas.current;
                        if (!card) return;
                        pushUndo(card, true);
                        let updated = { ...card };
                        for (const [i, file] of files.entries()) {
                          const newOverlay: Overlay = {
                            id: Math.random().toString(36).slice(2, 11),
                            type: 'image', src: getFileUrl(file), originalFile: file,
                            source: 'local', x: 50, y: 50, ...boxes[i],
                            rotation: 0, opacity: 1, label: picked[i].name,
                            ...(drawn[i] ? { isLineArt: true, ...(colourLimit ? { versions: versions[i] } : { altFile: picked[i] }) } : {}),
                          };
                          updated = { ...updated, overlays: [...updated.overlays, newOverlay] };
                        }
                        debouncedRender(updated);
                        setSelectedLayer({ type: 'image', index: updated.overlays.length - 1 });
                      };

  const addIconBlock = (
                <div className="w-full">
                  <IconBrowser apiBase={apiBase} getAuthHeaders={getAuthHeaders} openSignal={iconOpenSignal} onAddImage={async imgOverlay => {
                    // An icon's box is in percent of a canvas that is rarely
                    // square, so the equal numbers it comes with squeezed it.
                    const size = await pictureSize(ownIconUrl(imgOverlay.src));
                    const box = addedPhotoBox(size?.width ?? 1, size?.height ?? 1,
                      layout?.canvas?.width || 1200, layout?.canvas?.height || 1800, imgOverlay.width);
                    let converted: Partial<ImageOverlay> = {};
                    if (colourLimit) {
                      const file = await convertedIcon(imgOverlay, size);
                      if (!file) return;
                      converted = { source: 'local', src: getFileUrl(file), originalFile: file, isLineArt: true };
                    }
                    const card = colourLimit ? latestCanvas.current : editingCanvas;
                    if (!card) return;
                    pushUndo(card, true);
                    const newOverlay: Overlay = { type: 'image', ...imgOverlay, ...box, ...converted };
                    const updated = { ...card, overlays: [...card.overlays, newOverlay] };
                    debouncedRender(updated);
                    setSelectedLayer({ type: 'image', index: updated.overlays.length - 1 });
                  }} />
                </div>
  );
  const addPhotoBlock = (
                <div>
                  <label className="group relative w-full flex flex-col items-center justify-center gap-2 p-4 bg-slate-50 border-2 border-dashed border-slate-200 rounded-lg text-rose-500 hover:bg-white hover:border-rose-200 transition-all cursor-pointer overflow-hidden shadow-sm">
                    <div className="p-3 bg-rose-50 rounded-lg shadow-inner motion-safe:group-hover:scale-110 transition-all duration-500">
                      <ImagePlus className="w-6 h-6" />
                    </div>
                    <div className="text-center">
                      <p className="text-[11px] font-medium uppercase">Add image</p>
                      {!vector && <p className="text-[10px] text-slate-500 uppercase tracking-tight opacity-80">On top of the main photo</p>}
                    </div>
                    <input type="file" multiple accept={IMAGE_AND_PDF_ACCEPT_ATTR} className="hidden"
                      onChange={handleAddPhotos} />
                  </label>
                </div>
  );

  // A modal dialog sits over the whole editor, so nothing is moved, switched or
  // closed by a click while a picture converts.
  const convertingCover = converting && (
    <dialog ref={el => { if (el && !el.open) el.showModal(); }} onCancel={e => e.preventDefault()}
      className="rounded-xl bg-white px-4 py-3 shadow-xl ring-1 ring-slate-900/5 backdrop:bg-white/60 cursor-wait">
      <p role="status" className="text-xs text-slate-700">{(colourLimit ?? 0) > 1 ? 'Preparing your picture for print. A photo or a shaded logo becomes black lines…' : 'Turning your picture into line art…'}</p>
    </dialog>
  );

  const layersPanel = (
        <LayersPanel
          alwaysOpen={isPhone}
          editingCanvas={editingCanvas}
          selected={selectedLayer}
          selectedIds={selectedGroupIds}
          onSelect={setSelectedLayer}
          onDeleteOverlay={oIdx => {
            pushUndo(editingCanvas, true);
            const updated = { ...editingCanvas, overlays: editingCanvas.overlays.filter((_, i) => i !== oIdx) };
            debouncedRender(updated);
            const onOverlay = selectedLayer.type !== 'frame' && selectedLayer.type !== 'canvas';
            if (onOverlay && selectedLayer.index === oIdx) setSelectedLayer({ type: 'canvas', index: -1 });
            else if (onOverlay && selectedLayer.index > oIdx) setSelectedLayer({ ...selectedLayer, index: selectedLayer.index - 1 });
          }}
          onReorderOverlays={newOverlays => {
            pushUndo(editingCanvas, true);
            debouncedRender({ ...editingCanvas, overlays: newOverlays });
          }}
          onMakeMainPhoto={!vector && editingCanvas.frames.length === 1 ? (oIdx => {
            const ov = editingCanvas.overlays[oIdx];
            if (ov?.type !== 'image' || !ov.originalFile || isLostLocalImage(ov)) return;
            void placeInFrame(0, ov.originalFile, ov.fileId, oIdx);
          }) : undefined}
        />
  );

  // Several items selected together: the group's own short panel takes the
  // place of one item's settings.
  const groupCount = selectedGroupIds?.length ?? 0;
  const groupSelected = groupCount >= 2;
  const addedImageSelected = isAddedImage(selectedLayer);
  const showImageProps = !groupSelected && addedImageSelected && (!isPhone || phoneView === 'photo');
  const showFrameProps = !groupSelected && !addedImageSelected && (isPhone
    ? phoneView === 'photo'
    : selectedLayer.type === 'frame' || selectedLayer.type === 'canvas');

  return (
    // Mobile (<md): a bottom sheet of one fixed height (so the canvas does not
    // jump between tabs) with the tabs pinned on top and one section below.
    // Save and the layers bar are not in it: Save sits in the modal's top row.
    // md+: the classic fixed-width right rail.
    <div className="w-full h-[48dvh] max-h-[340px] md:h-auto border-t rounded-t-2xl shadow-2xl md:w-[380px] md:max-w-[380px] md:max-h-none md:border-t-0 md:rounded-none md:shadow-xl shrink-0 flex-none border-l border-slate-200/50 bg-white/95 backdrop-blur-3xl flex flex-col overflow-hidden relative z-20">
      {mainPhoto && (
        <input ref={mainPhotoInputRef} type="file" accept={IMAGE_AND_PDF_ACCEPT_ATTR} className="hidden"
          aria-label="Upload your image" onChange={e => { void handleMainPhotoPicked(e); }} />
      )}
      {addImageInputRef && (
        <input ref={addImageInputRef} type="file" multiple accept={IMAGE_AND_PDF_ACCEPT_ATTR} className="hidden"
          aria-label="Upload your image" onChange={handleAddPhotos} />
      )}
      {/* Subtle Background Blobs for Premium feel */}
      <div className="absolute -top-32 -right-32 w-80 h-80 bg-indigo-50/50 blur-[100px] -z-10 rounded-full" />
      <div className="absolute top-1/2 -left-32 w-64 h-64 bg-fuchsia-50/30 blur-[80px] -z-10 rounded-full" />
      
      {isPhone && (
        <div className="px-3 pt-3 pb-1 touch-none">
          <div className="flex items-center p-1 bg-slate-50 rounded-lg border border-slate-100">
            <SheetTab phone label="Image" icon={Image} active={phoneView === 'photo'}
              onClick={() => {
                setPhoneView('photo');
                if (selectedLayer.type !== 'frame' && selectedLayer.type !== 'canvas' && !addedImageSelected) setSelectedLayer({ type: 'frame', index: 0 });
              }} />
            {addTabs.map(tab => (
              <SheetTab phone key={tab.key} label={tab.label} icon={PHONE_TAB_ICONS[tab.key]}
                active={phoneView === 'add' && activeAddTab === tab.key}
                onClick={() => { setActiveAddTab(tab.key); setPhoneView('add'); }} />
            ))}
            <SheetTab phone label="Layers" icon={Layers} active={phoneView === 'layers'}
              onClick={() => setPhoneView('layers')} />
          </div>
        </div>
      )}

      {/* ── Scrollable body ────────────────────────────────────────────────── */}
      <div ref={scrollBodyRef} className={clsx('flex-1 overflow-y-auto px-4 py-2 pb-[calc(1rem+env(safe-area-inset-bottom))] md:py-4 custom-scrollbar', allowBackSwipe ? 'overscroll-y-contain' : 'overscroll-contain')}>
      {/* On a phone the content is always a pixel taller than the area, so the
          area always scrolls and keeps a drag to itself. With nothing to
          scroll, a drag on the sheet moved the page behind the editor, the
          browser's bars slid in and out, and the canvas resized each time. */}
      <div className="space-y-6 min-h-[calc(100%+1px)] md:min-h-0">

        {/* ═══ Several items selected together ════ */}
        {groupSelected && (
          <div className="space-y-2 md:space-y-5" role="group" aria-label="Selected items">
            <div className="flex items-center justify-between gap-2 pb-2 md:pb-4 border-b border-slate-100">
              <div className="flex flex-col min-w-0">
                <p className="text-[11px] font-medium text-slate-900 uppercase truncate">{groupCount} items selected</p>
                <span className="text-[10px] text-slate-500">Drag them to move them together</span>
              </div>
              <button onClick={onGroupDelete} title="Delete" aria-label="Delete selected items"
                className="w-9 h-9 shrink-0 flex items-center justify-center bg-rose-50 text-rose-500 hover:bg-rose-500 hover:text-white rounded-lg transition-all motion-safe:active:scale-90">
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 md:block md:space-y-3">
              <label className="text-[11px] font-medium text-slate-500 uppercase">Position</label>
              {groupAlignments && !groupAlignments.includes('left') ? (
                // A text in the group: centre and middle only, as for a single text.
                <CentreButtons onAlign={key => onGroupAlign?.(key)} />
              ) : (
                <AlignmentToolbar onHAlign={key => onGroupAlign?.(key)} onVAlign={key => onGroupAlign?.(key)} />
              )}
            </div>
            <p className="text-[10px] text-slate-500 leading-relaxed">
              To resize or turn an item, select it on its own.
            </p>
          </div>
        )}

        {/* ═══ Frame properties ════ */}
        {showFrameProps && !vector && (() => {
          const fIdx = selectedLayer.type === 'frame' ? selectedLayer.index : 0;
          const frame = editingCanvas.frames[fIdx];
          if (!frame) return null;
          const pickLabel = frame.originalFile ? 'Replace image' : 'Upload your image';
          // On a phone Zoom sits with the other sliders, above the fold.
          const zoomControl = (
            <ScaleControl label="Zoom" width={frame.scale * 100} height={100}
              onScale={(w) => handleUpdateTransform(fIdx, { scale: w / 100 })} />
          );
          return (
            <div className="space-y-1 md:space-y-3">
              {mainPhoto && (
                <div className="flex gap-2">
                  <button type="button" onClick={() => mainPhoto.pick(fIdx)} disabled={mainPhoto.busy}
                    className="disabled:opacity-60 flex-1 flex items-center justify-center gap-2 p-3 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-all">
                    <ImagePlus className="w-4 h-4 shrink-0" aria-hidden />
                    <span className="text-[11px] font-medium uppercase">{mainPhoto.busy ? 'Preparing image…' : pickLabel}</span>
                  </button>
                  {frame.originalFile && (
                    <button type="button"
                      onClick={() => {
                        pushUndo(editingCanvas, true);
                        debouncedRender({ ...editingCanvas, frames: editingCanvas.frames.map((f, i) => (i === fIdx ? withoutPhoto(f) : f)) });
                      }}
                      className="flex-1 flex items-center justify-center gap-2 p-3 bg-rose-50 text-rose-600 rounded-lg hover:bg-rose-100 transition-all">
                      <Trash2 className="w-4 h-4 shrink-0" aria-hidden />
                      <span className="text-[11px] font-medium uppercase">Remove image</span>
                    </button>
                  )}
                </div>
              )}
              {!frame.originalFile && !mainPhoto && (
                <label className="group w-full flex items-center justify-center gap-3 p-3 bg-slate-50 border-2 border-dashed border-slate-200 rounded-lg text-indigo-600 hover:bg-white hover:border-indigo-200 transition-all cursor-pointer">
                  <ImagePlus className="w-5 h-5 shrink-0" />
                  <span className="text-[11px] font-medium uppercase">
                    {`Add ${mainPhotoName(fIdx, editingCanvas.frames.length).toLowerCase()}`}
                  </span>
                  <input type="file" accept={IMAGE_AND_PDF_ACCEPT_ATTR} className="hidden"
                    onChange={async e => {
                      const picked = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      if (!picked.length) return;
                      const [file] = await prepareImageFiles(picked, 1);
                      if (file) await placeInFrame(fIdx, file);
                    }} />
                </label>
              )}
              {/* Fit */}
              <div className="flex items-center gap-4 py-1 md:py-2 bg-transparent">
                <label className="text-[11px] font-medium text-slate-500 uppercase min-w-[50px]">Fit Mode</label>
                <div className="flex-1 flex gap-1 p-1 bg-slate-50 rounded-lg border border-slate-100 shadow-inner">
                  {(['contain', 'cover'] as FitMode[]).map(mode => (
                    <button key={mode}
                      onClick={async () => {
                        pushUndo(editingCanvas, true);
                        const updatedFrames = await Promise.all(editingCanvas.frames.map(async (f, i) => {
                          if (i !== fIdx) return f;
                          
                          let newOffset = { x: 0, y: 0 };
                          if (mode === 'cover' && f.originalFile) {
                            const { element: imgEl } = await getImageMetadata(f.originalFile);
                            const canvasW = layout?.canvas?.width || 1200;
                            const canvasH = layout?.canvas?.height || 1800;
                            const frameSpec = layout?.frames?.[fIdx] || { x: 0, y: 0, width: canvasW, height: canvasH };
                            const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
                            const wrapBox = wrapGuidesPx(layout?.printSheet, layout?.canvas, frameSpec, canvasW, canvasH)?.visible;
                            const fw = wrapBox?.width ?? (isPercent ? frameSpec.width * canvasW : frameSpec.width);
                            const fh = wrapBox?.height ?? (isPercent ? frameSpec.height * canvasH : frameSpec.height);
                            const ck = f.fileId ? `${f.fileId}:${fw}x${fh}:${f.rotation}` : undefined;
                            newOffset = await calculateSmartCropOffsets(imgEl, fw, fh, f.rotation, ck);
                          }
                          
                          return { ...f, fitMode: mode, scale: 1, offset: newOffset };
                        }));
                        debouncedRender({ ...editingCanvas, frames: updatedFrames });
                      }}
                      className={clsx('flex-1 py-1.5 text-[10px] font-medium rounded-md transition-all uppercase',
                        frame.fitMode === mode 
                          ? 'bg-indigo-600 text-white shadow-sm' 
                          : 'text-slate-500 hover:text-slate-600')}>
                      {mode === 'contain' ? 'Fit' : 'Cover'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Rotation */}
              <RotationControl
                value={frame.rotation || 0}
                onChange={v => handleUpdateTransform(fIdx, { rotation: v })}
              />
              {isPhone && zoomControl}

              {/* Blur Effect + Image Alignment share one row. Blur only applies in
                  contain mode, where a photo whose aspect ratio differs from the
                  frame leaves whitespace; in cover mode it's hidden and alignment
                  takes the whole row. On a phone they stack, one per line. */}
              <div className="flex flex-col gap-2 pt-2 md:flex-row md:items-start md:gap-4 md:pt-4 border-t border-slate-50">
                {frame.fitMode === 'contain' && !seeThrough && (() => {
                  const fillOn = frame.fillStyle === 'blur';
                  return (
                    <div className="min-w-0 flex-1 flex items-center gap-3 md:block md:space-y-2">
                      <div className="flex items-center gap-2 shrink-0">
                        <label className="text-[11px] font-medium text-slate-500 uppercase">Blur Effect</label>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={fillOn}
                          aria-label="Blur Effect — fill empty space with a blurred copy of the photo"
                          onClick={() => {
                            pushUndo(editingCanvas, true);
                            const fillStyle = fillOn ? undefined : ('blur' as const);
                            const updatedFrames = editingCanvas.frames.map((f, i) => i === fIdx ? { ...f, fillStyle } : f);
                            debouncedRender({ ...editingCanvas, frames: updatedFrames });
                          }}
                          className={clsx(
                            'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-indigo-300',
                            fillOn ? 'bg-indigo-600' : 'bg-slate-500',
                          )}
                        >
                          <span className={clsx(
                            'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
                            fillOn ? 'translate-x-[18px]' : 'translate-x-0.5',
                          )} />
                        </button>
                      </div>
                      <p className="text-[10px] leading-4 text-slate-500 min-w-0">Blur the image behind it to fill empty space</p>
                    </div>
                  );
                })()}

                {/* Position / Alignment */}
                <div className="shrink-0 flex items-center justify-between gap-3 md:block md:space-y-2">
                  <label className="text-[11px] font-medium text-slate-500 uppercase">Image Alignment</label>
                  <AlignmentToolbar 
                    onHAlign={v => handleAlign(fIdx, v)}
                    onVAlign={v => handleAlign(fIdx, v)}
                  />
                </div>
              </div>

              {!isPhone && zoomControl}
            </div>
          );
        })()}

        {/* ═══ Settings of an image the customer added (Image tab) ═══ */}
        {showImageProps && (() => {
                const oIdx = selectedLayer.index;
                const imgOverlay = editingCanvas.overlays[oIdx];
                if (!imgOverlay || imgOverlay.type !== 'image') return null;
                const updateImage = (patch: Partial<ImageOverlay>) => {
                  pushUndo(editingCanvas);
                  const newOverlays = editingCanvas.overlays.map((o, i) => i === oIdx ? { ...o, ...patch } : o);
                  debouncedRender({ ...editingCanvas, overlays: newOverlays as Overlay[] });
                };
                return (
                  <div className="space-y-2 md:space-y-5">
                    <div className="flex items-center justify-between gap-2 pb-2 md:pb-4 border-b border-slate-100">
                      <div className="flex flex-col min-w-0 flex-1 md:flex-none md:max-w-[70%]">
                        <p className="text-[11px] font-medium text-slate-900 uppercase truncate">{extraImageName(editingCanvas.overlays, oIdx) ?? imgOverlay.label}</p>
                        <span className="text-[10px] text-slate-500 truncate">{imgOverlay.label}</span>
                      </div>
                      {isPhone && (
                        <label className={PHONE_ADD_BUTTON}>
                          <Plus className="w-3.5 h-3.5" /> Add image
                          <input type="file" multiple accept={IMAGE_AND_PDF_ACCEPT_ATTR} className="hidden" onChange={handleAddPhotos} />
                        </label>
                      )}
                      <button onClick={() => deleteOverlay(oIdx)} title="Delete"
                        className="w-9 h-9 flex items-center justify-center bg-rose-50 text-rose-500 hover:bg-rose-500 hover:text-white rounded-lg transition-all motion-safe:active:scale-90">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    {isLostLocalImage(imgOverlay) && (
                      <div className="space-y-3 p-3 rounded-lg border border-amber-300 bg-amber-50">
                        <p className="flex gap-2 text-[11px] text-amber-800">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          This image couldn&apos;t be loaded on this device, so it won&apos;t print. Re-upload it to keep its place, or delete it.
                        </p>
                        <label className="w-full h-9 flex items-center justify-center gap-2 rounded-lg bg-amber-600 text-white text-[11px] font-medium uppercase hover:bg-amber-700 transition-colors cursor-pointer">
                          <ImagePlus className="w-4 h-4" />
                          Re-upload image
                          <input type="file" accept={IMAGE_AND_PDF_ACCEPT_ATTR} className="hidden"
                            onChange={e => {
                              const picked = Array.from(e.target.files ?? []);
                              e.target.value = '';
                              if (picked.length) void replaceLostImage(picked, oIdx);
                            }} />
                        </label>
                      </div>
                    )}
                    {(imgOverlay.versions?.filter(v => v instanceof File).length ?? 0) > 1 && (
                      <ColourVersions
                        versions={imgOverlay.versions!} current={imgOverlay.originalFile ?? undefined} getFileUrl={getFileUrl}
                        productUrl={resolveMaskSlots(layout).frameMaskUrl} onUse={v => applyVersion(oIdx, v)}
                        onOwn={anyColour ? (colour, black) => { void applyOwnColour(oIdx, colour, black, imgOverlay.versions!); } : undefined}
                      />
                    )}
                    {imgOverlay.altFile instanceof File && imgOverlay.originalFile && (
                      <button type="button"
                        onClick={() => {
                          const other = imgOverlay.altFile as File;
                          pushUndo(editingCanvas, true);
                          debouncedRender({ ...editingCanvas, overlays: editingCanvas.overlays.map((o, i) => i === oIdx && o.type === 'image'
                            ? { ...o, src: getFileUrl(other), originalFile: other, altFile: o.originalFile, isLineArt: !o.isLineArt, fileId: undefined }
                            : o) });
                        }}
                        className="w-full min-h-9 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-[11px] font-medium uppercase text-indigo-700 hover:bg-indigo-100 transition-colors">
                        {imgOverlay.isLineArt ? 'Use original' : 'Use line art'}
                      </button>
                    )}
                    {!vector && imgOverlay.originalFile && !isLostLocalImage(imgOverlay) && editingCanvas.frames.length > 0 && (
                      <div className="space-y-1.5">
                        {editingCanvas.frames.map((f, i) => (
                          <button key={i} type="button"
                            onClick={() => void placeInFrame(i, imgOverlay.originalFile as File, imgOverlay.fileId, oIdx)}
                            title="Print this image in the print area instead of floating it on top. It starts at the default fit."
                            className="w-full min-h-9 px-3 py-1.5 flex items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 text-[11px] font-medium uppercase text-indigo-700 hover:bg-indigo-100 transition-colors">
                            <ImagePlus className="w-4 h-4 shrink-0" />
                            {editingCanvas.frames.length === 1
                              ? 'Make this the main photo'
                              : `Make this ${mainPhotoName(i, editingCanvas.frames.length).toLowerCase()}`}
                          </button>
                        ))}
                      </div>
                    )}
                    {!(colourLimit && imgOverlay.opacity === 1) && <OpacityControl value={imgOverlay.opacity} tone="rose" onChange={opacity => updateImage({ opacity })} />}
                    <div className="space-y-1 pt-1 md:space-y-5 md:pt-5 border-t border-slate-100">
                      <RotationControl value={imgOverlay.rotation || 0}
                        onChange={v => updateImage({ rotation: v })} />
                      <ScaleControl width={imgOverlay.width} height={imgOverlay.height}
                        onScale={(w, h) => updateImage({ width: w, height: h })} />
                    </div>
                  </div>
                );
        })()}

        {/* ═══ Add-object tabs ════════════════════════════════════════════ */}
        {(!isPhone || phoneView === 'add') && (
        <div className="space-y-4">
          {/* Tab bar (on a phone it is the pinned row above) */}
          {!isPhone && (
          <div className="flex items-center p-1 bg-slate-50 rounded-lg border border-slate-100">
            {addTabs.map(tab => (
              <SheetTab key={tab.key} label={tab.label} icon={tab.icon}
                active={activeAddTab === tab.key} onClick={() => setActiveAddTab(tab.key)} />
            ))}
          </div>
          )}

          {/* Tab content */}
          <div className="min-h-[80px] w-full">

            {/* ── Background tab ────────────────────────────────────────── */}
            {activeAddTab === 'background' && !seeThrough && !vector && (
              <div className="space-y-3">
                <div className="flex items-center justify-between p-3 bg-white border border-slate-100 rounded-lg shadow-sm hover:border-indigo-100 transition-all group">
                  <div className="space-y-0.5">
                    <p className="text-[11px] font-medium text-slate-800 uppercase">Background Colour</p>
                    <p className="text-[10px] text-slate-500 uppercase tracking-tight">Base canvas color</p>
                  </div>
                  <ColorPicker value={editingCanvas.bgColor || '#ffffff'} ariaLabel="Background colour"
                    onChange={color => {
                      pushUndo(editingCanvas, true);
                      debouncedRender({ ...editingCanvas, bgColor: color });
                    }} />
                </div>
              </div>
            )}

            {/* ── Text tab ──────────────────────────────────────────────── */}
            {activeAddTab === 'text' && (() => {
              if (selectedLayer.type === 'arcText' && ringEnv) {
                const oIdx = selectedLayer.index;
                const ring = editingCanvas.overlays[oIdx];
                if (!ring || ring.type !== 'arcText') return null;
                return (
                  <CurvePanel
                    overlay={ring} minPx={ringEnv.minPx} refused={ringRefused}
                    busy={ringBusy}
                    onEdit={patch => {
                      // Measured in the font the ring will be drawn in, so wait for it first.
                      if (patch.fontFamily) void afterRingFont(patch.fontFamily, () => editRingAt(oIdx, patch, editingCanvas));
                      else editRingAt(oIdx, patch, editingCanvas);
                    }}
                    onPosition={position => editRingAt(oIdx, positionPatch(position, ring, ringEnv.canvas), editingCanvas)}
                    onShape={shape => editRingAt(oIdx, shape === 'arc' ? { shape, letterSpacing: 0 } : { shape }, editingCanvas)}
                    onDelete={() => deleteOverlay(oIdx)}
                    fonts={selectedFonts} fontLanguages={fontLanguages} loadGoogleFont={loadGoogleFont}
                    blackOnly={colourLimit === 1 && !anyColour}
                  />
                );
              }
              if (selectedLayer.type === 'text') {
                const oIdx = selectedLayer.index;
                const overlay = editingCanvas.overlays[oIdx];
                if (!overlay || overlay.type !== 'text') return null;
                const updateOverlay = (patch: Partial<TextOverlay>) => {
                  pushUndo(editingCanvas, true);
                  const newOverlays = editingCanvas.overlays.map((o, i) => i === oIdx ? { ...o, ...patch } : o);
                  debouncedRender({ ...editingCanvas, overlays: newOverlays as Overlay[] });
                };
                const deleteButton = (
                  <button onClick={() => deleteOverlay(oIdx)} title="Delete"
                        className="w-9 h-9 flex items-center justify-center bg-rose-50 text-rose-500 hover:bg-rose-500 hover:text-white rounded-lg transition-all motion-safe:active:scale-90">
                        <Trash2 className="w-4 h-4" />
                      </button>
                );
                const fontField = (
                  <Dropdown
                          labelledBy={`${fieldId}-font`}
                          value={overlayFontFamily(overlay.fontFamily)}
                          onChange={(f) => { loadGoogleFont(f); updateOverlay({ fontFamily: f }); }}
                          options={selectedFonts.map(f => ({ value: f, label: fontOptionLabel(f, fontLanguages), labelStyle: { fontFamily: f } }))}
                          panelClassName="w-full"
                          triggerClassName="w-full h-11 bg-white border border-slate-200 rounded-lg text-[11px] font-medium text-slate-700 px-4 focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none hover:bg-slate-50 transition-all shadow-sm"
                          optionClassName="text-[11px] font-medium"
                        />
                );
                const sizeField = (
                  <div className="flex items-center bg-white border border-slate-200 rounded-lg h-11 px-2 shadow-sm">
                            <HoldButton onStep={() => updateOverlay({ fontSize: Math.max(8, (overlay.fontSize || 24) - 2) })} label="Smaller text"
                              className="p-2 md:p-1.5 text-slate-500 hover:text-indigo-600 transition-colors rounded-lg"><Minus className="w-3.5 h-3.5" /></HoldButton>
                            <DraftNumberInput min={8} max={2000} value={overlay.fontSize || 24} label="Font size"
                              onCommit={fontSize => updateOverlay({ fontSize })}
                              className="flex-1 min-w-0 text-center text-base md:text-[11px] font-mono font-medium text-slate-700 bg-transparent border-none outline-none p-0" />
                            <HoldButton onStep={() => updateOverlay({ fontSize: Math.min(2000, (overlay.fontSize || 24) + 2) })} label="Larger text"
                              className="p-2 md:p-1.5 text-slate-500 hover:text-indigo-600 transition-colors rounded-lg"><Plus className="w-3.5 h-3.5" /></HoldButton>
                          </div>
                );
                // Nothing to choose where only black prints.
                const colourHint = (colourLimit ?? 0) > 1 && (
                  <p className="text-[10px] text-slate-500">Prints in up to {colourLimit} colours. When you save, any extra colour becomes the closest one in your design.</p>
                );
                const oneColourHint = anyColour && (
                  <p className="text-[10px] text-slate-500">One colour prints. When you save, the rest of your design follows the one used most.</p>
                );
                const blackAlready = colourLimit === 1 && !anyColour && (overlay.color || '#000000') === '#000000';
                const colorField = blackAlready ? null : (
                  <div className="bg-white border border-slate-200 rounded-lg h-11 flex items-center justify-center shadow-sm">
                            <ColorPicker value={overlay.color || '#000000'} showHex={false} ariaLabel="Text colour" onChange={color => updateOverlay({ color })} />
                          </div>
                );
                const alignField = (
                  <div role="group" aria-labelledby={`${fieldId}-align`} className="flex items-center bg-slate-50 rounded-lg h-11 p-1 shadow-inner border border-slate-100">
                          {[{ key: 'left' as const, icon: AlignLeft }, { key: 'center' as const, icon: AlignCenter }, { key: 'right' as const, icon: AlignRight }].map(({ key, icon: Icon }) => (
                            <button key={key} onClick={() => updateOverlay({ textAlign: key })}
                              aria-label={`Align ${key}`} aria-pressed={(overlay.textAlign ?? 'center') === key}
                              className={clsx('flex-1 flex items-center justify-center h-full rounded-lg transition-all',
                              (overlay.textAlign ?? 'center') === key 
                                ? 'bg-white text-indigo-600 shadow-sm border border-slate-200' 
                                : 'text-slate-500 hover:text-slate-600')}>
                              <Icon className="w-4 h-4" />
                            </button>
                          ))}
                        </div>
                );
                const contentField = (
                  <>
                    <textarea id={`${fieldId}-content`} value={overlay.text} onChange={e => updateOverlay({ text: e.target.value })}
                          className="w-full h-20 md:h-28 text-base md:text-[12px] font-normal bg-white border border-slate-200 rounded-lg p-3 md:p-4 focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 outline-none transition-all placeholder-slate-500 text-slate-700 resize-none shadow-sm leading-relaxed"
                          placeholder="Type your message…" />
                    <UnprintableTextNote chars={unprintableFor?.(overlay) ?? []} removed={textRemoved} />
                  </>
                );
                const rotateField = (
                  <RotationControl value={overlay.rotation || 0}
                          onChange={v => updateOverlay({ rotation: v })} />
                );
                const centerField = (
                  <CentreButtons onAlign={key => handleOverlayAlign(oIdx, key)} />
                );
                const label = 'text-[11px] font-medium text-slate-500 uppercase';
                // Phone: font and size on one line, alignment and colour under
                // them on the next, so the text box shows without scrolling. The controls
                // say what they are, so their headings are kept for screen
                // readers only.
                if (isPhone) {
                  return (
                    <div className="space-y-2 pt-1">
                      <label id={`${fieldId}-font`} className="sr-only">Font Family</label>
                      <span id={`${fieldId}-align`} className="sr-only">Alignment</span>
                      <label htmlFor={`${fieldId}-content`} className="sr-only">Content</label>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">{fontField}</div>
                        <div className="w-32 shrink-0">{sizeField}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">{alignField}</div>
                        <div className="w-32 shrink-0 flex items-center gap-2">
                          {colorField && <div className="flex-1 min-w-0">{colorField}</div>}
                          {deleteButton}
                        </div>
                      </div>
                      {colourHint}{oneColourHint}
                      {contentField}
                      {rotateField}
                      {centerField}
                    </div>
                  );
                }
                return (
                  <div className="space-y-5">
                    <div className="flex items-center justify-between pb-4 border-b border-slate-100">
                      <div className="flex flex-col">
                        <p className="text-[11px] font-medium text-slate-900 uppercase">Text Styling</p>
                        <span className="text-[10px] text-slate-500 uppercase">Edit content & style</span>
                      </div>
                      {deleteButton}
                    </div>

                    <div className="space-y-4">
                      <div className="space-y-3">
                        <label id={`${fieldId}-font`} className={label}>Font Family</label>
                        {fontField}
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-3">
                          <label className={label}>Size</label>
                          {sizeField}
                        </div>
                        {colorField && <div className="space-y-3">
                          <label className={label}>Color</label>
                          {colorField}
                        </div>}
                      </div>
                      {colourHint}{oneColourHint}

                      <div className="space-y-3">
                        <span id={`${fieldId}-align`} className={`block ${label}`}>Alignment</span>
                        {alignField}
                      </div>

                      <div className="space-y-3">
                        <label htmlFor={`${fieldId}-content`} className={label}>Content</label>
                        {contentField}
                      </div>

                      <div className="pt-4 border-t border-slate-100 space-y-4">
                        {rotateField}

                        <div className="space-y-3">
                          <label className={label}>Center on Canvas</label>
                          {centerField}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }
              return (
                <div className="space-y-2">
                <div className="flex gap-2">
                <button onClick={() => {
                  pushUndo(editingCanvas, true);
                  const newOverlay: Overlay = {
                    type: 'text', id: Date.now(), text: 'New Text',
                    x: 50, y: 50,
                    fontSize: Math.round((layout?.canvas?.height || 1800) * 0.04),
                    color: startColour, fontFamily: selectedFonts[0] || DEFAULT_OVERLAY_FONT,
                    textAlign: 'center', rotation: 0,
                  };
                  const updated = { ...editingCanvas, overlays: [...editingCanvas.overlays, newOverlay] };
                  debouncedRender(updated);
                  setSelectedLayer({ type: 'text', index: updated.overlays.length - 1 });
                }} className="flex-1 min-w-0 h-11 flex items-center justify-center gap-2 bg-indigo-600 text-white rounded-lg text-[11px] font-medium uppercase hover:bg-indigo-700 hover:shadow-lg transition-all motion-safe:active:scale-[0.98]">
                  <Type className="w-4 h-4 shrink-0" /> {curveEnabled && ringEnv ? 'Add text' : 'Add New Text'}
                </button>
                {curveEnabled && ringEnv && (
                  <button type="button" disabled={ringBusy} onClick={() => {
                    // Measured in the print's font, so wait for it first.
                    const family = selectedFonts[0] || DEFAULT_OVERLAY_FONT;
                    void afterRingFont(family, () => addRing(editingCanvas));
                  }} className={clsx('flex-1 min-w-0 h-11 flex items-center justify-center gap-2 bg-indigo-600 text-white rounded-lg text-[11px] font-medium uppercase hover:bg-indigo-700 hover:shadow-lg transition-all motion-safe:active:scale-[0.98]', ringBusy && 'opacity-60')}>
                    <Spline className="w-4 h-4 shrink-0" /> Add curved text
                  </button>
                )}
                </div>
                {ringRefused && <p role="status" className="text-[11px] text-amber-700">{ringRefused}</p>}
                </div>
              );
            })()}

            {/* ── Icon tab ──────────────────────────────────────────────── */}
            {activeAddTab === 'icon' && (() => {
              if (tabForSelection(selectedLayer) === 'icon') {
                const oIdx = selectedLayer.index;
                const imgOverlay = editingCanvas.overlays[oIdx];
                if (!imgOverlay || imgOverlay.type !== 'image') return null;
                const updateImage = (patch: Partial<ImageOverlay>) => {
                  pushUndo(editingCanvas);
                  const newOverlays = editingCanvas.overlays.map((o, i) => i === oIdx ? { ...o, ...patch } : o);
                  debouncedRender({ ...editingCanvas, overlays: newOverlays as Overlay[] });
                };
                return (
                  <div className="space-y-2 md:space-y-5">
                    <div className="flex items-center justify-between gap-2 pb-2 md:pb-4 border-b border-slate-100">
                      <div className="flex items-center gap-4 min-w-0">
                        <div className="w-11 h-11 bg-slate-50 rounded-lg p-2 border border-slate-100 flex items-center justify-center shrink-0 shadow-sm">
                          <img src={imgOverlay.src} alt={imgOverlay.label} className="w-full h-full object-contain" />
                        </div>
                        <div className="flex flex-col min-w-0">
                          <p className="text-[11px] font-medium text-slate-900 uppercase truncate">{imgOverlay.label}</p>
                          <span className="text-[10px] text-slate-500 uppercase">Icon Overlay</span>
                        </div>
                      </div>
                      {isPhone && (
                        <button type="button" onClick={showIconSearch}
                          className={PHONE_ADD_BUTTON}>
                          <Plus className="w-3.5 h-3.5" /> Add icon
                        </button>
                      )}
                      <button onClick={() => deleteOverlay(oIdx)} title="Delete"
                        className="w-9 h-9 flex items-center justify-center bg-rose-50 text-rose-500 hover:bg-rose-500 hover:text-white rounded-lg transition-all motion-safe:active:scale-90">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {!(colourLimit && imgOverlay.opacity === 1) && <OpacityControl value={imgOverlay.opacity} tone="emerald" onChange={opacity => updateImage({ opacity })} />}

                    <div className="flex items-center justify-between gap-3 pt-2 md:block md:space-y-3 md:pt-5 border-t border-slate-100">
                      <label className="text-[11px] font-medium text-slate-500 uppercase">Position</label>
                      <AlignmentToolbar
                        onHAlign={key => handleOverlayAlign(oIdx, key)}
                        onVAlign={key => handleOverlayAlign(oIdx, key)}
                        suffix={imgOverlay.label === ARTWORK_LABEL && layout ? (
                          // A template's full-sheet artwork belongs over what the
                          // side prints; one click puts it back there after a nudge.
                          <button
                            type="button"
                            onClick={() => {
                              const fit = artworkOverlayFor(layout, imgOverlay.src);
                              updateImage({ x: fit.x, y: fit.y, width: fit.width, height: fit.height, rotation: 0 });
                            }}
                            title="Cover what this side prints again: the print areas plus bleed, or the whole canvas"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-[10px] font-bold uppercase tracking-tight text-slate-600 hover:text-indigo-600 hover:bg-white transition-all"
                          >
                            Fit print area
                          </button>
                        ) : undefined}
                      />
                    </div>

                    <div className="space-y-1 pt-1 md:space-y-5 md:pt-5 border-t border-slate-100">
                      <RotationControl value={imgOverlay.rotation || 0}
                        onChange={v => updateImage({ rotation: v })} />
                      <ScaleControl width={imgOverlay.width} height={imgOverlay.height}
                        onScale={(w, h) => updateImage({ width: w, height: h })} />
                    </div>
                    <div ref={iconBrowserRef} className="pt-3 md:pt-5 border-t border-slate-100">{addIconBlock}</div>
                  </div>
                );
              }
              return addIconBlock;
            })()}

            {/* ── Uploads tab: it only adds. An added image's own settings are on the Image
                tab above (the same place a photo in a print area is controlled). ───── */}
            {activeAddTab === 'image' && addPhotoBlock}

          </div>
        </div>
        )}

        {isPhone && phoneView === 'layers' && layersPanel}
      </div>
      </div>

      {/* ── Layers Panel ────────────────────────────────────────────────── */}
      {!isPhone && (
      <div className="mt-auto px-5 py-1.5 border-t border-amber-300 bg-amber-100/95 backdrop-blur-md">
        {layersPanel}
      </div>
      )}
      {convertingCover}

      {/* ── Save Button ─────────────────────────────────────────────────── */}
      {!isPhone && (
      <div className="px-4 py-3 bg-white border-t border-slate-100">
        <button onClick={handleSaveChanges} disabled={mainPhoto?.busy}
          className="disabled:opacity-50 w-full h-12 bg-gradient-to-r from-indigo-600 to-violet-600 text-white rounded-lg font-medium uppercase text-[11px] hover:shadow-lg hover:shadow-indigo-100 motion-safe:active:scale-[0.98] transition-all flex items-center justify-center gap-2 group">
          <CheckCircle2 className="w-4 h-4 transition-transform motion-safe:group-hover:scale-110" />
          Save Changes
        </button>
      </div>
      )}
    </div>
  );
}
