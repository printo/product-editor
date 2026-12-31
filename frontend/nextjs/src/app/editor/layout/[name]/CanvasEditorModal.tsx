'use client';

import { sideCount } from '@/lib/calendar-covers';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { X, Minus, Undo2, Redo2, Plus, ChevronRight, CheckCircle2 } from 'lucide-react';
import { clsx } from 'clsx';
// FabricImage is used only inside an async callback — imported lazily at call-site below
import type { CanvasItem, FitMode, FrameState, Overlay, SurfaceState } from './types';
import { renderCanvas as renderCanvasCore, calculateSmartCropOffsets } from './fabric-renderer';
import { getImageMetadata } from '@/lib/image-utils';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useIsPhone } from '@/lib/use-is-phone';
import { type LayerSelection } from './LayersPanel';
// Type-only import: erased at compile time, zero bundle impact
import type { FabricEditorHandle } from './FabricEditor';
import { CanvasEditorSidebar } from './CanvasEditorSidebar';
import { ToastStack } from '@/components/ui/Toast';
import { collidingPairs } from '@/lib/arc-text-fit';
import { ringFootprint } from '@/lib/arc-text-edit';
import { ringEditEnv } from '@/lib/arc-text-env';
import { curveAvailable, type CurvedTextMode } from '@/lib/curved-text';
import { GroupRefusedToast, TextRemovedToast, UploadWarningToast } from './EditorNotices';
import {
  groupAlignShift, groupAlignments, groupIndices, placesOf, shiftOverlays, type GroupBox, type GroupRefusal, type OverlayId,
} from './group-selection';
import { alignOverlay, isLostLocalImage, type OverlayAlignment } from './editor-utils';
import { markEditedTemplateOverlays } from './layout-template';
import { sideFilesFor } from './side-cards';
import { UnsavedSideDialog } from './dialogs/UnsavedSideDialog';
import type { ServerHeicConverter } from '@/lib/heic-convert';
import { wrapGuidesPx } from '@/lib/print-sheet';

// Dynamically import FabricEditor so that Fabric.js (~2 MB) is excluded from
// the initial bundle and only downloaded when the editor modal opens.
const FabricEditor = dynamic(
  () => import('./FabricEditor').then(m => ({ default: m.FabricEditor })),
  { ssr: false, loading: () => null },
);

// ─── Props ───────────────────────────────────────────────────────────────────

export const RINGS_COLLIDE_TEXT = 'Two curved texts run into each other. Shorten a line, make it smaller, or move it round the ring.';

export interface CanvasEditorModalProps {
  activeCanvasIdx: number;
  editingCanvas: CanvasItem;
  canvases: CanvasItem[];
  surfaceStates?: SurfaceState[];
  activeSurfaceKey?: string;
  layout: any;
  globalFitMode: FitMode;
  selectedFonts: string[];
  fontLanguages?: Record<string, string[]>;

  apiBase: string;
  getAuthHeaders: () => Record<string, string>;

  setEditingCanvas: React.Dispatch<React.SetStateAction<CanvasItem | null>>;
  setCanvases: React.Dispatch<React.SetStateAction<CanvasItem[]>>;
  setFiles: React.Dispatch<React.SetStateAction<File[]>>;
  setError: (msg: string | null) => void;
  onClose: () => void;
  /** Given where the browser's Back closes this editor (lib/use-back-closes.ts),
   *  never in the embed: answers whether it closed, or stayed to ask about
   *  unsaved changes. Also lets a sideways trackpad swipe reach the browser. */
  backRef?: { current: (() => boolean) | null };
  onOpenCanvas: (idx: number, surfaceKey?: string) => void;

  // Bound image helpers from parent (using parent's caches)
  getFileUrl: (file: File) => string;
  loadGoogleFont: (name: string) => void;
  skipNextGenerateRef: React.MutableRefObject<boolean>;
  /** Expands any PDFs in a picked file list into customer-chosen page
   *  images, showing a picker modal when needed — see use-pdf-page-import.
   *  Passed down from page.tsx so there's one picker queue per editor
   *  session, not a separate one per sidebar instance. */
  expandPdfPages: (files: File[], opts: { maxSelectable: number | null }) => Promise<File[]>;
  /** Forwarded to the sidebar's image-overlay picker — see heic-convert.ts. */
  serverHeicConvert?: ServerHeicConverter;
  /** Forwarded to the sidebar's text box — see useUnprintableText.ts. */
  unprintableFor?: (overlay: Overlay) => string[];
  /** How many times unsupported characters have been taken out of a text
   *  box so far (useUnprintableText.ts); a rise while this editor is open
   *  shows the explanation. */
  textRemovals?: number;
  /** The backend's `CURVED_TEXT` setting (lib/curved-text.ts); off when absent, which is what the Templates page leaves it as: a template cannot hold a ring. */
  curvedTextMode?: CurvedTextMode;
  /** A warning that does not block the save (two curved texts run into each other); shown by the page, since this editor closes. */
  onWarn?: (message: string) => void;
  /** Turns and crops a photo for a print area of this side (the page's
   *  buildFrame). Given on a product that takes one design: its main photo is
   *  then added, replaced and removed here, and the page's photo list follows. */
  placeMainPhoto?: (file: File, frameIdx: number, fitMode: FitMode) => Promise<FrameState>;
}

