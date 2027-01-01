'use client';

import { isCoverKey, nonCoverSurfaces, sideCount } from '@/lib/calendar-covers';
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type React from 'react';
import { getCanvasSpec, getFrames, type NormalizedLayout } from '@/lib/layout-utils';
import { getImageMetadata } from '@/lib/image-utils';
import { convertAndPartitionFiles, isHeicPhoto } from '@/lib/heic-convert';
import { checkOrderQty } from '@/lib/submit-guards';
import { filesMatchCards, isWaitingFrame, photosOnCards, withCardsSwapped, withoutCards, strayRepeats } from './card-photos';
import { markFilesOnCards } from './files-on-cards';
import { emptyCard, isEmptyFrame } from './blank-design';
import { calculateSmartCropOffsets } from './fabric-renderer';
import { surfaceFrameCount } from './surface-allocation';
import { cardForSide, hasWaitingPhoto, sideFilesFor, sidesShareGeometry } from './side-cards';
import type { LayoutTemplate, SavedTemplate } from './layout-template';
import { usePanGesture } from './usePanGesture';
import type { CanvasItem, FitMode, FrameState, SurfaceState } from './types';
import { printSheetOf, wrapGuidesPx } from '@/lib/print-sheet';
import { useBackCloses } from '@/lib/use-back-closes';

type Setter<T> = Dispatch<SetStateAction<T>>;
type CardTarget = { idx: number; surfaceKey: string | null };

const SWAP_NEEDS_PHOTOS_TEXT = 'These two cards are different sizes. Add the missing photo first, then swap.';
const SWAP_CHANGED_TEXT = 'Your photos changed while swapping. Please try the swap again.';

/** Names the card open in the canvas editor in the address, or none. */
function nameCardInAddress(idx: number | null) {
  const sp = new URLSearchParams(window.location.search);
  if (idx !== null) sp.set('canvas', idx.toString());
  else if (sp.has('canvas')) sp.delete('canvas');
  else return;
  window.history.replaceState({}, '', sp.toString() ? '?' + sp.toString() : window.location.pathname);
}

/** What the grid cards do: open the editor, the quick actions (rotate, fit,
 *  blur, remove), drag-to-pan, tap-to-swap, and drag-and-drop (photos from
 *  the desktop, or one card onto another). The state stays the page's. */
