'use client';

/**
 * /layout/[name]  —  Canvas editor page
 */

import { CalendarCoverCard } from './CalendarCoverCard';
import { hasGap, reportPhotoListGap } from './photo-list-gaps';
import { useCalendarCovers } from './useCalendarCovers';
import { isCoverKey, nonCoverSurfaces, sideCount } from '@/lib/calendar-covers';
import React, {
  useState, useEffect, useMemo, useRef, useCallback,
} from 'react';
import { useHeader } from '@/context/HeaderContext';
import { Loader2, CheckCircle2, X } from 'lucide-react';
import { IMAGE_AND_PDF_ACCEPT_ATTR } from '@/lib/upload-utils';
import { usePdfPageImport } from '@/components/use-pdf-page-import';
import type { NormalizedLayout } from '@/lib/layout-utils';
import { collectDuplicateFills } from '@/lib/submit-guards';
import { getRuntimeConfig } from '@/lib/runtime-config';
import { parseServerCopyMode, wantsServerCopies, type ServerCopyMode } from '@/lib/server-copy';
import { parseCurvedTextMode, type CurvedTextMode } from '@/lib/curved-text';
import { Toast, ToastStack } from '@/components/ui/Toast';
import { DEFAULT_OVERLAY_FONT } from '@/lib/overlay-fonts';
import type { FitMode, CanvasItem, SurfaceState } from './types';
import { applyTemplateToCards, surfaceGeometry, type LayoutTemplate } from './layout-template';
import { useLayoutTemplates } from './useLayoutTemplates';
import { TemplatePickerDialog } from './dialogs/TemplatePickerDialog';
import { CanvasEditorModal } from './CanvasEditorModal';
import { GoogleFontLinks, useGoogleFonts } from '@/components/GoogleFontLinks';
import { EmbedSubmittedOverlay } from './EmbedSubmittedOverlay';
import { ImpositionModal } from './ImpositionModal';
import { useImposition } from './useImposition';
import { useStickyToolbar } from './useStickyToolbar';
import { EditorToolbar, useDashboardHeader } from './EditorToolbar';
import { EditorBanners, ErrorBanner, QtyUnderBanner } from './EditorBanners';
import { everySideFull } from './surface-allocation';
import { ProcessingOverlay } from './ProcessingOverlay';
import { BookPageCount, BookSpreadPreview } from './BookSpreadPreview';
import { EmptyState } from './EmptyState';
import { CanvasGrid } from './CanvasGrid';
import { CalendarControls, CalendarSection } from './CalendarSection';
import type { CalendarCardsConfig } from './CalendarCards';
import { useCalendarThumbColors } from '@/components/CalendarProductPreview';
import { calendarCardPages, calendarCellAspect } from '@/lib/calendar';
import { useEditorEnvironment, useLoginRedirect } from './useEditorEnvironment';
import { useActiveSurfaceLayout, useLayoutLoader } from './useLayoutLoader';
import { useSubmitGuards } from './useSubmitGuards';
import { useUnprintableText } from './useUnprintableText';
import { useCalendarDefaults, useCalendarEditor } from './useCalendarEditor';
import { useBookPages } from './useBookPages';
import { useCardActions } from './useCardActions';
import { isEmptyFrame, isUntouchedCard } from './blank-design';
import { useBlankCards } from './useBlankCards';
import { useOpenCanvasFirst } from './useOpenCanvasFirst';
import { useCanvasGeneration, useObjectUrls, useRenderCanvas } from './useCanvasGeneration';
import { useFileIntake } from './useFileIntake';
import { useServerRender } from './useServerRender';
import { useAutosaveAndRestore, usePhotoStore } from './useDesignPersistence';
import { useParentRestore } from './useParentRestore';
import { useServerPhotoCopies } from './useServerPhotoCopies';
import { RestoreNotice } from './RestoreNotice';
import { AutoFillPickerDialog } from './dialogs/AutoFillPickerDialog';
import { TooManyCardsDialog } from './dialogs/TooManyCardsDialog';
import { DesignColour } from './DesignColour';
import { ColourCountDialog } from './dialogs/ColourCountDialog';
import { useColourLimit } from './useColourLimit';
import { BookOverflowDialog } from './dialogs/BookOverflowDialog';
import { DeleteConfirmDialog } from './dialogs/DeleteConfirmDialog';
import { DownloadOptionsDialog } from './dialogs/DownloadOptionsDialog';
import { EmbedDisclaimerDialog } from './dialogs/EmbedDisclaimerDialog';
import { OverQuantityDialog } from './dialogs/OverQuantityDialog';
import { RepickConfirmDialog } from './dialogs/RepickConfirmDialog';
import { TruncatedImagesDialog } from './dialogs/TruncatedImagesDialog';