// ─── Items selected together ─────────────────────────────────────────────────

type GroupState = { ids: OverlayId[]; box: GroupBox | null };
const NO_GROUP: GroupState = { ids: [], box: null };
const sameBox = (a: GroupBox | null, b: GroupBox | null): boolean =>
  a === b || (!!a && !!b && (['left', 'top', 'width', 'height'] as const).every(k => Math.abs(a[k] - b[k]) < 0.01));

// ─── Component ───────────────────────────────────────────────────────────────

export function CanvasEditorModal({
  activeCanvasIdx, editingCanvas, canvases, surfaceStates, activeSurfaceKey, layout, selectedFonts, fontLanguages,
  setEditingCanvas, setCanvases, setFiles, onClose, backRef, onOpenCanvas, placeMainPhoto,
  getFileUrl, loadGoogleFont, expandPdfPages, serverHeicConvert, unprintableFor, textRemovals = 0, curvedTextMode, onWarn,
  apiBase, getAuthHeaders,
}: CanvasEditorModalProps) {
  // Keyboard focus moves into the editor when it opens, stays in it, and
  // returns to the card that opened it. The editor itself takes focus, not
  // its first button: that is the close button, and Space (held to pan) or
  // Enter would close the editor. Escape stays the editor's own (Fabric uses
  // it while editing text), so onClose is null.
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalA11y(dialogRef, null, true, dialogRef);
  const isPhone = useIsPhone();

  // ── Local state (editor-only) ──────────────────────────────────────────────
  const [viewZoom, setViewZoom] = useState(1.0); // 1.0 = fit to viewport
  // Open on an added image that couldn't be recovered, so its Re-upload / Delete
  // is the first thing shown: it never draws on the canvas, so it can't be clicked.
  const [selectedLayer, setSelectedLayer] = useState<LayerSelection>(() => {
    const lostIdx = editingCanvas.overlays.findIndex(isLostLocalImage);
    return lostIdx >= 0 ? { type: 'image', index: lostIdx } : { type: 'frame', index: 0 };
  });
  // Items selected together on the canvas (Shift + click, Shift + drag a
  // box; group-selection.ts) and the box round them. Held by id, so a reorder
  // or a delete in Layers cannot leave it naming another item. While there is
  // such a group nothing single is selected: selectedLayer is the page.
  const [group, setGroup] = useState<GroupState>(NO_GROUP);
  const groupIdxs = groupIndices(editingCanvas.overlays, group.ids);
  if (group.ids.length > 0 && groupIdxs.length < 2) setGroup(NO_GROUP);
  const [uploadWarning, setUploadWarning] = useState<string | null>(null);
  const [groupRefused, setGroupRefused] = useState<{ what: Exclude<GroupRefusal, 'other'> | null; count: number }>({ what: null, count: 0 });
  // The count when this editor opened: anything above it was removed here.
  const [removalsAtOpen] = useState(textRemovals);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  // The side or design asked for (or closing, 'close') while this one has unsaved changes.
  const [leavingFor, setLeavingFor] = useState<{ idx: number; key?: string } | 'close' | null>(null);
  // One file picker for the main photo: the prompt on the canvas and the sidebar's buttons open it.
  const mainPhotoInputRef = useRef<HTMLInputElement>(null);
  // A vector design has no main photo: its prompt adds an ordinary image.
  const addImageInputRef = useRef<HTMLInputElement>(null);
  const vectorPrompt = Boolean(layout?.singleDesign && layout?.vectorOutput);
  const mainPhotoSlotRef = useRef(0);
  // A picked photo being converted and turned is not on the design yet: Save waits for it, and leaving loses it.
  const [mainPhotoBusy, setMainPhotoBusy] = useState(false);
  const pickMainPhoto = (frameIdx: number) => {
    mainPhotoSlotRef.current = frameIdx;
    mainPhotoInputRef.current?.click();
  };

  // Refs
  // An undo or redo entry is the design and nothing else. The canvas is never
  // put back from a picture of itself: FabricEditor draws whatever design it
  // is given, and objects reloaded from a Fabric snapshot come back without
  // the editor's own marks, so nothing could find or save them afterwards.
  const undoStack = useRef<CanvasItem[]>([]);
  const redoStack = useRef<CanvasItem[]>([]);
  const lastPushTime = useRef(0);
  const renderTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const renderGenRef = useRef(0);
  const fabricEditorRef = useRef<FabricEditorHandle>(null);
  // The design as last handed to the editor. Undo and Redo read it rather
  // than this render's editingCanvas, because finishing a text box (below)
  // changes the design in the same tick.
  const latestCanvasRef = useRef(editingCanvas);
  useEffect(() => { latestCanvasRef.current = editingCanvas; });

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (renderTimeoutRef.current) clearTimeout(renderTimeoutRef.current);
    };
  }, []);

  // ── Canvas render wrapper ─────────────────────────────────────────────────
  const renderCanvas = useCallback(async (
    canvasItem: CanvasItem,
    excludeFrameIdx: number | null = null,
    isExport = false,
    includeMask = true,
    layoutOverride?: any,
  ) => {
    return renderCanvasCore(canvasItem, layout, getFileUrl, {
      excludeFrameIdx, isExport, includeMask, layoutOverride,
    });
  }, [layout, getFileUrl]);

  // ── Clone helper ──────────────────────────────────────────────────────────
  const cloneCanvas = useCallback((c: CanvasItem): CanvasItem => ({
    ...c,
    frames: c.frames.map(f => ({ ...f, offset: { ...f.offset }, originalFile: f.originalFile })),
    overlays: c.overlays.map(o => ({ ...o })),
  }), []);

  // ── Undo / Redo ───────────────────────────────────────────────────────────
  const pushUndo = useCallback((snapshot: CanvasItem, force = false) => {
    const now = Date.now();
    if (!force && now - lastPushTime.current < 300 && undoStack.current.length > 0) return;
    lastPushTime.current = now;
    undoStack.current.push(cloneCanvas(snapshot));
    if (undoStack.current.length > 50) undoStack.current.shift();
    redoStack.current = [];
    setUndoCount(undoStack.current.length);
    setRedoCount(0);
  }, [cloneCanvas]);

  // ── Debounced render helper ───────────────────────────────────────────────
  const debouncedRender = useCallback((updated: CanvasItem) => {
    latestCanvasRef.current = updated;
    setEditingCanvas(updated);
    if (renderTimeoutRef.current) clearTimeout(renderTimeoutRef.current);
    const gen = ++renderGenRef.current;
    renderTimeoutRef.current = setTimeout(async () => {
      const fabricDataUrl = fabricEditorRef.current?.toDataURL();
      if (fabricDataUrl && renderGenRef.current === gen) {
        setEditingCanvas(p => p ? { ...p, dataUrl: fabricDataUrl } : p);
      } else {
        const dataUrl = await renderCanvas(updated);
        if (renderGenRef.current === gen) setEditingCanvas(p => p ? { ...p, dataUrl } : p);
      }
    }, 80);
  }, [renderCanvas, setEditingCanvas]);

  // Undo and redo hand the earlier (or later) design to the editor exactly as
  // a sidebar control hands it a changed one. See the note on undoStack.
  //
  // A text box still being typed in on the canvas is finished first, as a
  // click elsewhere would finish it: the typing becomes the newest step, so
  // it is the step Undo takes back (and, being a new change, it empties Redo).
  const handleUndo = useCallback(() => {
    fabricEditorRef.current?.finishTextEditing();
    const current = latestCanvasRef.current;
    if (undoStack.current.length === 0 || !current) return;
    redoStack.current.push(cloneCanvas(current));
    const entry = undoStack.current.pop()!;
    setUndoCount(undoStack.current.length);
    setRedoCount(redoStack.current.length);
    debouncedRender(entry);
  }, [cloneCanvas, debouncedRender]);

  const handleRedo = useCallback(() => {
    fabricEditorRef.current?.finishTextEditing();
    const current = latestCanvasRef.current;
    if (redoStack.current.length === 0 || !current) return;
    undoStack.current.push(cloneCanvas(current));
    const entry = redoStack.current.pop()!;
    setUndoCount(undoStack.current.length);
    setRedoCount(redoStack.current.length);
    debouncedRender(entry);
  }, [cloneCanvas, debouncedRender]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // A text box being typed into on the canvas (Fabric's own hidden
      // textarea) keeps these keys: there the browser undoes the typing
      // itself and the text box stays open.
      if (e.target instanceof HTMLElement && e.target.dataset.fabric === 'textarea') return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === 'z' && !e.shiftKey) { e.preventDefault(); handleUndo(); }
      if (mod && e.key === 'z' && e.shiftKey) { e.preventDefault(); handleRedo(); }
      if (mod && e.key === 'y') { e.preventDefault(); handleRedo(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [handleUndo, handleRedo]);

  // ── Curved text ───────────────────────────────────────────────────────────
  const curveEnabled = curveAvailable({
    mode: curvedTextMode ?? 'off', vectorLayout: layout?.vectorOutput === true,
    productType: layout?.productType, surfaceKey: activeSurfaceKey,
  });
  /** Two rings whose letters run into each other: say so and save anyway (D13, R22). */
  const warnIfRingsCollide = () => {
    const env = ringEditEnv(layout?.canvas);
    if (!env || !editingCanvas || !onWarn) return;
    const rings = editingCanvas.overlays.flatMap(o => (o.type === 'arcText' ? [o] : []));
    if (rings.length < 2) return;
    const colliding = collidingPairs(rings.map(r => ringFootprint(r, env)), Math.min(env.canvas.width, env.canvas.height));
    if (colliding.length) onWarn(RINGS_COLLIDE_TEXT);
  };

  // ── Editor save ───────────────────────────────────────────────────────────
  const handleSaveChanges = async () => {
    if (!editingCanvas) return;
    if (renderTimeoutRef.current) { clearTimeout(renderTimeoutRef.current); renderTimeoutRef.current = null; }
    // An empty side that was only looked at stays empty.
    if (!canvases[activeCanvasIdx] && undoStack.current.length === 0) { onClose(); return; }
    // Always render off-screen via fabric-renderer.ts rather than snapshotting
    // the live Fabric canvas with toFullResDataURL(). That canvas's backing
    // buffer tracks the modal's responsive viewport container (see the
    // ResizeObserver in FabricEditor.tsx), not the fixed print canvas size, so
    // a raw snapshot comes out letterboxed with transparent padding — the
    // print content shrunk and centered inside an oddly-proportioned buffer.
    // The off-screen render always produces a clean, exactly-sized thumbnail.
    // Drawn as every other card is (a thumbnail, with the frame picture): an
    // export-style render left the mug or frame off the card until a refresh.
    warnIfRingsCollide();
    const freshDataUrl = await renderCanvasCore(editingCanvas, layout, getFileUrl, { thumbnail: true });
    const updated = [...canvases];
    const overlays = markEditedTemplateOverlays(canvases[activeCanvasIdx]?.overlays ?? [], editingCanvas.overlays);
    updated[activeCanvasIdx] = { ...editingCanvas, overlays, dataUrl: freshDataUrl };
    setCanvases(updated);
    // The page counts photos, and allows the submit, by its own list.
    const before = canvases[activeCanvasIdx]?.frames ?? [];
    if (placeMainPhoto && editingCanvas.frames.some((f, i) => f.originalFile !== (before[i]?.originalFile ?? null))) {
      setFiles(sideFilesFor(updated));
    }
    onClose();
  };

  // ── Transform update ──────────────────────────────────────────────────────
  const handleUpdateTransform = useCallback((
    frameIdx: number,
    updates: Partial<{ scale: number; x: number; y: number; rotation: number }>,
  ) => {
    if (!editingCanvas) return;
    pushUndo(editingCanvas);
    const newFrames = editingCanvas.frames.map((f, i) => {
      if (i !== frameIdx) return f;
      const u = { ...f, offset: { ...f.offset } };
      if ('scale' in updates) u.scale = updates.scale!;
      if ('x' in updates) u.offset.x = updates.x!;
      if ('y' in updates) u.offset.y = updates.y!;
      if ('rotation' in updates) u.rotation = updates.rotation!;
      return u;
    });
    const finalized = { ...editingCanvas, frames: newFrames };
    debouncedRender(finalized);
  }, [editingCanvas, pushUndo, debouncedRender]);

  // ── Frame Alignment ────────────────────────────────────────────────────────
  const handleAlign = async (
    frameIdx: number,
    alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom',
  ) => {
    if (!editingCanvas || !layout) return;
    const frameState = editingCanvas.frames[frameIdx];
    if (!frameState) return;

    const canvasW = layout.canvas?.width || 1200;
    const canvasH = layout.canvas?.height || 1800;
    const frameSpec = layout.frames?.[frameIdx] || { x: 0, y: 0, width: canvasW, height: canvasH };
    const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
    // On a print that wraps the photo is aligned within the print area inside the saved frame.
    const wrapBox = wrapGuidesPx(layout.printSheet, layout.canvas, frameSpec, canvasW, canvasH)?.visible;
    const fw = wrapBox?.width ?? (isPercent ? frameSpec.width * canvasW : frameSpec.width);
    const fh = wrapBox?.height ?? (isPercent ? frameSpec.height * canvasH : frameSpec.height);

    const file = frameState.originalFile;
    if (!file) return;
    const imgSource = getFileUrl(file);
    const { FabricImage } = await import('fabric');
    const fabricImg = await FabricImage.fromURL(imgSource, { crossOrigin: 'anonymous' });
    const imgW = fabricImg.width!;
    const imgH = fabricImg.height!;
    const rot = frameState.rotation || 0;
    const rad = (rot * Math.PI) / 180;
    const sinA = Math.abs(Math.sin(rad));
    const cosA = Math.abs(Math.cos(rad));
    const effW = imgW * cosA + imgH * sinA;
    const effH = imgW * sinA + imgH * cosA;
    const baseScale = frameState.fitMode === 'cover'
      ? Math.max(fw / effW, fh / effH)
      : Math.min(fw / effW, fh / effH);
    const finalScale = baseScale * frameState.scale;
    const w = effW * finalScale;
    const h = effH * finalScale;

    switch (alignment) {
      case 'left':   handleUpdateTransform(frameIdx, { x: -(fw - w) / 2 }); break;
      case 'center': handleUpdateTransform(frameIdx, { x: 0 }); break;
      case 'right':  handleUpdateTransform(frameIdx, { x: (fw - w) / 2 }); break;
      case 'top':    handleUpdateTransform(frameIdx, { y: -(fh - h) / 2 }); break;
      case 'middle': handleUpdateTransform(frameIdx, { y: 0 }); break;
      case 'bottom': handleUpdateTransform(frameIdx, { y: (fh - h) / 2 }); break;
    }
  };

  const handleOverlayAlign = (overlayIdx: number, alignment: OverlayAlignment) => {
    if (!editingCanvas) return;
    pushUndo(editingCanvas);
    const newOverlays = editingCanvas.overlays.map((o, i) => (i !== overlayIdx ? o : alignOverlay(o, alignment)));
    debouncedRender({ ...editingCanvas, overlays: newOverlays });
  };

  // ── Items selected together ───────────────────────────────────────────────
  const handleGroupSelect = useCallback((ids: OverlayId[], box: GroupBox | null) => {
    setGroup(prev => (
      prev.ids.length === ids.length && prev.ids.every((id, i) => id === ids[i]) && sameBox(prev.box, box)
        ? prev
        : (ids.length >= 2 ? { ids, box } : NO_GROUP)
    ));
    if (ids.length >= 2) setSelectedLayer(prev => (prev.type === 'canvas' ? prev : { type: 'canvas', index: -1 }));
  }, []);

  const handleGroupRefused = useCallback((what: Exclude<GroupRefusal, 'other'>) => {
    setGroupRefused(prev => ({ what, count: prev.count + 1 }));
  }, []);

  // Whatever the sidebar selects is one thing, so it lets go of a group.
  const selectFromSidebar: React.Dispatch<React.SetStateAction<LayerSelection>> = useCallback(next => {
    setGroup(NO_GROUP);
    setSelectedLayer(next);
  }, []);

  // A Position button moves the group as one block: its box to that edge of
  // the page (or the middle), every item by the same distance.
  const handleGroupAlign = (alignment: OverlayAlignment) => {
    if (!editingCanvas || groupIdxs.length < 2 || !group.box) return;
    if (!groupAlignments(editingCanvas.overlays, groupIdxs).includes(alignment)) return;
    const { dx, dy } = groupAlignShift(group.box, alignment);
    pushUndo(editingCanvas);
    debouncedRender({
      ...editingCanvas,
      overlays: shiftOverlays(editingCanvas.overlays, placesOf(editingCanvas.overlays, groupIdxs), dx, dy),
    });
  };

  const handleGroupDelete = () => {
    if (!editingCanvas || groupIdxs.length < 2) return;
    const gone = new Set(groupIdxs);
    pushUndo(editingCanvas, true);
    debouncedRender({ ...editingCanvas, overlays: editingCanvas.overlays.filter((_, i) => !gone.has(i)) });
    setGroup(NO_GROUP);
    // Nothing selected: holds on a layout with no print area too.
    setSelectedLayer({ type: 'canvas', index: -1 });
  };

  // ── Fabric canvas change handler ──────────────────────────────────────────
  const handleFabricChange = useCallback((updated: CanvasItem) => {
    pushUndo(editingCanvas, true);
    debouncedRender(updated);
  }, [editingCanvas, pushUndo, debouncedRender]);

  // ── Render ────────────────────────────────────────────────────────────────

  const isMultiSurface = surfaceStates && sideCount(surfaceStates) > 1;
  const currentIdx = isMultiSurface 
    ? surfaceStates.findIndex(s => s.key === activeSurfaceKey)
    : activeCanvasIdx;
  const totalCount = isMultiSurface ? surfaceStates.length : canvases.length;

  // Moving to another side or design starts from what is saved, so changes
  // made here would be gone: ask first.
  const goTo = (idx: number, key?: string) => {
    if (isMultiSurface ? key === activeSurfaceKey : idx === activeCanvasIdx) return;
    fabricEditorRef.current?.finishTextEditing();
    if (undoStack.current.length > 0 || mainPhotoBusy) setLeavingFor({ idx, key });
    else onOpenCanvas(idx, key);
  };

  // Closing without saving, by the close button or Back. False: it stayed open to ask.
  const requestClose = () => {
    fabricEditorRef.current?.finishTextEditing();
    if (undoStack.current.length > 0 || mainPhotoBusy) {
      setLeavingFor('close');
      return false;
    }
    onClose();
    return true;
  };

  useEffect(() => {
    if (!backRef) return;
    backRef.current = requestClose;
    return () => { backRef.current = null; };
  });

  const closeButton = (
    <button onClick={requestClose} aria-label="Close editor"
      className={clsx('p-2.5 bg-white/90 backdrop-blur-md border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-white rounded-full transition-all',
        isPhone ? 'shrink-0' : 'absolute top-4 right-4 z-30 shadow-lg')}>
      <X className="w-5 h-5" />
    </button>
  );

  // Navigation Hub (Simple Arrows + Numeric Counter)
  const navHub = (
    <div className={clsx('flex items-center gap-1 bg-white/80 backdrop-blur-xl border border-slate-200/50 p-1 rounded-xl justify-between',
      isPhone ? 'shrink-0' : 'shadow-lg w-[140px]')}>
      <button
        disabled={currentIdx === 0}
        onClick={() => {
          if (isMultiSurface) goTo(0, surfaceStates[currentIdx - 1].key);
          else goTo(currentIdx - 1);
        }}
        aria-label={isMultiSurface ? 'Previous side' : 'Previous design'}
        className="p-2 text-slate-500 hover:text-indigo-600 disabled:opacity-20 transition-all rounded-lg hover:bg-slate-50 motion-safe:active:scale-90"
      >
        <ChevronRight className="w-4 h-4 rotate-180" aria-hidden />
      </button>

      <span className={clsx('text-[10px] font-black text-slate-700 tabular-nums px-1 text-center uppercase tracking-tighter', isPhone ? 'min-w-[36px]' : 'min-w-[48px]')}>
        {currentIdx + 1}
        <span className="mx-1 text-slate-500">/</span>
        {totalCount}
      </span>

      <button
        disabled={currentIdx === totalCount - 1}
        onClick={() => {
          if (isMultiSurface) goTo(0, surfaceStates[currentIdx + 1].key);
          else goTo(currentIdx + 1);
        }}
        aria-label={isMultiSurface ? 'Next side' : 'Next design'}
        className="p-2 text-slate-500 hover:text-indigo-600 disabled:opacity-20 transition-all rounded-lg hover:bg-slate-50 motion-safe:active:scale-90"
      >
        <ChevronRight className="w-4 h-4" aria-hidden />
      </button>
    </div>
  );

  const undoRedo = (
    <div className={clsx('flex items-center gap-1 bg-white/80 backdrop-blur-xl border border-violet-200/50 p-1 rounded-xl', isPhone ? 'shrink-0' : 'shadow-lg')}>
      <button onClick={handleUndo} disabled={undoCount === 0}
        className="p-2 text-violet-600 hover:text-violet-600 hover:bg-violet-50 rounded-lg transition-all disabled:opacity-20" title="Undo (Ctrl+Z)" aria-label="Undo">
        <Undo2 className="w-4 h-4" />
      </button>
      <button onClick={handleRedo} disabled={redoCount === 0}
        className="p-2 text-violet-600 hover:text-violet-600 hover:bg-violet-50 rounded-lg transition-all disabled:opacity-20" title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
        <Redo2 className="w-4 h-4" />
      </button>
    </div>
  );

  const zoomPill = (
    <div className="flex items-center gap-1 bg-white/80 backdrop-blur-xl border border-cyan-200/50 p-1 rounded-xl shadow-lg w-[140px] justify-between">
      <button onClick={() => setViewZoom(p => Math.max(0.3, p - 0.15))} aria-label="Zoom out" className="p-1.5 text-cyan-600 hover:text-cyan-600 hover:bg-cyan-50 rounded-lg transition-all"><Minus className="w-4 h-4" /></button>
      <button onClick={() => setViewZoom(1.0)} aria-label={`${(viewZoom * 100).toFixed(0)}%, reset zoom`} className="min-w-[48px] text-[10px] font-black text-cyan-700 uppercase tracking-tighter hover:text-cyan-700 transition-colors">
        {(viewZoom * 100).toFixed(0)}%
      </button>
      <button onClick={() => setViewZoom(p => Math.min(3, p + 0.15))} aria-label="Zoom in" className="p-1.5 text-cyan-600 hover:text-cyan-600 hover:bg-cyan-50 rounded-lg transition-all"><Plus className="w-4 h-4" /></button>
    </div>
  );

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className={clsx('fixed inset-0 z-[100000] bg-white flex flex-col md:flex-row overflow-hidden outline-none', backRef ? 'overscroll-y-contain' : 'overscroll-contain')}
      role="dialog"
      aria-modal="true"
      aria-label="Canvas editor"
    >
      {/* One stack, so two notices at once sit one above the other. */}
      <ToastStack placement="center">
        <TextRemovedToast removals={textRemovals} />
        <UploadWarningToast message={uploadWarning} onDismiss={() => setUploadWarning(null)} />
        <GroupRefusedToast what={groupRefused.what} count={groupRefused.count}
          onDismiss={() => setGroupRefused(prev => ({ ...prev, what: null }))} />
      </ToastStack>
      {/* Workspace — Fabric.js editor */}
      <div className="flex-1 bg-slate-100 flex flex-col overflow-hidden relative">

        {/* Phone: one row above the canvas holds what used to float over the
            photo, plus Save, which the bottom sheet no longer carries. */}
        {isPhone && (
          <div className="relative z-20 flex items-center gap-1.5 px-2 py-2 bg-white/80 border-b border-slate-200/60 touch-none">
            {isMultiSurface ? (
              <div className="flex-1 min-w-0 flex gap-1.5 overflow-x-auto">
                {surfaceStates.map((s) => (
                  <button
                    key={s.key}
                    onClick={() => goTo(0, s.key)}
                    aria-pressed={s.key === activeSurfaceKey}
                    className={clsx(
                      "px-3 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest whitespace-nowrap transition-all",
                      s.key === activeSurfaceKey ? "bg-indigo-600 text-white" : "text-slate-500 bg-slate-50"
                    )}
                  >
                    {s.label || s.key}
                  </button>
                ))}
              </div>
            ) : (
              <>
                {navHub}
                <div className="flex-1" />
              </>
            )}
            {undoRedo}
            <button onClick={handleSaveChanges} disabled={mainPhotoBusy} aria-label="Save changes"
              className="disabled:opacity-50 h-10 px-3 shrink-0 flex items-center gap-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 text-white rounded-lg font-medium uppercase text-[11px] motion-safe:active:scale-[0.98] transition-all">
              <CheckCircle2 className="w-4 h-4 hidden min-[380px]:block" aria-hidden />
              Save
            </button>
            {closeButton}
          </div>
        )}

        {/* Left Surface Rail — Vertical floating list for Multi-surface layouts */}
        {isMultiSurface && (
          <div className={clsx('hidden md:flex absolute left-12 top-1/2 -translate-y-1/2 z-20 flex-col gap-2 p-1.5 bg-white/80 backdrop-blur-xl border border-indigo-100/50 rounded-xl shadow-xl max-h-[70vh] overflow-y-auto custom-scrollbar', backRef ? 'overscroll-y-contain' : 'overscroll-contain')}>
            {surfaceStates.map((s, idx) => {
              const isActive = s.key === activeSurfaceKey;
              return (
                <button
                  key={s.key}
                  onClick={() => goTo(0, s.key)}
                  className={clsx(
                    "px-4 py-3 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all duration-500 whitespace-nowrap text-left flex items-center gap-3 group",
                    isActive 
                      ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 translate-x-1" 
                      : "text-slate-500 hover:text-indigo-600 hover:bg-indigo-50/50"
                  )}
                >
                  <span className={clsx("w-5 text-center transition-colors font-black", isActive ? "text-indigo-200" : "text-slate-500 group-hover:text-indigo-300")}>
                    {idx + 1}
                  </span>
                  {s.label}
                </button>
              );
            })}
          </div>
        )}

        {isPhone ? (
          <div className="absolute bottom-3 right-3 z-20">{zoomPill}</div>
        ) : (
          <>
            {closeButton}
            {/* Floating Controls — Gen-Z pill style */}
            <div className="absolute bottom-6 right-6 z-20 flex flex-col items-end gap-3">
              {navHub}
              <div className="flex items-center gap-2">
                {undoRedo}
                {zoomPill}
              </div>
            </div>
          </>
        )}

        {/* Fabric.js Canvas Editor — fills workspace */}
        <FabricEditor
          ref={fabricEditorRef}
          editingCanvas={editingCanvas}
          layout={layout}
          viewZoom={viewZoom}
          selectedLayer={selectedLayer}
          onCanvasChange={handleFabricChange}
          onLayerSelect={setSelectedLayer}
          getFileUrl={getFileUrl}
          canvasWidth={layout?.canvas?.width}
          canvasHeight={layout?.canvas?.height}
          onPinchTransform={(fIdx, updates) => handleUpdateTransform(fIdx, updates)}
          selectedGroup={group.ids}
          onGroupSelect={handleGroupSelect}
          onGroupRefused={handleGroupRefused}
          onUploadPrompt={placeMainPhoto ? pickMainPhoto : vectorPrompt ? () => addImageInputRef.current?.click() : undefined}
          allowBackSwipe={backRef !== undefined}
        />
      </div>

      {/* ═══ Right Sidebar — Gen-Z vibrant glassmorphism ═══ */}
      <CanvasEditorSidebar
        key={`sidebar-${surfaceStates && sideCount(surfaceStates) > 1 ? activeSurfaceKey : activeCanvasIdx}`}
        editingCanvas={editingCanvas}
        layout={layout}
        selectedLayer={selectedLayer}
        setSelectedLayer={selectFromSidebar}
        selectedGroupIds={groupIdxs.length >= 2 ? group.ids : undefined}
        groupAlignments={groupIdxs.length >= 2 ? groupAlignments(editingCanvas.overlays, groupIdxs) : undefined}
        onGroupAlign={handleGroupAlign}
        onGroupDelete={handleGroupDelete}
        handleAlign={handleAlign}
        handleOverlayAlign={handleOverlayAlign}
        handleUpdateTransform={handleUpdateTransform}
        handleSaveChanges={handleSaveChanges}
        getFileUrl={getFileUrl}
        debouncedRender={debouncedRender}
        pushUndo={pushUndo}
        loadGoogleFont={loadGoogleFont}
        selectedFonts={selectedFonts}
        fontLanguages={fontLanguages}
        getImageMetadata={getImageMetadata}
        calculateSmartCropOffsets={calculateSmartCropOffsets}
        expandPdfPages={expandPdfPages}
        serverHeicConvert={serverHeicConvert}
        onUploadWarning={setUploadWarning}
        unprintableFor={unprintableFor}
        textRemoved={textRemovals > removalsAtOpen}
        curveEnabled={curveEnabled}
        mainPhoto={placeMainPhoto && { place: placeMainPhoto, pick: pickMainPhoto, busy: mainPhotoBusy, setBusy: setMainPhotoBusy }}
        allowBackSwipe={backRef !== undefined}
        addImageInputRef={vectorPrompt ? addImageInputRef : undefined}
        mainPhotoInputRef={mainPhotoInputRef} mainPhotoSlotRef={mainPhotoSlotRef}
        apiBase={apiBase}
        getAuthHeaders={getAuthHeaders}
      />
      {leavingFor && (
        <UnsavedSideDialog
          onStay={() => setLeavingFor(null)}
          onLeave={() => {
            setLeavingFor(null);
            if (leavingFor === 'close') onClose();
            else onOpenCanvas(leavingFor.idx, leavingFor.key);
          }}
        />
      )}
    </div>
  );
}