export function useCardActions({
  layout, files, setFiles, canvases, setCanvases, surfaceStates, setSurfaceStates, activeSurfaceKey, setActiveSurfaceKey,
  normalizedLayoutState, activeCanvasIdx, setActiveCanvasIdx, setEditingCanvas, renderCanvas, generateCanvasesForLayout,
  repositionMode, swapSource, setSwapSource, deleteConfirm, setDeleteConfirm, orderQty, setQtyUnder, setNotice,
  dragOverIdx, setDragOverIdx, isProcessing, heicConverting, setHeicConverting, expandPdfPages, serverHeicConvert,
  setUnsupportedWarning, beforeOpenEditor, onEmptySide, onPhotoForCard, onStrayRepeats, surfaceStatesRef, activeSurfaceKeyRef, templateRef, editorBackRef,
}: {
  layout: any;
  files: File[];
  setFiles: Setter<File[]>;
  canvases: CanvasItem[];
  setCanvases: Setter<CanvasItem[]>;
  surfaceStates: SurfaceState[];
  setSurfaceStates: Setter<SurfaceState[]>;
  activeSurfaceKey: string;
  setActiveSurfaceKey: Setter<string>;
  normalizedLayoutState: NormalizedLayout | null;
  activeCanvasIdx: number | null;
  setActiveCanvasIdx: Setter<number | null>;
  setEditingCanvas: Setter<CanvasItem | null>;
  renderCanvas: (canvasItem: CanvasItem, options?: { excludeFrameIdx?: number | null; isExport?: boolean; includeMask?: boolean; layoutOverride?: any; thumbnail?: boolean }) => Promise<string>;
  generateCanvasesForLayout: (layoutDef: any, files: File[], fitMode: FitMode, existingCanvases?: CanvasItem[], reshapedFrom?: any) => Promise<CanvasItem[]>;
  repositionMode: boolean;
  swapSource: CardTarget | null;
  setSwapSource: Setter<CardTarget | null>;
  deleteConfirm: CardTarget | null;
  setDeleteConfirm: Setter<CardTarget | null>;
  orderQty: number | null;
  setQtyUnder: Setter<{ uploaded: number; needed: number } | null>;
  /** Says something to the customer in the page's notice banner. */
  setNotice?: (text: string) => void;
  dragOverIdx: CardTarget | null;
  setDragOverIdx: Setter<CardTarget | null>;
  isProcessing: boolean;
  heicConverting: boolean;
  setHeicConverting: Setter<boolean>;
  expandPdfPages: (files: File[], opts: { maxSelectable: number | null }) => Promise<File[]>;
  serverHeicConvert: Parameters<typeof convertAndPartitionFiles>[1];
  setUnsupportedWarning: Setter<string | null>;
  /** Runs before the canvas editor opens on a card (useParentRestore loads a
   *  restored card's full-size photos); `cardKey` is `<surfaceKey>:<idx>`. */
  beforeOpenEditor?: (card: CanvasItem, cardKey: string) => Promise<void>;
  /** A side of a multi-surface product was chosen that has no photo yet. */
  onEmptySide?: (surfaceKey: string) => void;
  /** Puts one photo into one card (useFileIntake's placePhotoOnCard, which
   *  is made after this hook). */
  onPhotoForCard?: (canvasIdx: number, frameIdx: number, file: File) => Promise<void>;
  /** Cards were removed and some of those left repeat a photo that went with
   *  them (useFileIntake's refillStrayRepeats). */
  onStrayRepeats?: (cards: CanvasItem[]) => Promise<void>;
  /** The sides and the open side as they are NOW, not as of this render: a
   *  swap waits for cards to be drawn, and a photo that arrives meanwhile
   *  (a restore still loading) must not be written over. */
  surfaceStatesRef?: { current: SurfaceState[] };
  activeSurfaceKeyRef?: { current: string };
  /** The template the design is under; its decoration belongs to each SIDE,
   *  so a swap leaves it where it is (side-cards.ts `cardForSide`). */
  templateRef?: { current: SavedTemplate | LayoutTemplate | null };
  /** Dashboard only: the browser's Back closes the canvas editor, asking the
   *  editor first (CanvasEditorModal fills this in). Left out in the embed. */
  editorBackRef?: { current: (() => boolean) | null };
}) {
  const backEntry = useBackCloses(() => {
    if (editorBackRef?.current) return editorBackRef.current();
    setActiveCanvasIdx(null);
    setEditingCanvas(null);
    return true;
  });

  // Keyed by `${surfaceKey ?? ''}:${idx}` — a quick-action toggle (Fit/Cover,
  // Blur, Rotate, BG) commits into `canvases`/`surfaceStates` only after its
  // async re-render finishes inside updateCanvasState. openEditor awaits the
  // matching entry so opening the modal mid-toggle can't seed it with the
  // pre-toggle frame (e.g. Fit Mode showing "Cover" right after the card
  // switched to "Contain").
  const pendingCanvasUpdatesRef = useRef<Map<string, Promise<CanvasItem | undefined>>>(new Map());

  // Only the latest openEditor call may open the editor: an earlier one can
  // still be waiting on a restored card's originals (up to 8 s) and would
  // otherwise land after it, on a side the customer has since left.
  const openRequestRef = useRef(0);
  // It opens by the card's place, so cards that are removed or swapped during
  // that wait cancel it: another card would open, and Save would replace it.
  const cancelPendingOpen = () => { openRequestRef.current++; };

  // `emptySideOpens`: the canvas editor's own side buttons show an empty side
  // with its empty print area; from the page it asks for the photo instead.
  const openEditor = async (idx: number, surfaceKey?: string, emptySideOpens = false) => {
    const request = ++openRequestRef.current;
    const switching = !!surfaceKey && surfaceKey !== activeSurfaceKey;
    const targetCanvases = switching
      ? surfaceStates.find(s => s.key === surfaceKey)?.canvases ?? []
      : canvases;
    const pendingKey = `${surfaceKey ?? ''}:${idx}`;
    const pending = pendingCanvasUpdatesRef.current.get(pendingKey);
    const emptySide = emptySideOpens && layout?.productType !== 'book' && targetCanvases.length === 0
      ? surfaceStates.find(s => s.key === surfaceKey) : undefined;
    const c = (pending ? await pending : undefined) ?? targetCanvases[idx]
      ?? (emptySide && emptyCard(emptySide.def, templateRef?.current ?? null, { fitMode: emptySide.globalFitMode, blur: true }));
    if (request !== openRequestRef.current) return;
    if (!c) {
      // A side with no photo yet has nothing to edit: ask for its photo rather
      // than making that empty side the page's side, which emptied the whole
      // page (every card is drawn from the page's side). An editor open on
      // another side stays open with its unsaved edits; the photo lands on
      // the empty side behind it.
      if (surfaceKey && onEmptySide) onEmptySide(surfaceKey);
      return;
    }
    // A restored card's full-size photos, before the editor shows it.
    if (beforeOpenEditor) await beforeOpenEditor(c, pendingKey);
    if (request !== openRequestRef.current) return;
    // The side, the card and the editor change together, so the editor never
    // shows one side's card on another side's size.
    if (switching) setActiveSurfaceKey(surfaceKey);
    setActiveCanvasIdx(idx);
    if (editorBackRef) backEntry.enter();
    nameCardInAddress(idx);
    setEditingCanvas({
      ...c,
      frames: c.frames.map(f => ({ ...f, offset: { ...f.offset } })),
      overlays: c.overlays.map(o => ({ ...o })),
    });
  };

  const closeEditor = () => {
    setActiveCanvasIdx(null);
    setEditingCanvas(null);
    nameCardInAddress(null);
    backEntry.leave();
  };

  const updateCanvasState = useCallback((idx: number, surfaceKey: string | null, updateFn: (c: CanvasItem) => CanvasItem | Promise<CanvasItem>) => {
    const pendingKey = `${surfaceKey ?? ''}:${idx}`;
    const run = (async (): Promise<CanvasItem | undefined> => {
      if (surfaceKey) {
        const sIdx = surfaceStates.findIndex(s => s.key === surfaceKey);
        if (sIdx === -1) return undefined;
        const targetSurface = surfaceStates[sIdx];
        const targetCanvas = targetSurface.canvases[idx];
        if (!targetCanvas) return undefined;

        const updatedCanvas = await updateFn(targetCanvas);
        // If every frame is missing its original file (restored from saved state,
        // no re-upload yet), skip the re-render to avoid overwriting the stored
        // dataUrl preview with a blank canvas.
        const canRerender = updatedCanvas.frames.some(f => f.originalFile !== null);
        if (canRerender) updatedCanvas.dataUrl = await renderCanvas(updatedCanvas, { thumbnail: true });

        setSurfaceStates(prev => prev.map((s, i) =>
          i === sIdx ? { ...s, canvases: s.canvases.map((c, ci) => ci === idx ? updatedCanvas : c) } : s
        ));
        if (surfaceKey === activeSurfaceKey) {
          setCanvases(prev => prev.map((c, ci) => ci === idx ? updatedCanvas : c));
        }
        return updatedCanvas;
      } else {
        const targetCanvas = canvases[idx];
        if (!targetCanvas) return undefined;

        const updatedCanvas = await updateFn(targetCanvas);
        const canRerender = updatedCanvas.frames.some(f => f.originalFile !== null);
        if (canRerender) updatedCanvas.dataUrl = await renderCanvas(updatedCanvas, { thumbnail: true });

        setCanvases(prev => prev.map((c, ci) => ci === idx ? updatedCanvas : c));
        return updatedCanvas;
      }
    })();

    pendingCanvasUpdatesRef.current.set(pendingKey, run);
    run.finally(() => {
      if (pendingCanvasUpdatesRef.current.get(pendingKey) === run) {
        pendingCanvasUpdatesRef.current.delete(pendingKey);
      }
    });
    return run;
  }, [surfaceStates, canvases, activeSurfaceKey, renderCanvas, setSurfaceStates, setCanvases]);

  const handleQuickRotate = (idx: number, surfaceKey: string | null = null) => {
    updateCanvasState(idx, surfaceKey, async (c) => {
      const updatedFrames: FrameState[] = await Promise.all(c.frames.map(async (f, fIdx) => {
        const newRotation = (f.rotation + 90) % 360;
        let newOffset = { ...f.offset };
        
        // If the user hasn't manually adjusted the image, we can re-calculate smartcrop for the new rotation
        if (f.fitMode === 'cover' && f.offset.x === 0 && f.offset.y === 0 && f.scale === 1 && f.originalFile) {
          const { element: imgEl } = await getImageMetadata(f.originalFile);
          const layoutDef = surfaceKey ? surfaceStates.find(s => s.key === surfaceKey)?.def : layout;
          const canvasSpec = getCanvasSpec(layoutDef) || { width: 1200, height: 1800 };
          const frames = getFrames(layoutDef) || [];
          const frameSpec = frames[fIdx] || { x: 0, y: 0, width: 1, height: 1 };
          const canvasW = canvasSpec.width;
          const canvasH = canvasSpec.height;
          const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
          const wrapBox = wrapGuidesPx(printSheetOf(layoutDef), canvasSpec, frameSpec, canvasW, canvasH)?.visible;
          const frameW = wrapBox?.width ?? (isPercent ? frameSpec.width * canvasW : frameSpec.width);
          const frameH = wrapBox?.height ?? (isPercent ? frameSpec.height * canvasH : frameSpec.height);

          newOffset = await calculateSmartCropOffsets(imgEl, frameW, frameH, newRotation);
        }

        return { ...f, rotation: newRotation, offset: newOffset };
      }));
      return { ...c, frames: updatedFrames };
    });
  };

  const handleQuickToggleFit = (idx: number, surfaceKey: string | null = null) => {
    updateCanvasState(idx, surfaceKey, async (c) => {
      const updatedFrames: FrameState[] = await Promise.all(c.frames.map(async (f, fIdx) => {
        const newFitMode: FitMode = f.fitMode === 'contain' ? 'cover' : 'contain';
        let newOffset = { ...f.offset };

        if (newFitMode === 'cover' && f.originalFile) {
          const { element: imgEl } = await getImageMetadata(f.originalFile);
          const layoutDef = surfaceKey ? surfaceStates.find(s => s.key === surfaceKey)?.def : layout;
          const canvasSpec = getCanvasSpec(layoutDef) || { width: 1200, height: 1800 };
          const frames = getFrames(layoutDef) || [];
          const frameSpec = frames[fIdx] || { x: 0, y: 0, width: 1, height: 1 };
          const canvasW = canvasSpec.width;
          const canvasH = canvasSpec.height;
          const isPercent = frameSpec.width <= 1 && frameSpec.height <= 1;
          const wrapBox = wrapGuidesPx(printSheetOf(layoutDef), canvasSpec, frameSpec, canvasW, canvasH)?.visible;
          const frameW = wrapBox?.width ?? (isPercent ? frameSpec.width * canvasW : frameSpec.width);
          const frameH = wrapBox?.height ?? (isPercent ? frameSpec.height * canvasH : frameSpec.height);

          newOffset = await calculateSmartCropOffsets(imgEl, frameW, frameH, f.rotation);
        } else if (newFitMode === 'contain') {
          newOffset = { x: 0, y: 0 };
        }

        return { ...f, fitMode: newFitMode, offset: newOffset };
      }));
      return { ...c, frames: updatedFrames };
    });
  };

  // Per-card Blur Effect toggle — flips fillStyle on this canvas's frames only.
  // The renderer only shows the fill on contain frames, so it's harmless on cover.
  const handleQuickToggleBlur = (idx: number, surfaceKey: string | null = null) => {
    updateCanvasState(idx, surfaceKey, (c) => {
      const nextStyle: 'blur' | undefined = c.frames.some(f => f.fillStyle === 'blur') ? undefined : 'blur';
      return { ...c, frames: c.frames.map(f => ({ ...f, fillStyle: nextStyle })) };
    });
  };

  const { handlePanStart, handlePanMove, handlePanEnd, panSuppressClickRef } = usePanGesture({
    repositionMode, surfaceStates, canvases, layout, updateCanvasState,
  });

  /** Card click guard — a completed pan must not open the editor modal. */
  const handleCardClick = (idx: number, surfaceKey: string | null = null) => {
    if (panSuppressClickRef.current) { panSuppressClickRef.current = false; return; }
    if (swapSource) {
      const src = swapSource;
      setSwapSource(null);
      if (!(src.idx === idx && src.surfaceKey === surfaceKey)) {
        void swapCards(src, { idx, surfaceKey });
      }
      return;
    }
    openEditor(idx, surfaceKey ?? undefined);
  };

  // Kept for the hidden Set-Background-Color button (see the two commented-out
  // JSX blocks below) rather than deleted alongside it.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const handleQuickSetBg = (idx: number, color: string, surfaceKey: string | null = null) => {
    updateCanvasState(idx, surfaceKey, (c) => ({
      ...c,
      bgColor: color
    }));
  };

  const handleQuickDelete = (idx: number, surfaceKey: string | null = null) => {
    setDeleteConfirm({ idx, surfaceKey });
  };

  /** Takes the cards at `gone` out of a one-sided design with ONLY their own
   *  photos, so the others keep theirs and their edits. */
  const removeCards = (gone: ReadonlySet<number>) => {
    cancelPendingOpen();
    // Card positions, so the whole frame-count block of files goes with each.
    const frameCount = layout?.frames?.length || 1;
    let nextFiles: File[];
    if (filesMatchCards(files, canvases, frameCount)) {
      nextFiles = files.filter((_, i) => !gone.has(Math.floor(i / frameCount)));
      // A photo of a removed card that the last card repeated goes from there
      // too. Left on it, that card would look like another page to the rebuild
      // (planCanvasReuse) and lose its text and colours.
      const left = new Set(nextFiles);
      setCanvases(prev => withoutCards(prev, gone).map(c => (
        c.frames.every(f => !f.originalFile || left.has(f.originalFile)) ? c
          : { ...c, frames: c.frames.filter(f => !f.originalFile || left.has(f.originalFile)) }
      )));
      setFiles(nextFiles);
    } else {
      // The photo list does not describe the cards (card-photos.ts), so its
      // positions are not the cards'. Take the cards themselves away and write
      // the list back from the ones left, marked as already on the cards so
      // nothing rebuilds them. The cards are updated from the latest state, so
      // a thumbnail put on in the same moment is kept.
      const left = withoutCards(canvases, gone);
      const strays = left.map(c => strayRepeats(c, left));
      nextFiles = photosOnCards(left.map((c, i) => ({ ...c, frames: c.frames.filter((_, j) => !strays[i].includes(j)) })));
      setCanvases(prev => withoutCards(prev, gone));
      setFiles(markFilesOnCards(nextFiles));
      if (strays.some(s => s.length)) void onStrayRepeats?.(left);
    }
    // Removing can drop the placed count back under the order quantity —
    // re-run the same check processSelectedFiles does so the shortfall
    // banner reappears/updates instead of only ever reflecting upload-time.
    const qtyVerdict = checkOrderQty(nextFiles.length, orderQty, sideCount(surfaceStates));
    // A one-design product goes back to its empty card, not to a shortfall.
    setQtyUnder(qtyVerdict.status === 'under' && !layout?.singleDesign ? { uploaded: qtyVerdict.uploaded, needed: qtyVerdict.needed } : null);
  };

  const confirmDelete = () => {
    if (!deleteConfirm) return;
    const { idx, surfaceKey } = deleteConfirm;
    if (surfaceKey) {
      const sIdx = surfaceStates.findIndex(s => s.key === surfaceKey);
      if (sIdx !== -1) {
        cancelPendingOpen();
        setSurfaceStates(prev => prev.map((s, i) =>
          i === sIdx ? { ...s, files: [], canvases: [] } : s
        ));
        if (surfaceKey === activeSurfaceKey) {
          setFiles([]);
          setCanvases([]);
        }
      }
    } else {
      removeCards(new Set([idx]));
    }
    setDeleteConfirm(null);
  };

  // Quick-download — the button that called this is commented out in the
  // JSX (see the two card-grid blocks below) rather than deleted, so this
  // stays too even though nothing currently calls it.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const handleQuickDownload = async (idx: number, surfaceKey: string | null = null) => {
    const targetCanvases = surfaceKey ? surfaceStates.find(s => s.key === surfaceKey)?.canvases : canvases;
    const c = targetCanvases?.[idx];
    if (!c) return;

    // Always re-render with isExport — c.dataUrl is a preview artifact
    // (thumbnail renders carry frame outlines + "Frame N" labels at reduced
    // resolution; the modal's toFullResDataURL dumps the live editor canvas
    // with safe-zone dashes). Downloads must be chrome-free full resolution.
    let dataUrl: string | null = null;
    try {
      const layoutDef = surfaceKey
        ? surfaceStates.find(s => s.key === surfaceKey)?.def
        : layout;
      dataUrl = await renderCanvas(c, { isExport: true, includeMask: false, layoutOverride: layoutDef });
    } catch (err) {
      console.error('[quick-download] render failed:', err);
      return;
    }
    if (!dataUrl) return;

    // Detached on purpose: a link needn't be in the document to download.
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${layout?.id || 'canvas'}-${surfaceKey || 'canvas'}-${idx + 1}.png`;
    a.click();
  };

  useEffect(() => {
    if (canvases.length > 0 && activeCanvasIdx === null) {
      const idx = parseInt(new URLSearchParams(window.location.search).get('canvas') || '');
      if (!isNaN(idx) && idx >= 0 && idx < canvases.length) {
        setActiveCanvasIdx(idx);
        if (editorBackRef) {
          // The step behind the editor names no card, or Back would open it again.
          nameCardInAddress(null);
          backEntry.enter();
          nameCardInAddress(idx);
        }
        const c = canvases[idx];
        setEditingCanvas({
          ...c,
          frames: c.frames.map(f => ({ ...f, offset: { ...f.offset } })),
          overlays: c.overlays.map(o => ({ ...o })),
        });
      }
    }
  }, [canvases, activeCanvasIdx, setActiveCanvasIdx, setEditingCanvas, editorBackRef, backEntry]);

  // The browser's Forward comes back to an address that names a card whose
  // editor was closed: left there, the next change to any card opened it.
  useEffect(() => {
    if (!editorBackRef || activeCanvasIdx !== null) return;
    const onPopState = () => nameCardInAddress(null);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [editorBackRef, activeCanvasIdx]);

  // A cover is edited by making it the active surface. Once its editor is
  // closed, hand the page back to the month surface, whose cards the grid
  // draws. A separate step from closing, not part of it: the editor's save
  // lands in `canvases` in the same batch as the close, and the page copies
  // `canvases` into the active surface in an effect, so switching away in that
  // batch would copy the cover's edit into the month surface instead.
  // Only on the close of an editor that was open, never on the first render.
  const wasEditingRef = useRef(false);
  useEffect(() => {
    if (activeCanvasIdx !== null) { wasEditingRef.current = true; return; }
    if (!wasEditingRef.current) return;
    wasEditingRef.current = false;
    if (!isCoverKey(activeSurfaceKey)) return;
    const main = nonCoverSurfaces(surfaceStates)[0];
    if (main) setActiveSurfaceKey(main.key);
  }, [activeCanvasIdx, activeSurfaceKey, surfaceStates, setActiveSurfaceKey]);

  const handleDrop = async (e: React.DragEvent, idx: number, surfaceKey: string | null = null) => {
    e.preventDefault();
    setDragOverIdx(null);
    if (isProcessing || heicConverting) return;
    // A vector design takes no main photo (the print file would leave it out).
    if (layout?.vectorOutput && e.dataTransfer.files.length > 0) {
      setNotice?.('To add a picture here, open the design and use Uploads.');
      return;
    }

    const rawDroppedFiles = Array.from(e.dataTransfer.files);
    // A PDF dropped onto one specific surface card can only contribute as many
    // photos as that surface has print areas, so constrain the page picker to
    // that many rather than letting the customer pick more and having the
    // surfaceKey branch below silently discard the surplus (see the plan's
    // "single-select mode" note).
    const dropSurface = surfaceKey ? surfaceStates.find(s => s.key === surfaceKey) : null;
    const droppedFiles = await expandPdfPages(rawDroppedFiles, {
      maxSelectable: surfaceKey ? surfaceFrameCount(dropSurface?.def) : null,
    });

    if (droppedFiles.length > 0) {
      // ── Handle external files ──────────────────────────────────────────────
      // Validate by extension (matches the backend). A plain
      // `type.startsWith('image/')` check would let .svg through —
      // image/svg+xml is an image MIME the renderer can't accept. HEIC/HEIF
      // are converted to JPEG first — drag-and-drop ignores <input accept>,
      // so an iPhone HEIC can arrive here directly (see heic-convert.ts).
      const heicPresent = (await Promise.all(droppedFiles.map(isHeicPhoto))).some(Boolean);
      if (heicPresent) setHeicConverting(true);
      const { accepted: okFiles, warning } = await convertAndPartitionFiles(droppedFiles, serverHeicConvert);
      if (heicPresent) setHeicConverting(false);
      setUnsupportedWarning(warning);
      if (okFiles.length === 0) return;

      if (surfaceKey) {
        // Multi-surface: update that specific surface's files — as many as the
        // surface has print areas, so a two-page spread takes two of the
        // dropped photos instead of repeating the first one across both.
        const sIdx = surfaceStates.findIndex(s => s.key === surfaceKey);
        if (sIdx === -1) return;

        const s = surfaceStates[sIdx];
        const surfaceFiles = okFiles.slice(0, surfaceFrameCount(s.def));
        const surfaceLayout = {
          ...normalizedLayoutState?._raw,
          canvas: s.def.canvas,
          frames: s.def.frames,
          maskUrl: s.def.maskUrl,
          maskOnExport: s.def.maskOnExport,
          frameMaskUrl: s.def.frameMaskUrl,
          artworkMaskUrl: s.def.artworkMaskUrl,
        };

        const newCanvases = await generateCanvasesForLayout(surfaceLayout, surfaceFiles, s.globalFitMode, s.canvases);
        setSurfaceStates(prev => prev.map((ps, pi) =>
          pi === sIdx ? { ...ps, files: surfaceFiles, canvases: newCanvases } : ps
        ));

        if (surfaceKey === activeSurfaceKey) {
          setFiles(surfaceFiles);
          setCanvases(newCanvases);
        }
      } else {
        // Single surface: update files array at index idx
        const frameCount = layout?.frames?.length || 1;
        const fileIdx = idx * frameCount; // Start file index for this canvas
        
        // One photo dropped on a card while the photo list does not describe
        // the cards (card-photos.ts) goes into that card: its waiting print
        // area if it has one. By position it would land on another card.
        const card = canvases[idx];
        if (okFiles.length === 1 && card && onPhotoForCard && !filesMatchCards(files, canvases, frameCount)) {
          await onPhotoForCard(idx, Math.max(0, card.frames.findIndex(isWaitingFrame)), okFiles[0]);
          return;
        }

        const nextFiles = [...files];
        // A one-design product has one card, so a drop fills it and adds no more.
        const dropped = layout?.singleDesign ? okFiles.slice(0, frameCount) : okFiles;
        if (dropped.length < okFiles.length) {
          setNotice?.(`This product takes one design per order, so only the first ${dropped.length === 1 ? 'photo was' : `${dropped.length} photos were`} used.`);
        }
        // Replace/Insert files starting at the target index
        nextFiles.splice(fileIdx, dropped.length, ...dropped);
        setFiles(nextFiles);
      }
    } else {
      // ── Handle internal image swap ──────────────────────────────────────────
      const sourceIdx = e.dataTransfer.getData('canvasIdx');
      const sourceSurface = e.dataTransfer.getData('surfaceKey') || null;

      if (sourceIdx !== '') {
        await swapCards({ idx: parseInt(sourceIdx), surfaceKey: sourceSurface }, { idx, surfaceKey });
      }
    }
  };

  /**
   * Two cards change places. Shared by desktop drag-drop and the
   * touch-friendly tap-to-swap flow (Phase 3 — HTML5 drag events never fire
   * on touch, so phones had no way to swap at all).
   */
  const swapCards = async (
    source: { idx: number; surfaceKey: string | null },
    target: { idx: number; surfaceKey: string | null },
  ) => {
    if (source.idx === target.idx && source.surfaceKey === target.surfaceKey) return;

    if (target.surfaceKey || source.surfaceKey) {
      // Multi-surface swap
      // The sides and the open side as they are now: a swap waits for cards
      // to be drawn, and what it read before the wait may not be what is there
      // after it (a restore still bringing photos in).
      const sidesNow = () => surfaceStatesRef?.current ?? surfaceStates;
      const activeNow = () => activeSurfaceKeyRef?.current ?? activeSurfaceKey;
      const targetS = sidesNow().find(s => s.key === target.surfaceKey);
      const sourceS = sidesNow().find(s => s.key === source.surfaceKey);
      if (!targetS || !sourceS) return;

      // A side's photo list is NOT read here: only the open side's is loaded
      // after a restore (every other list is empty while its cards are full),
      // and a card still waiting for a photo this device lost has no entry in
      // one at all. The cards are what is moved, and each side's list is
      // written back from them.
      const layoutFor = (s: SurfaceState) => ({ ...normalizedLayoutState?._raw, ...s.def });
      const commit = (toTarget: CanvasItem[], toSource: CanvasItem[]) => {
        cancelPendingOpen();
        const next = new Map([
          [targetS.key, { files: sideFilesFor(toTarget), canvases: toTarget }],
          [sourceS.key, { files: sideFilesFor(toSource), canvases: toSource }],
        ]);
        setSurfaceStates(prev => prev.map(s => { const n = next.get(s.key); return n ? { ...s, ...n } : s; }));
        // Sync active states
        const active = next.get(activeNow());
        if (active) {
          setFiles(active.files);
          setCanvases(active.canvases);
        }
      };

      // A vector layout's cards hold no photo to lay out again, only what the
      // customer added, so they move as below whatever the sides' shapes.
      const vector = Boolean(layout?.vectorOutput);
      if (vector || sidesShareGeometry(sourceS.def, targetS.def)) {
        // Sides of the same shape swap their cards whole: the photos with their
        // crop and turn, and what the customer added (text, pictures, colours
        // they chose). The template's decoration stays with its SIDE
        // (cardForSide). Written at once, with nothing awaited between reading
        // the sides and writing them, so no arrival can be overwritten.
        const template = templateRef?.current ?? null;
        const moved = (from: SurfaceState, to: SurfaceState) => from.canvases.map((c, i) => {
          const card = cardForSide(c, from, to, template);
          // A vector card's print areas are empty and belong to its side.
          return vector ? { ...card, frames: to.canvases[i]?.frames ?? card.frames } : card;
        });
        const toTarget = moved(sourceS, targetS);
        const toSource = moved(targetS, sourceS);
        commit(toTarget, toSource);

        // Then redrawn for the side each now sits on (its picture frame and
        // decoration may differ). A card with no photo on this device has
        // nothing to draw from and keeps the picture it has. Each new picture
        // goes onto the card it was drawn from, found by identity, so a card
        // that changed meanwhile keeps what changed it.
        const drawn = new Map<CanvasItem, CanvasItem>();
        const draw = async (c: CanvasItem, side: SurfaceState) => {
          if (!vector && !c.frames.some(f => f.originalFile || isEmptyFrame(f))) return;
          try { drawn.set(c, { ...c, dataUrl: await renderCanvas(c, { thumbnail: true, layoutOverride: layoutFor(side) }) }); } catch { /* keeps its picture */ }
        };
        await Promise.all([...toTarget.map(c => draw(c, targetS)), ...toSource.map(c => draw(c, sourceS))]);
        if (drawn.size === 0) return;
        const patch = (cards: CanvasItem[]) => cards.map(c => drawn.get(c) ?? c);
        setSurfaceStates(prev => prev.map(s => (s.key === targetS.key || s.key === sourceS.key ? { ...s, canvases: patch(s.canvases) } : s)));
        if (activeNow() === targetS.key || activeNow() === sourceS.key) setCanvases(prev => patch(prev));
        return;
      }

      // Different print areas (a square magnet and a landscape one, a book's
      // cover and a page): the photos are laid out again for the side they
      // go to, each clamped to its OWN capacity (dropping a 2-page spread
      // onto a 1-frame cover must not hand that cover two photos, which
      // would spill it into a second canvas the surface has no page for).
      // A photo this device does not have cannot be laid out again, and
      // leaving it out would lose its card: the sides stay as they are.
      if (hasWaitingPhoto(sourceS.canvases) || hasWaitingPhoto(targetS.canvases)) {
        setNotice?.(SWAP_NEEDS_PHOTOS_TEXT);
        return;
      }
      const targetFiles = photosOnCards(sourceS.canvases).slice(0, surfaceFrameCount(targetS.def));
      const sourceFiles = photosOnCards(targetS.canvases).slice(0, surfaceFrameCount(sourceS.def));
      // The builder is given the cards the photos come from (left to itself
      // it looks among the OPEN side's). Text and colours are put on here,
      // and each card is drawn again with them.
      const template = templateRef?.current ?? null;
      const layOut = async (from: SurfaceState, to: SurfaceState, sideFiles: File[]) => {
        const laid = sideFiles.length > 0
          ? await generateCanvasesForLayout(layoutFor(to), sideFiles, to.globalFitMode, from.canvases, layoutFor(from))
          : from.canvases.map(() => emptyCard(to.def, null, { fitMode: to.globalFitMode, blur: true })); // text only, no photo
        return Promise.all(laid.map(async (card, i) => {
          const source = from.canvases[i];
          if (!source) return card;
          const { overlays, bgColor, paperColor } = cardForSide(source, from, to, template);
          const moved = { ...card, overlays, bgColor, paperColor };
          return { ...moved, dataUrl: await renderCanvas(moved, { thumbnail: true, layoutOverride: layoutFor(to) }) };
        }));
      };
      const toTarget = await layOut(sourceS, targetS, targetFiles);
      const toSource = await layOut(targetS, sourceS, sourceFiles);
      // Laying out takes a while. If either side's cards are not the ones that
      // were read (a photo arrived, one was removed), writing the result would
      // put the old cards back over the change: leave both sides as they are.
      if (sidesNow().find(s => s.key === targetS.key)?.canvases !== targetS.canvases
        || sidesNow().find(s => s.key === sourceS.key)?.canvases !== sourceS.canvases) {
        setNotice?.(SWAP_CHANGED_TEXT);
        return;
      }
      commit(toTarget, toSource);
    } else {
      // One side: the two cards change places whole, with every photo, crop,
      // text and colour on them. The list is written back from the cards and
      // marked as already on them, so nothing rebuilds them.
      cancelPendingOpen();
      setCanvases(prev => withCardsSwapped(prev, source.idx, target.idx));
      setFiles(markFilesOnCards(photosOnCards(withCardsSwapped(canvases, source.idx, target.idx))));
    }
  };

  const handleDragOver = (e: React.DragEvent, idx: number, surfaceKey: string | null = null) => {
    e.preventDefault();
    if (dragOverIdx?.idx !== idx || dragOverIdx?.surfaceKey !== surfaceKey) {
      setDragOverIdx({ idx, surfaceKey });
    }
  };

  const handleDragStart = (e: React.DragEvent, idx: number, surfaceKey: string | null = null) => {
    e.dataTransfer.setData('canvasIdx', idx.toString());
    if (surfaceKey) e.dataTransfer.setData('surfaceKey', surfaceKey);
    e.dataTransfer.effectAllowed = 'move';
  };

  return {
    openEditor, closeEditor, handleQuickRotate, handleQuickToggleFit, handleQuickToggleBlur,
    handlePanStart, handlePanMove, handlePanEnd, handleCardClick, handleQuickDelete, confirmDelete, removeCards,
    handleDrop, handleDragOver, handleDragStart,
  };
}