export default function LayoutEditorPage() {
  const {
    layoutName, router, session, status, embedToken, parentOrigin, setSessionQty, orderQty,
    orderId, setOrderId, getAuthHeaders, apiBase, serverHeicConvert, urlTemplateId, templateFlow, urlOrientation,
  } = useEditorEnvironment();

  const [layout, setLayout] = useState<any | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(true);
  const [files, setFilesInState] = useState<File[]>([]);
  // Every write to the photo list passes here, so the first one that leaves
  // an empty slot in it is reported with the stack of the write
  // (photo-list-gaps.ts). The list is handed on as it came: a list marked as
  // already on the cards (files-on-cards.ts) is recognised by its identity.
  const setFiles = useCallback<React.Dispatch<React.SetStateAction<File[]>>>(next => {
    const stack = new Error('photo list write').stack;
    setFilesInState(prev => {
      const value = typeof next === 'function' ? next(prev) : next;
      if (hasGap(value)) reportPhotoListGap('written', value, stack);
      return value;
    });
  }, []);
  const [isProcessing, setIsProcessing] = useState(false);
  // Separate from isProcessing (which is coupled to the renderProgress bar) —
  // true only while an iPhone HEIC photo is being decoded to JPEG client-side.
  const [heicConverting, setHeicConverting] = useState(false);
  const [renderProgress, setRenderProgress] = useState<{ current: number; total: number } | null>(null);
  const [canvases, setCanvases] = useState<CanvasItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [globalFitMode, setGlobalFitMode] = useState<FitMode>('contain');
  // Blur Effect defaults ON — fills the empty space around a photo with a
  // blurred copy so near-square products (e.g. polaroid) look filled without
  // laying the photo sideways.
  const [globalBlurFill, setGlobalBlurFill] = useState(true);
  const blurFillUserToggledRef = useRef(false);
  const globalBlurFillRef = useRef(true);
  // True only when the customer clicked the Fit/Cover toggle — gates the
  // smartcrop-recompute effect so programmatic fit-mode changes (restore,
  // surface switch) can't wipe manual pans (Phase 3).
  const fitModeUserToggledRef = useRef(false);
  const globalFitModeRef = useRef<FitMode>(globalFitMode);
  useEffect(() => {
    globalFitModeRef.current = globalFitMode;
    globalBlurFillRef.current = globalBlurFill;
  }, [globalFitMode, globalBlurFill]);

  // ── Reposition mode: drag-to-pan the photo inside a grid card ──────────────
  // Off by default so a stray drag can't shift a photo. Global (all canvases),
  // matching the Fit/Cover control it sits next to.
  // setRepositionMode: kept for the hidden reposition-lock toggle button
  // (see the commented-out JSX below) rather than deleted alongside it.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [repositionMode, setRepositionMode] = useState(false);

  const [activeCanvasIdx, setActiveCanvasIdx] = useState<number | null>(null);
  const [editingCanvas, setEditingCanvas] = useState<CanvasItem | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [uploadWarning, setUploadWarning] = useState<string | null>(null);
  const [colorWarning, setColorWarning] = useState<string | null>(null);
  // Unsupported-file (e.g. .svg) notice. Its own channel — NOT `error` — so a
  // partial selection's "skipped" message survives generateCanvases()'s
  // setError(null). Self-clears on the next clean selection.
  const [unsupportedWarning, setUnsupportedWarning] = useState<string | null>(null);
  // Qty enforcement state
  const [qtyUnder, setQtyUnder] = useState<{ uploaded: number; needed: number } | null>(null);
  // Tap-to-swap (Phase 3): the card picked as swap source; the next card
  // tap swaps instead of opening the editor. Touch has no HTML5 drag.
  const [swapSource, setSwapSource] = useState<{ idx: number; surfaceKey: string | null } | null>(null);
  // Device storage full — photos can't be persisted for refresh recovery
  // (Phase 3 quota surfacing). Drives a persistent amber notice.
  const [persistDegraded, setPersistDegraded] = useState(false);
  // Browser blocked IndexedDB entirely (Safari ITP in a cross-site iframe /
  // private mode) — photos live in memory only for this tab (Phase 3).
  const [storageBlocked, setStorageBlocked] = useState(false);
  const { expandPdfPages, pdfPickerElement } = usePdfPageImport();
  const [showDownloadModal, setShowDownloadModal] = useState(false);
  const [showEmbedDisclaimer, setShowEmbedDisclaimer] = useState(false);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const renderTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipNextGenerateRef = useRef(false);
  // The side a restore has already put on the page (its cards, photos and fit
  // mode), so the effect below does not load that side's stored copy over them.
  const sideRestoredRef = useRef<string | null>(null);

  const [dragOverIdx, setDragOverIdx] = useState<{ idx: number, surfaceKey: string | null } | null>(null);

  const [surfaceStates, setSurfaceStates] = useState<SurfaceState[]>([]);
  const [activeSurfaceKey, setActiveSurfaceKey] = useState<string>('default');

  // Ref-mirrors so the auto-save timeout closure always reads the latest values
  // without needing these in the effect deps (which would restart the debounce
  // on every surface update). Must be declared after the useState lines above.
  const surfaceStatesRef = useRef(surfaceStates);
  useEffect(() => { surfaceStatesRef.current = surfaceStates; }, [surfaceStates]);
  const activeSurfaceKeyRef = useRef(activeSurfaceKey);
  useEffect(() => { activeSurfaceKeyRef.current = activeSurfaceKey; }, [activeSurfaceKey]);
  const [normalizedLayoutState, setNormalizedLayoutState] = useState<NormalizedLayout | null>(null);
  // The layout template in force (template.ts): loaded with the layout from
  // ?template=, replaced by whatever the restored design saved, picked in the
  // editor. New cards start with its decoration; the ref is what the card
  // builder and the re-pick confirm read.
  const [activeTemplate, setActiveTemplate] = useState<LayoutTemplate | null>(null);
  const activeTemplateRef = useRef<LayoutTemplate | null>(null);
  useEffect(() => { activeTemplateRef.current = activeTemplate; }, [activeTemplate]);
  const [showTemplatePicker, setShowTemplatePicker] = useState(false);

  const {
    isBookProduct, bookPageCount, setBookPageCount, bookHiddenPages, setBookHiddenPages, bookHiddenPagesRef,
    pendingBookOverflow, setPendingBookOverflow, bookOverflowDecidedRef,
    bookPageBounds, handleBookPageCountChange, showSpreadPreview, setShowSpreadPreview,
    bookSpreads, bookCoverPreview, bookBackCoverPreview, bookSpineWidthMm,
  } = useBookPages({ layout, normalizedLayoutState, surfaceStates, surfaceStatesRef, setSurfaceStates });

  const {
    isCalendarProduct, calendarTheme, setCalendarTheme, calendarType, setCalendarType, genzPalette, setGenzPalette,
    genzPalettes, setGenzPalettes, setCalendarHolidays, printedHolidays, calendarCells, setCalendarCells,
    selectedCalendarCell, setSelectedCalendarCell, calendarCellFileInputRef, calendarImageUploading,
    calendarCellImagePreviews, setCalendarCellImagePreviews, cellPhotoDialogIso, setCellPhotoDialogIso,
    calendarCellEntries, updateCellEntries, handleCellImageFileSelected, handleCalendarMonthTileClick,
    visibleCalendarMonths, selectCalendarDate,
  } = useCalendarEditor({
    layout, orderId, apiBase, getAuthHeaders, expandPdfPages, setUnsupportedWarning, setPersistDegraded, setError,
  });

  const [selectedFonts, setSelectedFonts] = useState<string[]>([DEFAULT_OVERLAY_FONT]);
  const [fontLanguages, setFontLanguages] = useState<Record<string, string[]>>({});
  const { fontsLoaded, loadGoogleFont } = useGoogleFonts({ apiBase, getAuthHeaders });
  const [deleteConfirm, setDeleteConfirm] = useState<{ idx: number; surfaceKey: string | null } | null>(null);
  const { headerHeight } = useHeader();

  const { setToolbarSentinel, isToolbarStuck, setToolbarEl, toolbarHeight } = useStickyToolbar(headerHeight);

  useDashboardHeader(embedToken, router);

  // For a restored order: the layout's version as served now, and the page's
  // own "photos were picked" path (filled in below, once it exists).
  const layoutVersionRef = useRef<number | null>(null);
  const placePhotosRef = useRef<((files: File[]) => Promise<void>) | null>(null);

  useLoginRedirect({ status, session, embedToken, router });

  useLayoutLoader({
    layoutName, embedToken, status, apiBase, getAuthHeaders, orderId, setOrderId, setSessionQty,
    selectedFonts, setSelectedFonts, setFontLanguages, loadGoogleFont, setError, setLayout, setLayoutLoading,
    setNormalizedLayoutState, setSurfaceStates, setActiveSurfaceKey, setBookPageCount, setBookHiddenPages,
    urlTemplateId, setActiveTemplate, setTemplateNotice: setUploadWarning, urlOrientation, layoutVersionRef,
  });

  const { getFileUrl, fileUrlCache, createdObjectURLs } = useObjectUrls();

  useEffect(() => {
    const urls = createdObjectURLs.current;
    const timeout = renderTimeoutRef.current;
    return () => {
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
      if (timeout) clearTimeout(timeout);
      // The autosave timers are cancelled by useAutosaveAndRestore, which owns them.
    };
  }, [createdObjectURLs]);

  const activeSurface = surfaceStates.find(s => s.key === activeSurfaceKey) || surfaceStates[0];

  useEffect(() => {
    if (!activeSurface) return;
    // The restore that opened this side has put the same cards on the page, and
    // the photos and fit mode with them. This effect runs after the browser has
    // painted, with the stored copy as it was when the page was updated; a
    // picture drawn for those cards in between is on the page's copy only, and
    // loading the stored one would put the cards back without it.
    const restoredHere = sideRestoredRef.current === activeSurfaceKey;
    sideRestoredRef.current = null;
    if (restoredHere) return;
    // Loads the stored side into the working state on a side SWITCH; see the note below.
    setFiles(activeSurface.files);
    setCanvases(activeSurface.canvases);
    setGlobalFitMode(activeSurface.globalFitMode);
    // Keyed on activeSurfaceKey only — we want this to fire on surface
    // SWITCH, not on every surfaceStates mutation (which would clobber
    // in-progress edits with the stored snapshot).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSurfaceKey]);

  useEffect(() => {
    if (!activeSurface || surfaceStates.length === 0) return;

    // Check if we actually need to update surfaceStates to prevent unnecessary re-renders
    const currentSurface = surfaceStates.find(s => s.key === activeSurfaceKey);
    if (currentSurface && (
      currentSurface.files !== files ||
      currentSurface.canvases !== canvases
    )) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- writes the working state back into the stored side, and only when it differs
      setSurfaceStates(prev => {
        const sIdx = prev.findIndex(s => s.key === activeSurfaceKey);
        if (sIdx === -1) return prev;
        const s = prev[sIdx];
        if (s.files === files && s.canvases === canvases) return prev;

        const next = [...prev];
        next[sIdx] = { ...s, files, canvases };
        return next;
      });
    }
    // surfaceStates deliberately excluded — we read it inside via a
    // functional updater (`prev => ...`) and via the `currentSurface`
    // lookup, both of which see the latest value at call time.
    // Including it would cause an infinite loop because the setter mutates it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, canvases, activeSurfaceKey]);

  useActiveSurfaceLayout({ activeSurfaceKey, activeSurface, normalizedLayoutState, setLayout });

  const renderCanvas = useRenderCanvas(layout, getFileUrl);

  const canvasesRef = useRef<CanvasItem[]>([]);
  useEffect(() => {
    canvasesRef.current = canvases;
  }, [canvases]);

  const frontCoverCanvases = surfaceStates.find(s => s.key === 'cover_front')?.canvases;
  const backCoverCanvases = surfaceStates.find(s => s.key === 'cover_back')?.canvases;

  // A design restored from the copy the embedding company keeps (embed only,
  // and only when its page asked for it on the address). Before the autosave
  // hook because that hook's restore calls into this one.
  const restoredFileIdsRef = useRef<WeakMap<File, string> | null>(null);
  const {
    restoreFromParent, restoreFromCopies, restoredPhotos, photoStatus: restoredPhotoStatus, retryRestoredPhotos,
    prepareOriginals, openingCard, getEditFileUrl, restoreNotice, dismissRestoreNotice, restoreProgress,
  } = useParentRestore({
    embedToken, parentOrigin, orderId, apiBase, getAuthHeaders, normalizedLayoutState,
    surfaceStatesRef, setSurfaceStates, canvasesRef, setCanvases, setFiles, activeSurfaceKeyRef,
    getFileUrl, renderCanvas, fileIdByFileRef: restoredFileIdsRef,
    layoutVersionRef, placePhotosRef, isBookProduct, isCalendarProduct, calendarCells, setCalendarCells, setCalendarCellImagePreviews,
  });

  const {
    restorePending, restoreSettled, restoreCount, isSaving, fileIdByFileRef, fileSaveInFlightRef, sessionFilesRef, deletedFileIdsRef,
    buildEditorState, photoCopiesRef, scheduleAutosave,
  } = useAutosaveAndRestore({
    layout, layoutLoading, layoutName, orderId, apiBase, getAuthHeaders, normalizedLayoutState,
    canvases, setCanvases, setFiles, surfaceStatesRef, setSurfaceStates, activeSurfaceKey, activeSurfaceKeyRef, setActiveSurfaceKey,
    frontCoverCanvases, backCoverCanvases, surfaceStates,
    setGlobalFitMode, setGlobalBlurFill, getFileUrl, skipNextGenerateRef, sideRestoredRef,
    isCalendarProduct, calendarTheme, setCalendarTheme, calendarType, setCalendarType, genzPalette, setGenzPalette,
    calendarCells, setCalendarCells, isBookProduct, bookPageCount, setBookPageCount, bookHiddenPagesRef, setBookHiddenPages,
    activeTemplateRef, setActiveTemplate, activeTemplateId: activeTemplate?.id ?? null, restoreFromParent, restoreFromCopies,
  });
  useEffect(() => { restoredFileIdsRef.current = fileIdByFileRef.current; }, [fileIdByFileRef]);

  usePhotoStore({
    orderId, surfaceStates, setSurfaceStates, fileIdByFileRef, fileSaveInFlightRef, sessionFilesRef, deletedFileIdsRef,
    setPersistDegraded, setStorageBlocked, restoredPhotos,
  });

  // A copy of each photo on our server, kept as it is added, where the browser
  // clears a frame's saved photos when it closes (lib/server-copy.ts), and
  // wherever the browser would not keep them at all.
  // Who keeps them, and the off switch, come from the backend (SERVER_PHOTO_COPIES
  // in /api/config); the narrow default stands until it has answered.
  const [serverCopyMode, setServerCopyMode] = useState<ServerCopyMode>('webkit');
  // Who may add curved text (CURVED_TEXT in /api/config): nobody until the backend says.
  const [curvedTextMode, setCurvedTextMode] = useState<CurvedTextMode>('off');
  const [ringWarning, setRingWarning] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void getRuntimeConfig(apiBase, getAuthHeaders()).then(cfg => {
      if (!alive) return;
      setServerCopyMode(parseServerCopyMode(cfg?.serverPhotoCopies));
      setCurvedTextMode(parseCurvedTextMode(cfg?.curvedText));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiBase]);
  useServerPhotoCopies({
    enabled: wantsServerCopies(serverCopyMode) || storageBlocked, off: serverCopyMode === 'off',
    orderId, apiBase, getAuthHeaders, surfaceStates,
    copiesRef: photoCopiesRef, restoredPhotos, onCopy: scheduleAutosave,
  });

  // Pre-submit guard (Phase 3): photos placed more than once (excluding
  // deliberate qty auto-fill duplicates, which useFileIntake records in
  // intentionalDupesRef). The rest of the guards are in useSubmitGuards. This
  // one stays here because it reads that ref during render, which React's
  // compiler lint rejects wherever hook rules aren't suppressed, and this
  // component suppresses them.
  const intentionalDupesRef = useRef(new Set<string>());
  const duplicateFills = useMemo(() => {
    const groups = sideCount(surfaceStates) > 1
      ? surfaceStates.map(s => ({ label: s.label || s.key, canvases: s.canvases }))
      : [{ canvases }];
    // eslint-disable-next-line react-hooks/refs -- the set is the qty auto-fill's record of repeats it chose, read here on purpose (see the note on intentionalDupesRef)
    return collectDuplicateFills(groups, intentionalDupesRef.current);
  }, [surfaceStates, canvases]);

  // ── Tab-close guard (Phase 3) ─────────────────────────────────────────────
  // Warn before unloading ONLY while work is genuinely in flight: an active
  // upload/submit/poll (isDownloading spans the whole window) or an
  // uncommitted auto-save write. Idle closes stay silent — auto-save + IDB
  // persistence already make those safe, and a permanent nag is hostile.
  // (window listener in an effect with cleanup — the sanctioned exception to
  // the no-direct-DOM rule.)
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (isDownloading || isSaving === 'saving') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDownloading, isSaving]);

  const { lowDpiFrames, emptySurfaces, lowDpiByCard } = useSubmitGuards({ layout, surfaceStates, canvases, isBookProduct });
  const { unprintableFor, unprintableByCard, unprintableTexts, removals: textRemovals } = useUnprintableText({
    surfaceStates, canvases, editingCanvas, setEditingCanvas, apiBase, getAuthHeaders,
  });

  useCalendarDefaults({
    isCalendarProduct, layout, normalizedLayoutState, apiBase, getAuthHeaders,
    setCalendarTheme, setCalendarType, setGenzPalette, setGenzPalettes, setCalendarHolidays,
  });

  const { generateCanvasesForLayout, buildFrame } = useCanvasGeneration({
    layout, files, isProcessing, setIsProcessing, setError, isCalendarProduct, setRenderProgress, canvasesRef, setCanvases,
    renderCanvas, apiBase, getAuthHeaders, globalFitModeRef, globalBlurFillRef, skipNextGenerateRef, surfaceStates,
    setSurfaceStates, fitModeUserToggledRef, globalFitMode, activeSurfaceKey, blurFillUserToggledRef, globalBlurFill,
    templateRef: activeTemplateRef,
  });

  // Put a template (or none) on the design: new cards start with it, and
  // every card already there gets its decoration now, keeping its photos and
  // the customer's own additions. Also the "Apply template to all cards"
  // action, with the template already in force. Thumbnails are redrawn here;
  // the autosave picks the change up like any other edit.
  const applyTemplate = async (template: LayoutTemplate | null) => {
    setActiveTemplate(template);
    activeTemplateRef.current = template;
    const surfaces = surfaceStatesRef.current;
    if (!surfaces.some(s => s.canvases.length > 0)) return;
    const next = await Promise.all(surfaces.map(async s => {
      if (s.canvases.length === 0) return s;
      const def = { ...normalizedLayoutState?._raw, ...s.def };
      const canvases = await Promise.all(
        applyTemplateToCards(s.canvases, template, s.key, surfaceGeometry(s.def)).map(async c => ({
          ...c, dataUrl: await renderCanvas(c, { thumbnail: true, layoutOverride: def }),
        })),
      );
      return { ...s, canvases };
    }));
    setSurfaceStates(next);
    const active = next.find(s => s.key === activeSurfaceKeyRef.current) ?? next[0];
    if (active) setCanvases(active.canvases);
  };

  // The layout's published templates (none for calendars and books yet) for
  // the way it opens: a template faces one way and is never turned, so the
  // server lists only those facing the way the layout is served (the
  // dashboard's ?orientation= here; the embed session's through the proxy).
  const { templates, templatesLoaded } = useLayoutTemplates({
    apiBase, getAuthHeaders, layoutName: layout?.name, enabled: !!layout && !isCalendarProduct && !isBookProduct,
    orientation: urlOrientation,
  });
  const totalCardCount = surfaceStates.reduce((n, s) => n + s.canvases.length, 0);
  // Picking a template is the first step: the picker opens by itself, once,
  // on a fresh design. Always on the dashboard; in the embed only when the
  // session asked for it (template_flow=1), so printo.in keeps the switch.
  // Not when a saved design came back (restore settles before this runs) or
  // the address already named a template.
  const askTemplateFirst = embedToken ? templateFlow : true;
  const templateFlowOpenedRef = useRef(false);
  const [templateStepReached, setTemplateStepReached] = useState(false);
  useEffect(() => {
    if (!askTemplateFirst || templateFlowOpenedRef.current || !templatesLoaded || !restoreSettled) return;
    templateFlowOpenedRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opens the picker once, guarded by templateFlowOpenedRef
    if (templates.length > 0 && !activeTemplate && totalCardCount === 0) setShowTemplatePicker(true);
    setTemplateStepReached(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askTemplateFirst, templatesLoaded, restoreSettled]);

  // A one-design product (ops tick "One design per order") starts on an empty
  // card, open in the canvas editor, once any template has been chosen.
  // A layout set to print in colour asks for the number before anything else (dashboard).
  const asksColours = layout?.vectorInk === 'colour' && !layout.vectorColours;
  const chooseColours = (colours: number) => {
    const sp = new URLSearchParams(window.location.search);
    sp.set('colours', String(colours));
    window.history.replaceState(null, '', `?${sp.toString()}`);
    setLayout((prev: any) => ({ ...prev, vectorColours: colours }));
  };
  const firstStepDone = !asksColours && (!askTemplateFirst || (templateStepReached && !showTemplatePicker));
  // Photos of an earlier order on their way back become the page's cards themselves.
  const photosComing = restoreProgress !== null;
  useBlankCards({
    layout, ready: restoreSettled && firstStepDone && !photosComing, canvases, setCanvases, surfaceStates, setSurfaceStates, activeSurfaceKey,
    template: activeTemplate, renderCanvas,
    hasPhotos: files.length > 0, look: { fitMode: globalFitMode, blur: globalBlurFill },
  });

  // The photo count the "X of Y photos" banner, repeat picker and pre-submit
  // notice measure against: the order quantity × the print areas on one piece
  // (the qty counts pieces; server twin: photo_quota), or for a calendar its own
  // pages × photo windows (the session's qty counts calendars bought), or for a
  // one-design product that design's print areas (the qty is copies of it).
  const areasPerPiece = layout?.frames?.length || 1;
  let photoQty: number | null = orderQty === null ? null : orderQty * areasPerPiece;
  if (isCalendarProduct) photoQty = layout?.calendarPhotoSlots ?? null;
  else if (layout?.vectorOutput) photoQty = null;
  else if (layout?.singleDesign) photoQty = areasPerPiece;

  // useFileIntake comes after useCardActions; an empty side's card asks it for a photo.
  const requestReplacePhotoRef = useRef<((canvasIdx: number, frameIdx: number, surfaceKey?: string | null) => void) | null>(null);
  const editorBackRef = useRef<(() => boolean) | null>(null);
  const refillStrayRepeatsRef = useRef<((cards: CanvasItem[]) => Promise<void>) | null>(null);
  const placePhotoOnCardRef = useRef<((canvasIdx: number, frameIdx: number, file: File) => Promise<void>) | null>(null);
  const {
    openEditor, closeEditor, handleQuickRotate, handleQuickToggleFit, handleQuickToggleBlur,
    handlePanStart, handlePanMove, handlePanEnd, handleCardClick, handleQuickDelete, confirmDelete, removeCards,
    handleDrop, handleDragOver, handleDragStart,
  } = useCardActions({
    layout, files, setFiles, canvases, setCanvases, surfaceStates, setSurfaceStates, activeSurfaceKey, setActiveSurfaceKey,
    normalizedLayoutState, activeCanvasIdx, setActiveCanvasIdx, setEditingCanvas, renderCanvas, generateCanvasesForLayout,
    repositionMode, swapSource, setSwapSource, deleteConfirm, setDeleteConfirm, orderQty: photoQty, setQtyUnder,
    dragOverIdx, setDragOverIdx, isProcessing, heicConverting, setHeicConverting, expandPdfPages, serverHeicConvert,
    setUnsupportedWarning, beforeOpenEditor: prepareOriginals, surfaceStatesRef, activeSurfaceKeyRef, templateRef: activeTemplateRef,
    editorBackRef: embedToken ? undefined : editorBackRef,
    setNotice: (text) => { setUploadWarning(text); setTimeout(() => setUploadWarning(null), 8000); },
    onEmptySide: (key) => requestReplacePhotoRef.current?.(0, 0, key),
    onStrayRepeats: async (left) => { await refillStrayRepeatsRef.current?.(left); },
    onPhotoForCard: async (canvasIdx, frameIdx, file) => { await placePhotoOnCardRef.current?.(canvasIdx, frameIdx, file); },
  });

  useOpenCanvasFirst({
    enabled: Boolean(layout?.singleDesign) && restoreSettled && firstStepDone,
    cards: canvases, hasPhotos: files.length > 0, photosComing, template: activeTemplate, surfaceKey: activeSurfaceKey, open: () => { void openEditor(0); },
  });

  // A design that came back (saved, or from an earlier order) can hold more
  // cards than are ordered now, and the server refuses those. Asked as it opens
  // and again at the submit; the quantity counts cards.
  const [tooManyCardsClosed, setTooManyCardsClosed] = useState(false);
  const photosArriving = [...(restoredPhotoStatus?.values() ?? [])].includes('arriving');
  const { matching, matchNow, canPickColour, pickColour, colourNotice, dismissColourNotice } = useColourLimit({
    limit: layout?.vectorColours, ready: restoreSettled && activeCanvasIdx === null && !photosComing && !photosArriving && !isDownloading,
    layout, surfaceStates, canvases, activeSurfaceKey, surfaceStatesRef, canvasesRef, setSurfaceStates, setCanvases,
    renderCanvas, getFileUrl, apiBase, getAuthHeaders, restoredPhotos,
    onChanged: () => { setShowEmbedDisclaimer(false); setShowDownloadModal(false); },
  });
  // What is ordered is what the customer has seen: a design the submit still had to change goes back to them.
  // The submit is read after the match, or it would send the cards as they were at the click.
  const submitsRef = useRef<Record<'zip' | 'order', () => Promise<void> | undefined>>(null);
  const submitMatched = async (kind: 'zip' | 'order') => {
    const match = await matchNow();
    if (match === 'failed') setError('Some pictures could not be prepared for print. Please try again, or remove them.');
    else if (match === 'same') await submitsRef.current?.[kind]();
  };
  const cardsAllowed = layout?.singleDesign ? 1 : layout?.vectorOutput ? null : orderQty;
  const hasTooManyCards = !!cardsAllowed && canvases.length > cardsAllowed && !isCalendarProduct && !isBookProduct
    && sideCount(surfaceStates) <= 1 && restoreSettled && !photosComing && !photosArriving && !isProcessing;
  const showTooManyCards = hasTooManyCards && activeCanvasIdx === null && (!tooManyCardsClosed || showEmbedDisclaimer || showDownloadModal);
  const closeTooManyCards = useCallback(() => { setTooManyCardsClosed(true); setShowEmbedDisclaimer(false); setShowDownloadModal(false); }, []);

  const {
    pendingOverFiles, setPendingOverFiles, overRoom, pendingRepick, setPendingRepick, replacePhotoInputRef,
    pendingTruncated, setPendingTruncated, showAutoFillPicker, setShowAutoFillPicker, pickerSelected, setPickerSelected,
    handleFileChange, requestReplacePhoto, handleReplaceFileSelected, handleRepickConfirm, handleFillWithPicked,
    handleOverConfirm, handleTruncatedDecision, handleBookOverflowDecision, processSelectedFiles, sidesNotice, dismissSidesNotice,
    placePhotoOnCard, refillStrayRepeats,
  } = useFileIntake({
    layout, files, setFiles, setCanvases, canvasesRef, surfaceStates, setSurfaceStates, surfaceStatesRef, activeSurfaceKey,
    normalizedLayoutState, isCalendarProduct, isBookProduct, bookPageCount, setBookPageCount, bookHiddenPages, setBookHiddenPages,
    bookHiddenPagesRef, bookOverflowDecidedRef, pendingBookOverflow, setPendingBookOverflow, orderQty: photoQty, qtyUnder, setQtyUnder,
    intentionalDupesRef, uploadInputRef, createdObjectURLs, fileUrlCache, generateCanvasesForLayout, skipNextGenerateRef,
    expandPdfPages, serverHeicConvert, setHeicConverting, setIsProcessing, setError, setColorWarning, setUploadWarning,
    setUnsupportedWarning, templateRef: activeTemplateRef, activeSurfaceKeyRef, buildFrame, renderCanvas, globalFitModeRef, setRenderProgress,
    restoredPhotoStatus,
  });
  useEffect(() => {
    requestReplacePhotoRef.current = requestReplacePhoto;
    placePhotoOnCardRef.current = placePhotoOnCard;
    refillStrayRepeatsRef.current = refillStrayRepeats;
  });

  // A multi-sided product draws every side's card, so the page has cards while
  // ANY side has one, not only the side last edited (removing that side's
  // photo, or choosing an empty side, used to blank the whole page).
  const multiSided = sideCount(surfaceStates) > 1;
  const pageCards = multiSided && canvases.length === 0
    ? (surfaceStates.find(s => s.canvases.length > 0)?.canvases ?? canvases)
    : canvases;
  // Products of one design: ticked by ops, or several sides (always so).
  const oneDesign = !layout?.vectorOutput && !isCalendarProduct && !isBookProduct && (Boolean(layout?.singleDesign) || multiSided);
  // Something is designed but no main image is on it: the submit stays off, so the page says why.
  const designed = multiSided ? surfaceStates.flatMap(s => s.canvases.map(card => ({ card, key: s.key }))) : canvases.map(card => ({ card, key: activeSurfaceKey }));
  const needsMainImage = oneDesign && files.length === 0 && !surfaceStates.some(s => s.files.length > 0)
    && designed.every(d => d.card.frames.every(isEmptyFrame)) && designed.some(d => !isUntouchedCard(d.card, activeTemplate, d.key));
  // The page's layout follows the active side one step after the side changes
  // (useActiveSurfaceLayout). The canvas editor waits for it: opened a step
  // early it took the previous side's size and kept that outline.
  const layoutOnActiveSide = surfaceStates.length <= 1 || !activeSurface?.def?.canvas || !normalizedLayoutState
    || layout?.canvas === activeSurface.def.canvas;

  const calendarCovers = useCalendarCovers({
    surfaceStates, setSurfaceStates, generateCanvasesForLayout, serverHeicConvert, setError, setUploadWarning,
  });

  // Restored photos with no design to put them back into go in as a pick does.
  useEffect(() => { placePhotosRef.current = (picked: File[]) => processSelectedFiles(picked); });

  const imposition = useImposition({ layout, surfaceStates, canvases, renderCanvas, setError, setRenderProgress });
  const { showImpositionModal, setShowImpositionModal, isImposing } = imposition;

  // ── Escape closes dialogs (Phase 4 a11y) ──────────────────────────────────
  // One document-level handler (effect + cleanup — the sanctioned no-DOM
  // exception) closes whichever dialog is open, so keyboard users aren't
  // trapped. The dialogs only manage focus (useModalA11y with onClose: null)
  // and leave Escape here, so one press closes one dialog: the top one. The
  // confirms are drawn above the print-sheet window, and it above the download
  // options. On the file-pick prompts it cancels the pick. The full editor
  // modal manages its own keys (Fabric uses Escape for text editing) and is not
  // included here. It sits after useImposition, whose state it reads.
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (asksColours) return;
      if (showTooManyCards) return closeTooManyCards();
      if (showAutoFillPicker) return setShowAutoFillPicker(false);
      if (pendingRepick) return setPendingRepick(null);
      if (deleteConfirm) return setDeleteConfirm(null);
      if (pendingOverFiles) return setPendingOverFiles(null);
      if (pendingTruncated) return setPendingTruncated(null);
      if (pendingBookOverflow) return setPendingBookOverflow(null);
      if (showImpositionModal) return setShowImpositionModal(false);
      if (showTemplatePicker) return setShowTemplatePicker(false);
      if (showDownloadModal) return setShowDownloadModal(false);
      if (showEmbedDisclaimer) return setShowEmbedDisclaimer(false);
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [asksColours, showTooManyCards, closeTooManyCards, showAutoFillPicker, pendingRepick, deleteConfirm, pendingOverFiles, pendingTruncated, pendingBookOverflow, setPendingBookOverflow, showImpositionModal, setShowImpositionModal, showDownloadModal, showEmbedDisclaimer, showTemplatePicker, setShowAutoFillPicker, setPendingRepick, setPendingOverFiles, setPendingTruncated]);

  // `files` mirrors only the ACTIVE surface, so on a multi-surface product it
  // under-reports the product-wide total (a 4-photo book read as "2"). Sum the
  // surfaces there; single-surface keeps reading `files` as before.
  const surfaceFileTotal = surfaceStates.reduce((acc, s) => acc + s.files.length, 0);
  // A calendar's cover photos are not part of its photo count.
  const monthSurfaceFileTotal = nonCoverSurfaces(surfaceStates).reduce((acc, s) => acc + s.files.length, 0);
  const totalUploadedCount = sideCount(surfaceStates) > 1
    ? surfaceFileTotal
    : (files.length > 0 && !isCoverKey(activeSurfaceKey) ? files.length : monthSurfaceFileTotal);

  // Ordered quantity as the upload box and pre-submit modals see it. They
  // compare against the LIVE placed count rather than the pick-time `qtyUnder`
  // banner state, which the customer can dismiss. 0 disables the notice: no qty
  // from the session or URL, or a multi-surface product — the same gate as
  // checkOrderQty.
  const qtyNeeded = photoQty !== null && sideCount(surfaceStates) <= 1 ? photoQty : 0;
  // A product of separate sides with a photo in every print area (books re-deal
  // their pages on a pick, so they never count as full).
  const allSidesFull = sideCount(surfaceStates) > 1 && !isBookProduct && everySideFull(surfaceStates);

  const {
    serverRenderLabel, includeUploads, setIncludeUploads, includeUploadsRef, disclaimerChecked, setDisclaimerChecked,
    submitted, setSubmitted, submittedJobId, setSubmittedJobId, executeBatchDownload, handleSubmitDesign,
  } = useServerRender({
    layout, layoutName, urlOrientation, embedToken, parentOrigin, apiBase, getAuthHeaders, orderId, surfaceStates, canvases, activeSurfaceKey,
    isCalendarProduct, calendarTheme, calendarType, genzPalette, calendarCells, isBookProduct, bookPageCount,
    qtyNeeded, totalUploadedCount, setIsDownloading, setShowDownloadModal, setRenderProgress, setError,
    buildEditorState, fileIdByFileRef, restoredPhotos, restoredPhotoStatus,
  });
  useEffect(() => { submitsRef.current = { zip: executeBatchDownload, order: handleSubmitDesign }; });

  // A one-month-a-page calendar draws each month's grid on its card (tap the
  // grid for the day editor, the photo for the photo editor); null keeps the
  // separate month tiles (the whole-year poster).
  const calendarThumb = useCalendarThumbColors(calendarTheme, genzPalette, genzPalettes);
  const openUploadPicker = useCallback(() => uploadInputRef.current?.click(), []);
  // The pages on their own: the date editor's preview shape and the month tiles read them, and
  // the config below holds a callback that reads a ref, which the compiler lint will not let a
  // render pass on to anything.
  const calendarPages = useMemo(
    () => (isCalendarProduct ? calendarCardPages(visibleCalendarMonths, layout?.calendarBlocks, layout?.calendarSurfaceOverrides, canvases.length) : null),
    [isCalendarProduct, visibleCalendarMonths, layout, canvases.length],
  );
  const calendarCardsConfig = useMemo<CalendarCardsConfig | null>(() => {
    if (!calendarPages) return null;
    return {
      pages: calendarPages,
      weekStart: layout?.weekStart === 'monday' ? 'monday' : 'sunday',
      cells: calendarCells,
      cellImages: calendarCellImagePreviews,
      holidays: printedHolidays,
      colors: calendarThumb.colors,
      dotCycle: calendarThumb.dotCycle,
      showMonthName: layout?.calendarShowMonthName ?? true,
      onOpenMonth: handleCalendarMonthTileClick,
      onAddPhotos: openUploadPicker,
    };
  }, [calendarPages, layout, calendarCells, calendarCellImagePreviews, printedHolidays, calendarThumb, handleCalendarMonthTileClick, openUploadPicker]);

  // The shape of the selected date's photo box, as the print fits it, for the date editor's preview.
  const selectedCellAspect = useMemo(() => {
    if (!selectedCalendarCell) return 1;
    return calendarCellAspect({
      block: calendarPages?.[selectedCalendarCell.surfaceIndex]?.block
        ?? layout?.calendarBlocks?.[selectedCalendarCell.surfaceIndex] ?? layout?.calendarBlocks?.[0],
      canvasWidthPx: layout?.canvas?.width,
      canvasHeightPx: layout?.canvas?.height,
      year: selectedCalendarCell.year,
      month: selectedCalendarCell.month,
      weekStart: layout?.weekStart === 'monday' ? 'monday' : 'sunday',
      heading: layout?.calendarShowMonthName ?? true,
    });
  }, [selectedCalendarCell, calendarPages, layout]);

  if (status === 'loading' && !embedToken) return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50">
      <Loader2 className="w-8 h-8 text-indigo-600 animate-spin" />
    </div>
  );
  if (layoutLoading) return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-slate-50">
      <Loader2 className="w-8 h-8 text-indigo-600 animate-spin" />
      <p className="text-[11px] font-bold text-slate-500 uppercase tracking-widest">Loading template…</p>
    </div>
  );
  if (!layout) return <div className="min-h-screen flex items-center justify-center bg-slate-50"><div className="text-center"><p className="text-slate-600 font-medium">{error ?? 'Layout not found.'}</p>{embedToken && <button type="button" onClick={() => window.parent.postMessage({ type: 'pe:back', orderID: orderId }, parentOrigin)} className="mt-4 min-h-[44px] px-6 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700">Back</button>}</div></div>;

  const shownQtyUnder = showEmbedDisclaimer || showDownloadModal || showImpositionModal || showTemplatePicker ? null : qtyUnder;

  return (
    <div className="min-h-screen bg-slate-50/50 flex flex-col">
      <GoogleFontLinks fonts={fontsLoaded} />
      <EditorBanners
        swapSource={swapSource} setSwapSource={setSwapSource}
        persistDegraded={persistDegraded} setPersistDegraded={setPersistDegraded}
        storageBlocked={storageBlocked} setStorageBlocked={setStorageBlocked}
        uploadWarning={uploadWarning} setUploadWarning={setUploadWarning}
        sidesNotice={sidesNotice} onDismissSidesNotice={dismissSidesNotice}
        colorWarning={colorWarning} setColorWarning={setColorWarning}
        unsupportedWarning={unsupportedWarning} setUnsupportedWarning={setUnsupportedWarning}
        qtyUnder={shownQtyUnder}
      />

      {/* ── Auto-fill picker modal ──────────────────────────────────────────── */}
      {showAutoFillPicker && qtyUnder && (
        <AutoFillPickerDialog
          qtyUnder={qtyUnder}
          files={files}
          getFileUrl={getFileUrl}
          pickerSelected={pickerSelected}
          setPickerSelected={setPickerSelected}
          onClose={() => setShowAutoFillPicker(false)}
          onConfirm={handleFillWithPicked}
        />
      )}

      {showTooManyCards && cardsAllowed && (
        <TooManyCardsDialog
          cards={canvases} allowed={cardsAllowed} oneDesign={Boolean(layout?.singleDesign)} photosPerCard={areasPerPiece}
          onKeep={kept => removeCards(new Set(canvases.flatMap((_, i) => (kept.has(i) ? [] : [i]))))}
          onClose={closeTooManyCards}
        />
      )}

      {/* ── Delete confirm modal ─────────────────────────────────────────────── */}
      {deleteConfirm && (
        <DeleteConfirmDialog onConfirm={confirmDelete} onCancel={() => setDeleteConfirm(null)} />
      )}

      {/* ── Re-pick confirm modal (Phase 3 — ask before discarding edits) ──── */}
      {pendingRepick && (
        <RepickConfirmDialog losingCount={pendingRepick.losingCount} onDecide={handleRepickConfirm} />
      )}

      {asksColours && <ColourCountDialog onPick={chooseColours} />}

      {showTemplatePicker && !asksColours && (
        <TemplatePickerDialog
          templates={templates} activeTemplate={activeTemplate} cardCount={totalCardCount}
          firstStep={askTemplateFirst && !activeTemplate && totalCardCount === 0}
          onPick={applyTemplate} onClose={() => setShowTemplatePicker(false)}
        />
      )}

      {/* Hidden input feeding the per-frame photo replace (Phase 3). */}
      <input
        ref={replacePhotoInputRef}
        type="file"
        accept={IMAGE_AND_PDF_ACCEPT_ATTR}
        className="hidden"
        aria-hidden
        onChange={e => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void handleReplaceFileSelected(file);
        }}
      />

      {/* The one "add photos" picker, mounted unconditionally. Both entry points
          open it through this ref: the empty-state drop zone and the "Add Photos"
          bar. It used to live INSIDE the bar, which only renders once a photo
          exists — so on an empty editor the ref was null and clicking the drop
          zone silently did nothing, leaving drag-and-drop as the only way in. */}
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        accept={IMAGE_AND_PDF_ACCEPT_ATTR}
        className="hidden"
        aria-hidden
        onChange={(e) => {
          // Clearing the value once the handler is done is what lets the SAME
          // photo be picked twice in a row — an unchanged value fires no change
          // event, so the second pick would look like a dead click. handleFileChange
          // copies e.target.files before its first await, so this can't race it.
          const el = e.target;
          void handleFileChange(e).finally(() => { el.value = ''; });
        }}
      />

      {/* ── Over-upload confirm modal ───────────────────────────────────────── */}
      {pendingOverFiles && overRoom !== null && (
        <OverQuantityDialog room orderQty={overRoom} selectedCount={pendingOverFiles.length} onDecide={handleOverConfirm} />
      )}
      {pendingOverFiles && overRoom === null && photoQty && (
        <OverQuantityDialog oneDesign={Boolean(layout?.singleDesign)} orderQty={photoQty} selectedCount={pendingOverFiles.length} onDecide={handleOverConfirm} />
      )}

      {pendingTruncated && (
        <TruncatedImagesDialog badFiles={pendingTruncated.bad} onDecide={handleTruncatedDecision} />
      )}

      {/* ── Book D3: more photos than pages — warn and offer to extend ───── */}
      {pendingBookOverflow && (
        <BookOverflowDialog overflow={pendingBookOverflow} pageCount={bookPageCount} onDecide={handleBookOverflowDecision} />
      )}

      <BookSpreadPreview
        showSpreadPreview={showSpreadPreview} setShowSpreadPreview={setShowSpreadPreview} bookSpreads={bookSpreads}
        bookCoverPreview={bookCoverPreview} bookBackCoverPreview={bookBackCoverPreview} bookSpineWidthMm={bookSpineWidthMm}
      />

      <ErrorBanner error={error} setError={setError} />
      {submitted && submittedJobId && (
        <EmbedSubmittedOverlay
          jobId={submittedJobId}
          apiBase={apiBase}
          getAuthHeaders={getAuthHeaders}
          onBackToEditor={() => { setSubmitted(false); setSubmittedJobId(null); }}
        />
      )}
      {submitted && !submittedJobId && (
        <div className="fixed inset-0 overflow-hidden overscroll-contain z-[300000] flex items-center justify-center bg-white/80 backdrop-blur-sm">
          <div className="text-center p-10">
            <CheckCircle2 className="w-14 h-14 text-emerald-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold text-slate-900">Design Submitted</h2>
          </div>
        </div>
      )}

      {/* overflow-x-clip, not overflow-x-hidden: setting only one axis to
          'hidden' makes the browser force the other axis to 'auto' (the
          CSS overflow spec's visible/auto pairing rule), silently turning
          `main` into a scroll container. Since `main` itself never actually
          scrolls (the window does), that container became the sticky
          toolbar's positioning reference instead of the viewport, so the
          toolbar below never pinned below the fixed dashboard header once
          scrolled — it just slid underneath it. `clip` clips the same
          horizontal bleed (the toolbar's own -mx-4/-mx-8) without pairing
          the Y axis into 'auto'. */}
      <main className="w-full px-4 md:px-8 pt-0 pb-6 md:pb-8 flex-1 overflow-x-clip">
        {/* [&>.fixed]:!mt-0: space-y would push the dialogs' fixed backdrops down, leaving the top of the page live. */}
        <div className="max-w-[1440px] mx-auto space-y-6 md:space-y-8 [&>.fixed]:!mt-0">
          <EditorToolbar
            setToolbarSentinel={setToolbarSentinel} isToolbarStuck={isToolbarStuck} toolbarHeight={toolbarHeight}
            setToolbarEl={setToolbarEl} headerHeight={headerHeight}
            embedToken={embedToken} orderId={orderId} parentOrigin={parentOrigin} layout={layout} layoutName={layoutName}
            files={files} surfaceStates={surfaceStates} qtyUnder={qtyUnder} qtyNeeded={qtyNeeded}
            totalUploadedCount={totalUploadedCount} allSidesFull={allSidesFull} uploadInputRef={uploadInputRef}
            globalFitMode={globalFitMode} setGlobalFitMode={setGlobalFitMode} fitModeUserToggledRef={fitModeUserToggledRef}
            globalBlurFill={globalBlurFill} setGlobalBlurFill={setGlobalBlurFill} blurFillUserToggledRef={blurFillUserToggledRef}
            templateCount={templates.length} activeTemplateName={activeTemplate?.displayName ?? null}
            onOpenTemplates={() => setShowTemplatePicker(true)}
            isProcessing={isProcessing} isDownloading={isDownloading} setDisclaimerChecked={setDisclaimerChecked}
            setShowEmbedDisclaimer={setShowEmbedDisclaimer} setShowDownloadModal={setShowDownloadModal}
          />

          <ProcessingOverlay
            isProcessing={isProcessing} isDownloading={isDownloading} isImposing={isImposing}
            renderProgress={renderProgress} serverRenderLabel={serverRenderLabel}
            heicConverting={heicConverting} matchingColours={matching} embedToken={embedToken}
          />

          <BookPageCount
            isBookProduct={isBookProduct} bookPageBounds={bookPageBounds} bookPageCount={bookPageCount}
            handleBookPageCountChange={handleBookPageCountChange} setShowSpreadPreview={setShowSpreadPreview}
          />

          <CalendarControls
            isCalendarProduct={isCalendarProduct} layout={layout}
            calendarTheme={calendarTheme} setCalendarTheme={setCalendarTheme} genzPalette={genzPalette} genzPalettes={genzPalettes}
            setGenzPalette={setGenzPalette} calendarType={calendarType} setCalendarType={setCalendarType} calendarCells={calendarCells}
          />

          {!layout?.vectorOutput && (!layout?.singleDesign || restorePending) && <EmptyState
            isProcessing={isProcessing} canvases={pageCards} restorePending={restorePending} restoreCount={restoreCount}
            layout={layout} dragOverIdx={dragOverIdx} setDragOverIdx={setDragOverIdx}
            uploadInputRef={uploadInputRef} handleFileChange={handleFileChange}
            activeTemplateName={activeTemplate?.displayName ?? null}
          />}

          <RestoreNotice notice={restoreNotice} progress={restoreProgress} onDismiss={dismissRestoreNotice} />

          <QtyUnderBanner qtyUnder={shownQtyUnder} setQtyUnder={setQtyUnder} setShowAutoFillPicker={setShowAutoFillPicker} setPickerSelected={setPickerSelected} uploadInputRef={uploadInputRef} />

          {canPickColour && <DesignColour disabled={matching || isDownloading} onPick={pickColour} />}

          {colourNotice && (
            <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">
              <span>{colourNotice}</span>
              <button onClick={dismissColourNotice} aria-label="Dismiss" className="p-1 rounded-lg hover:bg-amber-100 shrink-0"><X className="w-4 h-4" /></button>
            </div>
          )}

          {needsMainImage && (
            <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm font-semibold text-amber-800">
              Add your image to continue. Open your design and choose &ldquo;Upload your image&rdquo;.
            </p>
          )}

          {calendarCovers.front && (
            <CalendarCoverCard
              surface={calendarCovers.front} busy={calendarCovers.busyCover === 'cover_front'}
              onAddPhotos={calendarCovers.addCoverPhotos} onEdit={openEditor}
            />
          )}

          <CanvasGrid
            canvases={pageCards} surfaceStates={surfaceStates} layout={layout} template={activeTemplate} activeSurfaceKey={activeSurfaceKey} vector={Boolean(layout?.vectorOutput)}
            dragOverIdx={dragOverIdx} setDragOverIdx={setDragOverIdx} repositionMode={repositionMode}
            handleDragStart={handleDragStart} handleDragOver={handleDragOver} handleDrop={handleDrop}
            openEditor={openEditor} handleCardClick={handleCardClick}
            handlePanStart={handlePanStart} handlePanMove={handlePanMove} handlePanEnd={handlePanEnd}
            requestReplacePhoto={requestReplacePhoto} lowDpiByCard={lowDpiByCard} unprintableByCard={unprintableByCard}
            handleQuickRotate={handleQuickRotate} handleQuickToggleFit={handleQuickToggleFit} handleQuickToggleBlur={handleQuickToggleBlur}
            swapSource={swapSource} setSwapSource={setSwapSource} handleQuickDelete={handleQuickDelete}
            restoredPhotoStatus={restoredPhotoStatus} retryRestoredPhotos={retryRestoredPhotos} openingCard={openingCard}
            calendar={calendarCardsConfig}
          />

          {calendarCovers.back && (
            <CalendarCoverCard
              surface={calendarCovers.back} busy={calendarCovers.busyCover === 'cover_back'}
              onAddPhotos={calendarCovers.addCoverPhotos} onEdit={openEditor}
            />
          )}

          <CalendarSection
            isCalendarProduct={isCalendarProduct} showMonthTiles={!calendarPages} layout={layout}
            calendarTheme={calendarTheme} setCalendarTheme={setCalendarTheme} genzPalette={genzPalette} genzPalettes={genzPalettes}
            setGenzPalette={setGenzPalette} calendarType={calendarType} setCalendarType={setCalendarType}
            handleCalendarMonthTileClick={handleCalendarMonthTileClick} calendarCells={calendarCells} printedHolidays={printedHolidays}
            selectedCalendarCell={selectedCalendarCell} setSelectedCalendarCell={setSelectedCalendarCell}
            calendarCellEntries={calendarCellEntries} updateCellEntries={updateCellEntries}
            calendarCellImagePreviews={calendarCellImagePreviews} setCalendarCellImagePreviews={setCalendarCellImagePreviews}
            calendarImageUploading={calendarImageUploading} calendarCellFileInputRef={calendarCellFileInputRef}
            handleCellImageFileSelected={handleCellImageFileSelected}
            visibleCalendarMonths={visibleCalendarMonths} selectCalendarDate={selectCalendarDate}
            selectedCellAspect={selectedCellAspect}
            cellPhotoDialogIso={cellPhotoDialogIso} setCellPhotoDialogIso={setCellPhotoDialogIso}
          />

          {/* Dashboard: combined disclaimer + download options modal */}
          {showDownloadModal && !showTooManyCards && (
            <DownloadOptionsDialog
              disclaimerChecked={disclaimerChecked}
              onDisclaimerChange={setDisclaimerChecked}
              includeUploads={includeUploads}
              onIncludeUploadsChange={(checked) => { setIncludeUploads(checked); includeUploadsRef.current = checked; }}
              lowDpiFrames={lowDpiFrames}
              emptySurfaces={emptySurfaces}
              duplicateFills={duplicateFills}
              unprintableTexts={unprintableTexts}
              totalUploadedCount={totalUploadedCount}
              qtyNeeded={qtyNeeded}
              onClose={() => setShowDownloadModal(false)}
              onDownloadZip={() => { setShowDownloadModal(false); return submitMatched('zip'); }}
              onImposition={layout?.vectorOutput ? undefined : () => { setShowDownloadModal(false); setShowImpositionModal(true); }}
            />
          )}

          {/* Embed: disclaimer-only modal before Save & Continue */}
          {showEmbedDisclaimer && !showTooManyCards && (
            <EmbedDisclaimerDialog
              disclaimerChecked={disclaimerChecked}
              onDisclaimerChange={setDisclaimerChecked}
              lowDpiFrames={lowDpiFrames}
              emptySurfaces={emptySurfaces}
              duplicateFills={duplicateFills}
              unprintableTexts={unprintableTexts}
              totalUploadedCount={totalUploadedCount}
              qtyNeeded={qtyNeeded}
              onClose={() => setShowEmbedDisclaimer(false)}
              onProceed={() => { setShowEmbedDisclaimer(false); void submitMatched('order'); }}
            />
          )}

          {showImpositionModal && (
            <ImpositionModal imposition={imposition} />
          )}
        </div>
      </main>

      {activeCanvasIdx !== null && editingCanvas && layoutOnActiveSide && (
        <CanvasEditorModal
          key={`modal-${activeSurfaceKey}-${activeCanvasIdx}`}
          activeCanvasIdx={activeCanvasIdx}
          editingCanvas={editingCanvas}
          canvases={canvases}
          surfaceStates={surfaceStates}
          activeSurfaceKey={activeSurfaceKey}
          layout={layout}
          globalFitMode={globalFitMode}
          selectedFonts={selectedFonts}
          fontLanguages={fontLanguages}
          apiBase={apiBase}
          getAuthHeaders={getAuthHeaders}
          setEditingCanvas={setEditingCanvas}
          setCanvases={setCanvases}
          setFiles={setFiles}
          setError={setError}
          onClose={closeEditor}
          backRef={embedToken ? undefined : editorBackRef}
          onOpenCanvas={(idx, key) => { void openEditor(idx, key, true); }}
          placeMainPhoto={oneDesign ? (file, slot, fitMode) => buildFrame(layout, file, slot, fitMode) : undefined}
          getFileUrl={getEditFileUrl}
          loadGoogleFont={loadGoogleFont}
          skipNextGenerateRef={skipNextGenerateRef}
          expandPdfPages={expandPdfPages}
          serverHeicConvert={serverHeicConvert}
          unprintableFor={unprintableFor}
          textRemovals={textRemovals}
          curvedTextMode={curvedTextMode}
          onWarn={setRingWarning}
        />
      )}
      <ToastStack placement="center">
        <Toast message={ringWarning} tone="warning" duration={10000} onDismiss={() => setRingWarning(null)} />
      </ToastStack>
      {pdfPickerElement}
    </div>
  );
}
