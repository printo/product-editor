'use client';

import { withOnePrintArea } from '@/lib/split-canvas';
import { isCoverKey } from '@/lib/calendar-covers';
import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import {
  saveFile, deleteFile, getFilesForOrder, lastOrderFilesReadout, pruneStaleOrders, pruneUnreferencedFiles,
  FileStoreQuotaError, getPersistenceMode,
} from '@/lib/file-store';
import type { BookLayoutLike } from '@/lib/book-layout';
import type { NormalizedLayout } from '@/lib/layout-utils';
import type { CalendarTheme, CalendarType } from '@/types/calendar';
import { reportMissingPhotos } from '@/lib/missing-photos-report';
import { parsePhotoCopies, serializePhotoCopies, type ServerCopy } from '@/lib/server-copy';
import { reconcilePageCount } from './book-pages';
import { MAX_SKELETON_CARDS, ORPHAN_FILE_MIN_AGE_MS, readCardCountHint, writeCardCountHint } from './editor-utils';
import { renderCanvas as renderCanvasCore } from './fabric-renderer';
import { collectFileIds, unreferencedFileIds } from './file-refs';
import { isEmptyFrame, withoutUntouchedCards } from './blank-design';
import { photosOnCards } from './card-photos';
import { markFilesOnCards } from './files-on-cards';
import { sideFilesFor } from './side-cards';
import type { RestoredPhotos } from './restored-photos';
import type { CanvasItem, FitMode, SurfaceState } from './types';
import { isLayoutTemplate, toSavedTemplate, type LayoutTemplate, type SavedTemplate } from './layout-template';

type Setter<T> = Dispatch<SetStateAction<T>>;
type Ref<T> = MutableRefObject<T>;
/** What our own restore found, handed to the embedding-page restore. */
export interface OwnRestore {
  /** A saved design of this order was applied and has at least one card. */
  hasCards: boolean;
  /** Photos that design names which this browser does not hold and our server
   *  holds no copy of. */
  missingFileIds: string[];
  /** Photos that design names which this browser does not hold but our server
   *  holds a copy of (server-copy.ts). */
  copies: Map<string, ServerCopy>;
  /** The order reference the saved design was restored from, if any. */
  restoredFrom: string | null;
  /** Put a design on screen (the embedding page's copy) exactly as our own
   *  saved one is, with no photos yet. False when it does not fit this layout. */
  applyDesign: (editorState: Record<string, any>, restoredFrom: string) => boolean;
  /** Note on the design that it now holds what was restored from that order
   *  (used when only the photos came back and were placed again). */
  markRestored: (restoredFrom: string) => void;
}

/** The id a photo goes by in the saved design, when the caller knows one. */
export type FileIdOf = (file: File) => string | undefined;

/** Saving and bringing back the customer's design: the one debounced
 *  autosave writer and its three triggers, the restore that runs once the
 *  layout is ready (photos come back from the browser's IndexedDB store), the
 *  restore placeholders, and the bookkeeping of which stored photos this tab
 *  may delete. Autosave never writes before the restore has landed. */
export function useAutosaveAndRestore({
  layout, layoutLoading, layoutName, orderId, apiBase, getAuthHeaders, normalizedLayoutState,
  canvases, setCanvases, setFiles, surfaceStatesRef, setSurfaceStates, activeSurfaceKey, activeSurfaceKeyRef, setActiveSurfaceKey,
  frontCoverCanvases, backCoverCanvases, surfaceStates,
  setGlobalFitMode, setGlobalBlurFill, getFileUrl, skipNextGenerateRef, sideRestoredRef,
  isCalendarProduct, calendarTheme, setCalendarTheme, calendarType, setCalendarType, genzPalette, setGenzPalette,
  calendarCells, setCalendarCells, isBookProduct, bookPageCount, setBookPageCount, bookHiddenPagesRef, setBookHiddenPages,
  activeTemplateRef, setActiveTemplate, activeTemplateId = null, restoreFromParent, restoreFromCopies,
}: {
  layout: any;
  layoutLoading: boolean;
  layoutName: string;
  orderId: string;
  apiBase: string;
  getAuthHeaders: () => Record<string, string>;
  normalizedLayoutState: NormalizedLayout | null;
  canvases: CanvasItem[];
  setCanvases: Setter<CanvasItem[]>;
  setFiles: Setter<File[]>;
  surfaceStatesRef: Ref<SurfaceState[]>;
  /** A calendar's cover sheets' cards; a change saves the design (see the cover trigger). */
  frontCoverCanvases?: CanvasItem[];
  backCoverCanvases?: CanvasItem[];
  /** Every side, so a change to a side other than the page's own is saved too. */
  surfaceStates?: SurfaceState[];
  setSurfaceStates: Setter<SurfaceState[]>;
  activeSurfaceKey: string;
  activeSurfaceKeyRef: Ref<string>;
  setActiveSurfaceKey: Setter<string>;
  setGlobalFitMode: Setter<FitMode>;
  setGlobalBlurFill: Setter<boolean>;
  getFileUrl: (file: File) => string;
  skipNextGenerateRef: Ref<boolean>;
  /** Set to the side's key when the restore opens a side other than the one the
   *  page started on, so the page's side switch (which loads a stored side into
   *  the working state) does not run for that one switch. */
  sideRestoredRef?: Ref<string | null>;
  isCalendarProduct: boolean;
  calendarTheme: CalendarTheme;
  setCalendarTheme: Setter<CalendarTheme>;
  calendarType: CalendarType;
  setCalendarType: Setter<CalendarType>;
  genzPalette: string | undefined;
  setGenzPalette: Setter<string | undefined>;
  calendarCells: Record<string, any[]>;
  setCalendarCells: Setter<Record<string, any[]>>;
  isBookProduct: boolean;
  bookPageCount: number;
  setBookPageCount: Setter<number>;
  bookHiddenPagesRef: Ref<Record<string, SurfaceState>>;
  setBookHiddenPages: Setter<Record<string, SurfaceState>>;
  /** The layout template in force, saved with the design (template.ts) so a
   *  refresh keeps decorating new cards; a restored design's template wins
   *  over one named on the address. */
  activeTemplateRef?: Ref<SavedTemplate | LayoutTemplate | null>;
  /** The id of the template in force, as state: a pick with no cards yet
   *  changes nothing else the autosave watches, so it is a trigger of its own. */
  activeTemplateId?: string | null;
  setActiveTemplate?: Setter<LayoutTemplate | null>;
  /** Runs after our own restore, before autosave is allowed: asks the page
   *  that embeds the editor for an earlier order's design (useParentRestore).
   *  Absent outside the embed. */
  restoreFromParent?: (own: OwnRestore) => Promise<void>;
  /** Brings back photos this browser lost from the copies our server holds
   *  (useParentRestore). Runs before the embedding page is asked for anything,
   *  and does not wait for the photos. */
  restoreFromCopies?: (copies: Map<string, ServerCopy>) => void;
}) {
  // ── Restore placeholders ────────────────────────────────────────────────
  // `order_id` is written into the URL on first mount, so its presence at
  // startup means this is a revisit and a restore may be inbound. Knowing that
  // synchronously — before any fetch — lets the grid show skeletons instead of
  // the "No images selected" empty state, which otherwise claims the customer's
  // design is gone for the ~2s the restore takes. Cleared on every exit path of
  // the restore effect, including the 404 "nothing saved" case.
  const [restorePending, setRestorePending] = useState<boolean>(
    () => {
      if (typeof window === 'undefined') return false;
      const sp = new URLSearchParams(window.location.search);
      return sp.has('order_id') || sp.has('restore_order_id');
    }
  );
  // The autosave gate — deliberately NOT restorePending. That one only starts
  // true when `order_id` is already in the URL, and the embed iframe URL never
  // carries it (the id is adopted from the session after mount), so in the
  // customer flow it started false and autosave could PUT pre-restore state
  // over a saved design. This starts false for everyone and flips once, in the
  // restore effect's `finally`. The ref mirrors it for the debounced writer.
  const [restoreSettled, setRestoreSettled] = useState(false);
  const restoreSettledRef = useRef(false);
  // Card count from the last visit, so the placeholder count is right on the
  // first paint rather than snapping when the payload lands. Purely cosmetic —
  // any failure just falls back to a default.
  const [restoreCount, setRestoreCount] = useState<number>(() => readCardCountHint());

  const [isSaving, setIsSaving] = useState<'idle' | 'saving' | 'saved'>('idle');

  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Tracks the 3-second "saved → idle" indicator reset so it can be cancelled
  // on unmount and won't call setState on a dead component.
  const saveIdleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Cancel pending save / idle-reset timers on unmount so they don't call
  // setState on an unmounted component. (This was part of the page's unmount
  // cleanup, which still revokes the photo URLs.)
  useEffect(() => () => {
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    if (saveIdleTimeoutRef.current) clearTimeout(saveIdleTimeoutRef.current);
  }, []);

  // Track whether we've attempted a restore on this page-load already.
  const restoredRef = useRef(false);
  // Set to true during restore so the resulting state-update doesn't trigger
  // a redundant auto-save of data we just loaded from the server.
  const isRestoringRef = useRef(false);

  /**
   * Strip un-serialisable File objects from a canvas item so it can be
   * stored as JSON.  The dataUrl is kept so the preview is still visible
   * after restore even though the original File is gone.
   */
  const serializeCanvasState = useCallback((items: CanvasItem[], fileIdOf?: FileIdOf) =>
    items.map(c => ({
      ...c,
      dataUrl: null, // strip base64 preview to reduce payload size — regenerate on restore
      frames: c.frames.map(f => ({
        ...f,
        originalFile: null,
        ...(fileIdOf && f.originalFile ? { fileId: fileIdOf(f.originalFile) ?? f.fileId } : {}),
      })),
      overlays: c.overlays.map(o => ({
        ...o,
        originalFile: undefined,
        ...(fileIdOf && o.type === 'image' && o.originalFile ? { fileId: fileIdOf(o.originalFile) ?? o.fileId } : {}),
      })),
    }))
    , []);

  // ── Stored-photo bookkeeping (file-store.ts) ─────────────────────────────
  // The persist effect patches fileIds into surfaceStates only, and the
  // canvases → surfaceStates sync copies the active surface's canvases (which
  // never got them) back over it on the next edit. Keyed by File, the same
  // photo gets its existing id back instead of being stored again — once per
  // edit before this, and once per frame for a qty auto-fill.
  const fileIdByFileRef = useRef(new WeakMap<File, string>());
  const fileSaveInFlightRef = useRef(new WeakMap<File, Promise<string>>());
  // Records this tab saved or restored: the only ones it may delete. Another
  // tab's records are invisible to it and so never deleted from here.
  const sessionFilesRef = useRef(new Map<string, File>());
  // A photo brought back after its record was deleted (modal undo) still
  // carries the old id; the persist effect stores it again.
  const deletedFileIdsRef = useRef(new Set<string>());

  /** Delete the records this tab owns that neither the design just saved nor
   *  the current state uses. Runs after a successful autosave, so the server's
   *  copy of the design never names a deleted photo. */
  const reclaimUnusedFiles = useCallback((savedState: unknown) => {
    const idOfFile = (b: Blob) => (b instanceof File ? fileIdByFileRef.current.get(b) : undefined);
    const unused = unreferencedFileIds(
      sessionFilesRef.current.keys(),
      [savedState, surfaceStatesRef.current, bookHiddenPagesRef.current],
      idOfFile,
    );
    for (const id of unused) {
      const file = sessionFilesRef.current.get(id);
      sessionFilesRef.current.delete(id);
      if (file && fileIdByFileRef.current.get(file) === id) fileIdByFileRef.current.delete(file);
      deletedFileIdsRef.current.add(id);
      void deleteFile(id);
    }
  }, [bookHiddenPagesRef, surfaceStatesRef]);

  // ── Auto-save: one debounced writer, three triggers ──────────────────────
  // The triggers below (active surface's canvases, calendar choices, book page
  // count) all go through scheduleAutosave, so they share one timer, one
  // payload and one restore guard. Don't add a trigger that PUTs canvas-state
  // any other way: the calendar and book triggers used to carry their own copy
  // of the save with no restore guard, and a layout-load default (ops theme
  // preset, template page count) fired it mid-restore, overwriting the saved
  // design with pre-restore state.
  //
  // Calendar/book values are read when the timer FIRES rather than when it was
  // armed, so whichever trigger re-armed it last can't write another's state as
  // of an older render.
  const autosaveProductRef = useRef({
    isCalendarProduct, isBookProduct, calendarTheme, calendarType, genzPalette, calendarCells, bookPageCount,
  });
  useEffect(() => {
    autosaveProductRef.current = {
      isCalendarProduct, isBookProduct, calendarTheme, calendarType, genzPalette, calendarCells, bookPageCount,
    };
  }, [isCalendarProduct, isBookProduct, calendarTheme, calendarType, genzPalette, calendarCells, bookPageCount]);

  // The order reference this design was restored from (the embedding page's
  // copy). Saved with the design so a refresh knows the restore already
  // happened, even after the customer has deleted every card.
  const restoredFromRef = useRef<string | null>(null);

  // The photos our server holds a copy of, by the id each goes by in the
  // design (useServerPhotoCopies fills it, the restore seeds it). The autosave
  // writes it into the design as `photoCopies` so a device whose store was
  // cleared can still show them.
  const photoCopiesRef = useRef(new Map<string, ServerCopy>());

  /** The design as the editor holds it right now, in the shape the server
   *  stores as `editor_state`. The autosave sends it as it is. The submit
   *  passes `fileIdOf`, so every photo in the snapshot carries the id the
   *  restore manifest lists it under, even one whose id had not reached the
   *  design yet. Values are read from refs, so a caller gets the latest state
   *  whenever it calls. `withCopies` adds the server copies of the photos
   *  (`photoCopies`): the autosave wants them, the submit's manifest does not. */
  const buildEditorState = useCallback((fileIdOf?: FileIdOf, withCopies = false): Record<string, any> => {
    const product = autosaveProductRef.current;
    // Read from refs so a debounced caller always uses the latest surface
    // data, even if other surfaces were updated while it waited.
    const latestSurfaces = surfaceStatesRef.current;
    const latestActiveKey = activeSurfaceKeyRef.current;

    // The backend stores `editor_state` as an opaque JSON blob.
    const editorState: Record<string, any> = {
      surfaces: latestSurfaces.map(s => ({
        key: s.key,
        canvases: serializeCanvasState(s.canvases, fileIdOf),
        globalFitMode: s.globalFitMode,
      })),
      activeSurfaceKey: latestActiveKey,
      layoutName,
      template: activeTemplateRef?.current ? toSavedTemplate(activeTemplateRef.current) : null,
      ...(restoredFromRef.current ? { restoredFrom: restoredFromRef.current } : {}),
    };
    // Calendar products persist the customer's theme/type/palette/cell
    // choices so they survive page refresh (PRD §10.3 / audit fix #1).
    if (product.isCalendarProduct) {
      editorState.calendarState = {
        themePreset: product.calendarTheme,
        calendarType: product.calendarType,
        genzPalette: product.genzPalette,
        cells: product.calendarCells,
      };
    }
    // Book products persist the customer's page count AND the pages held
    // out of range by a shrink (BOOK_LAYOUT_PRD.md R1) — a NEW top-level
    // key, not appended into `surfaces`, so it can never be mistaken for
    // an active page by `_extract_canvases_meta`/`_extract_book_state`
    // (which only look at `canvases`) even though editor_state is never
    // read by the render path anyway (render_state is submit-time only).
    if (product.isBookProduct) {
      editorState.bookState = {
        pageCount: product.bookPageCount,
        hiddenSurfaces: Object.entries(bookHiddenPagesRef.current).map(([key, s]) => ({
          key,
          canvases: serializeCanvasState(s.canvases, fileIdOf),
          globalFitMode: s.globalFitMode,
        })),
      };
    }
    // Only the autosave names the copies: the restore manifest travels to the
    // embedding company, which has no use for ids of uploads that are gone
    // within days.
    if (withCopies && photoCopiesRef.current.size) {
      const copies = serializePhotoCopies(photoCopiesRef.current, collectFileIds(editorState));
      if (Object.keys(copies).length) editorState.photoCopies = copies;
    }
    return editorState;
  }, [layoutName, serializeCanvasState, bookHiddenPagesRef, surfaceStatesRef, activeSurfaceKeyRef, activeTemplateRef]);

  const scheduleAutosave = useCallback(() => {
    // Never write while a restore is still in flight. State is empty on mount
    // and an empty save is deliberately allowed (see "delete all" below), so a
    // canvas-state GET slower than the 2 s debounce would otherwise lose the
    // race and PUT an empty design over the customer's saved one — silently.
    // Production responses are ~400 ms, but this app is used mostly on phones
    // and tablets where a >2 s response is ordinary.
    if (!restoreSettledRef.current) return;

    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    setIsSaving('saving');

    saveTimeoutRef.current = setTimeout(async () => {
      try {
        // Built when the timer FIRES, from refs: see buildEditorState. A photo
        // whose id has not been written into its frame yet is saved under the
        // id it is already known by, so the saved design never names a photo
        // by its file name alone.
        const editorState = buildEditorState(file => fileIdByFileRef.current.get(file), true);

        const res = await fetch(`${apiBase}/canvas-state/${orderId}/`, {
          method: 'PUT',
          headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            layout_name: layoutName,   // required by backend
            editor_state: editorState,
          }),
        });

        if (res.ok) {
          setIsSaving('saved');
          // Reset indicator to idle after 3 s; tracked so unmount can cancel it.
          if (saveIdleTimeoutRef.current) clearTimeout(saveIdleTimeoutRef.current);
          saveIdleTimeoutRef.current = setTimeout(() => setIsSaving('idle'), 3000);
          reclaimUnusedFiles(editorState);
        } else {
          setIsSaving('idle');
        }
      } catch {
        setIsSaving('idle');
      }
    }, 2000);
  }, [apiBase, orderId, layoutName, getAuthHeaders, buildEditorState, reclaimUnusedFiles]);

  const cancelAutosave = useCallback(() => {
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
  }, []);

  // Trigger: the active surface's canvases, and the restore settling.
  useEffect(() => {
    // Don't save before the layout is known or before the orderId is set.
    if (!orderId || !layout) return;
    // Checked here as well as in scheduleAutosave so the restore-suppression
    // flag below is never consumed before the restore has landed.
    // `restoreSettled` must stay in the deps: work done while the restore was
    // in flight is saved by the re-run it triggers.
    if (!restoreSettled) return;
    // Skip the first save that fires as a side-effect of restoring state —
    // we'd just be writing back the exact data we loaded from the server.
    if (isRestoringRef.current) { isRestoringRef.current = false; return; }
    // Allow saving even when canvases is empty — this covers the "delete all"
    // case so that a refresh after clearing doesn't restore the old design.
    scheduleAutosave();
    return cancelAutosave;
    // surfaceStates/activeSurfaceKey are intentionally read via refs so this
    // effect only re-runs when the active surface's canvases actually change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvases, orderId, layout, restoreSettled]);

  // Trigger: calendar choices. Theme / type / palette / cell edits never touch
  // `canvases`, so without this they would never auto-save.
  useEffect(() => {
    if (!isCalendarProduct || !orderId || !layout) return;
    scheduleAutosave();
    return cancelAutosave;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarTheme, calendarType, genzPalette, calendarCells]);

  // Trigger: a calendar's cover sheets. Their photos live beside the month
  // surface, so an edit there never touches `canvases`; the writer reads them
  // from surfaceStatesRef like everything else.
  useEffect(() => {
    if (!orderId || !layout || !restoreSettled) return;
    if (!frontCoverCanvases && !backCoverCanvases) return;
    scheduleAutosave();
    return cancelAutosave;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frontCoverCanvases, backCoverCanvases]);

  // Trigger: a side other than the page's own. A product of separate sides
  // fills a side's photo without making it the page's side (Add Photos into
  // the empty sides, or the picker opened by tapping an empty side), so that
  // never touches `canvases`; without this it stayed unsaved until the next
  // edit of the page's side. No cleanup: a re-run that saves nothing must not
  // cancel a save another trigger has scheduled.
  const sideCanvasesRef = useRef<CanvasItem[][] | null>(null);
  useEffect(() => {
    if (!surfaceStates || surfaceStates.length < 2) return;
    const now = surfaceStates.map(s => s.canvases);
    const before = sideCanvasesRef.current;
    sideCanvasesRef.current = now;
    if (!before || !orderId || !layout || !restoreSettled || isRestoringRef.current) return;
    const activeKey = activeSurfaceKeyRef.current;
    const changed = now.length !== before.length
      || surfaceStates.some((s, i) => s.key !== activeKey && now[i] !== before[i]);
    if (changed) scheduleAutosave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceStates]);

  // Trigger: the template choice. Picking one before any photo (the picker
  // is the first step on a fresh design) touches no canvas, so without this
  // a reload before the first photo would ask again. The writer reads the
  // template via ref; the restore's own set is gated by restoreSettled.
  useEffect(() => {
    if (!orderId || !layout) return;
    scheduleAutosave();
    return cancelAutosave;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTemplateId]);

  // Trigger: book page count. A pure count change (no photo edits) doesn't
  // touch `canvases` either. bookHiddenPages changes together with the count,
  // so it needs no trigger of its own — the writer reads it via ref.
  useEffect(() => {
    if (!isBookProduct || !orderId || !layout) return;
    scheduleAutosave();
    return cancelAutosave;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookPageCount]);

  // ── Regenerate canvas previews (autosave-payload-bloat fix) ──────────────
  // After restore, regenerate base64 previews that were stripped to reduce
  // autosave payload. Runs asynchronously in the background — previews appear
  // as they're ready, never blocking canvas state update.
  const regenerateCanvasPreviews = useCallback(async (canvasesToRender: CanvasItem[], layoutToDrawOn: any = layout) => {
    if (!layoutToDrawOn) return canvasesToRender;

    try {
      const withPreviews = await Promise.all(
        canvasesToRender.map(async (c) => {
          // If dataUrl already exists, skip regeneration
          if (c.dataUrl) return c;
          try {
            const newDataUrl = await renderCanvasCore(c, layoutToDrawOn, getFileUrl, { thumbnail: true });
            return { ...c, dataUrl: newDataUrl };
          } catch {
            // On render error, keep the canvas as-is (dataUrl remains null)
            return c;
          }
        }),
      );
      return withPreviews;
    } catch {
      return canvasesToRender;
    }
  }, [layout, getFileUrl]);

  // ── Auto-restore: run once after layout is ready ──────────────────────────
  useEffect(() => {
    if (!orderId || !layout || layoutLoading || restoredRef.current) return;
    restoredRef.current = true;

    (async () => {
      // Put a saved design on screen: ours (photos from this browser's store)
      // or the embedding page's copy (no photos yet; useParentRestore brings
      // them in). False when it belongs to another layout or holds nothing.
      const applyDesign = (editorState: Record<string, any>, fileMap: Map<string, File>): boolean => {
        if (!editorState?.surfaces?.length) return false;
        const savedLayoutName: string | undefined = editorState.layoutName;
        // Don't restore if it belongs to a different layout template.
        if (savedLayoutName && savedLayoutName !== layoutName) return false;

        const savedSurfaces: Array<{
          key: string;
          canvases: CanvasItem[];
          globalFitMode: FitMode;
        }> = editorState.surfaces;

          // NOTE: the auto-save suppression flag is deliberately NOT set here.
          // It used to be, which meant a payload that restored nothing (an active
          // surface with zero canvases) still armed it — and the flag then
          // swallowed the customer's next genuine save. It is set below, only on
          // the path that actually applies state.

          // Remove any stale ?canvas= param from a previous session so the modal
          // doesn't auto-open on top of the freshly-restored state.
          const sp = new URLSearchParams(window.location.search);
          if (sp.has('canvas')) {
            sp.delete('canvas');
            window.history.replaceState(null, '', sp.toString() ? `?${sp.toString()}` : window.location.pathname);
          }

          // Hydrate Files from IndexedDB (B1 fix). We strip `originalFile` on
          // serialise but persist the raw blob client-side keyed by `fileId`,
          // so refreshing the page recovers everything needed to re-render.
          const restoredFile = (fileId: string): File | undefined => {
            const file = fileMap.get(fileId);
            if (file) {
              fileIdByFileRef.current.set(file, fileId);
              sessionFilesRef.current.set(fileId, file);
            }
            return file;
          };
          const hydrate = (canvases: CanvasItem[]): CanvasItem[] =>
            canvases.map(c => ({
              ...c,
              frames: c.frames.map(f => {
                if (!f.fileId) return f;
                const file = restoredFile(f.fileId);
                return file ? { ...f, originalFile: file } : f;
              }),
              overlays: c.overlays.map(o => {
                if (o.type !== 'image' || !o.fileId) return o;
                const file = restoredFile(o.fileId);
                if (!file) return o;
                // Re-create the blob URL since the saved one was revoked when
                // the previous browser session ended. getFileUrl caches by File
                // reference so revocation hooks elsewhere still work.
                return { ...o, originalFile: file, src: getFileUrl(file) };
              }),
            }));

          // Book products: `prev` (surfaceStates) was sized at the TEMPLATE
          // DEFAULT page count when the layout loaded — the saved count isn't
          // known until now. Resize it via the same reconciliation a live
          // page-count change uses, BEFORE the generic per-key hydrate below
          // runs (which only UPDATES entries already in `prev` — it can't add
          // ones that aren't there). Skipping this would silently drop every
          // page beyond the template default on restore (BOOK_LAYOUT_PRD.md
          // R1). Two sequential `setSurfaceStates` calls in this effect is
          // safe: React's updater form always sees the previous updater's
          // committed result even within one batch.
          if (isBookProduct) {
            const rawBookLayout = normalizedLayoutState?._raw as BookLayoutLike | undefined;
            const savedBookState = editorState.bookState;
            if (rawBookLayout) {
              const { visible, resolvedCount } = reconcilePageCount(
                rawBookLayout, savedBookState?.pageCount, [], {},
              );
              setSurfaceStates(visible);
              setBookPageCount(resolvedCount);
            }
            if (Array.isArray(savedBookState?.hiddenSurfaces)) {
              const archive: Record<string, SurfaceState> = {};
              for (const h of savedBookState.hiddenSurfaces) {
                if (!h?.key || !Array.isArray(h.canvases) || !h.canvases.length) continue;
                // A held page carries no real `def` while archived — nothing
                // reads it there, and reconcilePageCount always recomputes a
                // fresh `def` the moment the page re-enters `visible`.
                archive[h.key] = {
                  key: h.key,
                  label: h.key,
                  def: {
                    key: h.key, label: h.key,
                    canvas: { width: 0, height: 0 }, frames: [],
                    maskUrl: null, maskOnExport: false,
                    frameMaskUrl: null, artworkMaskUrl: null, printSheet: { mode: 'canvas' },
                  },
                  files: [],
                  canvases: hydrate(h.canvases),
                  globalFitMode: h.globalFitMode ?? 'contain',
                };
              }
              setBookHiddenPages(archive);
            }
          }

          // Merge saved canvas data into the surface states that were just
          // initialised from the layout definition.
          // A calendar's cover sheets are never the active surface, so the
          // active-surface path below never draws their previews: do it here,
          // from each cover's own geometry, and only for a card still as it
          // was restored (an edit or a new photo since must not be undone).
          const coverHydrated: Record<string, CanvasItem[]> = {};
          for (const ss of savedSurfaces) {
            if (isCoverKey(ss.key) && ss.canvases?.length) coverHydrated[ss.key] = hydrate(ss.canvases);
          }
          setSurfaceStates(prev => prev.map(s => {
            const saved = savedSurfaces.find(ss => ss.key === s.key);
            if (!saved || !saved.canvases?.length) return s;
            const canvases = coverHydrated[s.key] ?? hydrate(saved.canvases);
            return {
              ...s,
              // Each side's photo list follows its cards. Only the side that
              // was open is loaded into the page below, and a list left empty
              // on every other side made anything that read it (a swap, the
              // photo count, Download) see a side with no photos.
              files: sideFilesFor(canvases),
              canvases,
              globalFitMode: saved.globalFitMode ?? s.globalFitMode,
            };
          }));
          for (const [key, cards] of Object.entries(coverHydrated)) {
            const def = normalizedLayoutState?.surfaces.find(sf => sf.key === key);
            if (!def) continue;
            const coverLayout = { ...layout, ...def };
            void Promise.all(cards.map(async c => {
              try { return { ...c, dataUrl: await renderCanvasCore(c, coverLayout, getFileUrl, { thumbnail: true }) }; } catch { return c; }
            })).then(withPreviews => {
              setSurfaceStates(prev => prev.map(s => (s.key !== key ? s : {
                ...s, canvases: s.canvases.map((c, i) => (c === cards[i] ? withPreviews[i] : c)),
              })));
            });
          }

          // The same for every other side of a product of separate sides (a
          // front and a back, a set of magnets): the autosave strips every
          // card's preview and only the open side's are redrawn below, so a
          // side with its photo on this device showed the blank placeholder
          // until something redrew it. Each side is drawn on its own canvas,
          // only a card that has a photo here (as a quick action does: a card
          // with none keeps no picture), and a card takes its picture only
          // while it is still the very object it was drawn from.
          const openKey = (isCoverKey(editorState.activeSurfaceKey) ? undefined : editorState.activeSurfaceKey) ?? activeSurfaceKey;
          const otherSides: Record<string, CanvasItem[]> = {};
          if (!isBookProduct) {
            for (const ss of savedSurfaces) {
              if (isCoverKey(ss.key) || ss.key === openKey || !ss.canvases?.length) continue;
              if (normalizedLayoutState?.surfaces.some(sf => sf.key === ss.key)) otherSides[ss.key] = hydrate(ss.canvases);
            }
          }
          if (Object.keys(otherSides).length) {
            // The same cards the update above gave these sides, held by name so
            // the pictures below can find them again.
            setSurfaceStates(prev => prev.map(s => (otherSides[s.key] ? { ...s, canvases: otherSides[s.key] } : s)));
          }
          for (const [key, cards] of Object.entries(otherSides)) {
            const def = normalizedLayoutState?.surfaces.find(sf => sf.key === key);
            // A vector design has no photos; its cards are drawn for their text, as is a side with text but no photo.
            const drawable = (c: CanvasItem) => c.frames.some(f => f.originalFile || isEmptyFrame(f));
            const vector = Boolean(normalizedLayoutState?._raw?.vectorOutput);
            if (!def || (!vector && !cards.some(drawable))) continue;
            const sideLayout = { ...normalizedLayoutState?._raw, ...def };
            void Promise.all(cards.map(async c => {
              if (!vector && !drawable(c)) return c;
              try { return { ...c, dataUrl: await renderCanvasCore(c, sideLayout, getFileUrl, { thumbnail: true }) }; } catch { return c; }
            })).then(withPreviews => {
              // By the card itself, not its place: a Remove or a Swap may have moved it meanwhile.
              setSurfaceStates(prev => prev.map(s => (s.key !== key ? s : {
                ...s,
                canvases: s.canvases.map(c => {
                  const k = cards.indexOf(c);
                  return k >= 0 ? withPreviews[k] : c;
                }),
              })));
            });
          }

          // Restore calendar state (theme, type, palette, cells) if present.
          const savedCalendar = editorState.calendarState;
          if (savedCalendar && isCalendarProduct) {
            if (savedCalendar.themePreset) setCalendarTheme(savedCalendar.themePreset as CalendarTheme);
            if (savedCalendar.calendarType) setCalendarType(savedCalendar.calendarType as CalendarType);
            if (savedCalendar.genzPalette) setGenzPalette(savedCalendar.genzPalette);
            // Current saves hold a flat ISO-keyed `cells` map; legacy saves hold
            // the 12-slot `cellsPerCanvas` array — merge it flat (ISO dates are
            // globally unique, so union is lossless).
            const flat: Record<string, any[]> = {};
            if (Array.isArray(savedCalendar.cellsPerCanvas)) {
              for (const m of savedCalendar.cellsPerCanvas) Object.assign(flat, m || {});
            }
            if (savedCalendar.cells && typeof savedCalendar.cells === 'object') {
              Object.assign(flat, savedCalendar.cells);
            }
            if (Object.keys(flat).length) setCalendarCells(flat);
          }

          // Activate the surface that was open when the user last saved.
          // (A cover is only ever the active surface while its editor is open,
          // so a save made then must not reopen the page on it.)
          const savedActiveKey: string | undefined = isCoverKey(editorState.activeSurfaceKey) ? undefined : editorState.activeSurfaceKey;
          if (savedActiveKey) setActiveSurfaceKey(savedActiveKey);

          // The saved design decides the template: its own, or none. The id
          // on the address was only ever a starting point for a new design.
          // Outside the cards guard below: a template picked before the first
          // photo is a saved design with no cards, and must not be asked again.
          const savedTemplate = editorState.template;
          setActiveTemplate?.(isLayoutTemplate(savedTemplate)
            ? { ...savedTemplate, thumbnailUrl: null, layoutName }
            : null);

          // Sync the active-surface shortcut state.
          const activeSaved = savedSurfaces.find(
            ss => ss.key === (savedActiveKey ?? activeSurfaceKey)
          );
          if (activeSaved?.canvases?.length) {
            // Correct the placeholder count before the cards swap in, in case the
            // local hint was stale or unavailable.
            setRestoreCount(Math.min(activeSaved.canvases.length, MAX_SKELETON_CARDS));
            const hydrated = hydrate(activeSaved.canvases);
            // Suppress the one auto-save fire these updates trigger — we would
            // just be writing back what we loaded a moment ago.
            isRestoringRef.current = true;
            // Suppress the generateCanvases trigger of the setFiles below, and
            // only when there will be one: with no photo on this device
            // setFiles is not called, and a flag set here stayed set and
            // swallowed the customer's next pick (2026-12-05).
            if (hydrated.some(c => c.frames.some(f => !!f.originalFile))) skipNextGenerateRef.current = true;
            setCanvases(hydrated);
            // The page's own side switch (page.tsx) would load the stored copy of
            // this side over what is set here, with the cards and photo list as
            // they were before this restore: a picture drawn meanwhile is lost,
            // and the photo list comes back empty. Everything it would load is
            // set here already, so that one switch is skipped.
            if (sideRestoredRef && savedActiveKey && savedActiveKey !== activeSurfaceKey) sideRestoredRef.current = savedActiveKey;
            // The side that was open is also stored in surfaceStates, and the
            // page loads that stored copy into its working state when the open
            // side is not the one the page started on (the side-switch effect
            // in page.tsx). Those were two separate copies of the same cards,
            // so a picture drawn for the working copy was overwritten a moment
            // later by the stored copy, which has none: the open side came back
            // blank whenever it was not the first. The same objects in both
            // places, and the picture put on both, keeps it.
            setSurfaceStates(prev => prev.map(s => (s.key === activeSaved.key ? { ...s, canvases: hydrated } : s)));
            // Regenerate canvas previews that were stripped from autosave payload
            // to reduce size. Runs async in the background — previews appear as
            // they're ready, never blocking UI update. Drawn on the open side's
            // own canvas and print areas: the page's layout still describes the
            // first side until the side switch has been applied.
            const openDef = normalizedLayoutState?.surfaces.find(sf => sf.key === activeSaved.key);
            void regenerateCanvasPreviews(hydrated, openDef ? { ...layout, ...openDef } : layout).then(withPreviews => {
              if (withPreviews.some(c => c.dataUrl !== (hydrated.find(h => h.id === c.id)?.dataUrl || null))) {
                // Card by card, and only a card untouched since it was restored:
                // these were drawn from the design as it came back, and a photo
                // that has arrived or an edit made since must not be undone.
                // Found by the card itself, not its place: Remove or Swap may
                // have moved it while the previews were being drawn.
                const withPicture = (cards: CanvasItem[]) => cards.map(c => {
                  const k = hydrated.indexOf(c);
                  return k >= 0 ? withPreviews[k] : c;
                });
                setCanvases(prev => withPicture(prev));
                setSurfaceStates(prev => prev.map(s => (s.key === activeSaved.key ? { ...s, canvases: withPicture(s.canvases) } : s)));
              }
            });
            // Repopulate `files` from the hydrated frames in the SAME commit
            // (Phase 3): with files left empty the skip flag went stale and
            // swallowed the user's NEXT real upload (blank grid), and any
            // post-restore re-pick lost the identity merge. The flag suppresses
            // exactly this one legitimate generate fire.
            const restoredFiles = photosOnCards(hydrated);
            if (restoredFiles.length) setFiles(markFilesOnCards(restoredFiles));
            // Restoring the saved fit mode must NOT re-run smartcrop over the
            // customer's manual pans — the fit-mode effect only recomputes
            // offsets for USER toggles (fitModeUserToggledRef).
            setGlobalFitMode(activeSaved.globalFitMode ?? 'contain');
            // The Blur Effect toggle isn't saved and starts on, so a design saved
            // with blur off came back with the button lit and the cards plain —
            // the first click "turned it off" and changed nothing. Match the
            // button to the photos that came back.
            const restoredFrames = hydrated.flatMap(c => c.frames);
            if (restoredFrames.length) setGlobalBlurFill(restoredFrames.some(f => f.fillStyle === 'blur'));
          }

        return true;
      };

      const own: OwnRestore = {
        hasCards: false,
        missingFileIds: [],
        copies: new Map(),
        restoredFrom: null,
        applyDesign: (editorState, restoredFrom) => {
          const applied = applyDesign(editorState, new Map());
          if (applied) restoredFromRef.current = restoredFrom;
          return applied;
        },
        markRestored: (restoredFrom) => { restoredFromRef.current = restoredFrom; },
      };
      try {
        try {
          // Only this order's design is asked for. In the embed the server
          // answers 404 for any other order id (CanvasStateView.get), so the
          // address's own id is never tried as a second source.
          const restoreId = orderId;
          const res = await fetch(`${apiBase}/canvas-state/${restoreId}/`, {
            headers: { ...getAuthHeaders(), Accept: 'application/json' },
          });
          // 404 = first visit, no state to restore
          const data = res.ok ? await res.json() : null;
          const saved = data?.editor_state;
          const worked = Array.isArray(saved?.surfaces) && (layout?.singleDesign || layout?.vectorOutput) ? withoutUntouchedCards(saved) : saved;
          const editorState = Array.isArray(worked?.surfaces) && layout?.splitPanels ? withOnePrintArea(worked) : worked;
          if (editorState?.surfaces?.length && !(editorState.layoutName && editorState.layoutName !== layoutName)) {
            // Bound the store before hydrating (Phase 3): age out other orders'
            // blobs and evict oldest-first under pressure. Never touches the
            // current order.
            void pruneStaleOrders(restoreId);
            const fileMap = await getFilesForOrder(restoreId).catch(() => new Map<string, File>());
            // Seeded before the design goes on screen, so a save made then
            // still names every copy and none is uploaded a second time.
            const savedCopies = parsePhotoCopies(editorState.photoCopies);
            savedCopies.forEach((copy, id) => photoCopiesRef.current.set(id, copy));
            if (applyDesign(editorState, fileMap)) {
              restoredFromRef.current = typeof editorState.restoredFrom === 'string' ? editorState.restoredFrom : null;
              own.restoredFrom = restoredFromRef.current;
              own.hasCards = editorState.surfaces.some((s: { canvases?: unknown[] }) => (s.canvases?.length ?? 0) > 0);
              const namedIds = [...collectFileIds(editorState)];
              const lost = namedIds.filter(id => !fileMap.has(id));
              // A photo this browser lost but our server holds is brought back
              // from the copy; the embedding page is asked only for the rest.
              lost.filter(id => savedCopies.has(id)).forEach(id => own.copies.set(id, savedCopies.get(id)!));
              own.missingFileIds = lost.filter(id => !savedCopies.has(id));
              // A design brought back from the embedding page holds stand-ins
              // that are never stored on the device, so only our own design
              // says something is wrong when its photos are gone.
              if (own.missingFileIds.length && !own.restoredFrom) {
                void reportMissingPhotos(namedIds.length, own.missingFileIds.length, lastOrderFilesReadout(restoreId));
              }
              // Delete this order's older stored photos the restored design doesn't
              // use: ones dropped in a session that closed before its next save, and
              // everything the editor stored before it cleaned up after itself.
              // Only here, once a saved design was actually applied — never on a
              // failed or empty restore, where "unused" would mean every photo.
              void pruneUnreferencedFiles(restoreId, collectFileIds(editorState), ORPHAN_FILE_MIN_AGE_MS);
            }
          }
        } catch {
          // Restore failures are silent — user just starts fresh.
        }
        if (own.copies.size) restoreFromCopies?.(own.copies);
        // Still inside the restore: autosave stays off until the embedding
        // page has answered (or been given up on), so an empty design is never
        // written over the one about to arrive.
        if (restoreFromParent) await restoreFromParent(own);
      } catch {
        // Restore failures are silent — user just starts fresh.
      } finally {
        // Every exit path lands here — 404 (nothing saved), a layout mismatch,
        // a thrown fetch, or success. Leaving this set would strand the
        // skeletons on screen in place of the upload prompt.
        setRestorePending(false);
        restoreSettledRef.current = true;
        setRestoreSettled(true);
      }
    })();
    // Run exactly once when layout becomes available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, layoutLoading, orderId]);

  // Remember the card count for this order so a refresh can size its restore
  // placeholders correctly before the payload lands.
  useEffect(() => {
    if (orderId) writeCardCountHint(orderId, canvases.length);
  }, [canvases.length, orderId]);

  return { restorePending, restoreSettled, restoreCount, isSaving, fileIdByFileRef, fileSaveInFlightRef, sessionFilesRef, deletedFileIdsRef, buildEditorState, photoCopiesRef, scheduleAutosave };
}

/** Stores each photo the design uses in the browser's IndexedDB once, and
 *  writes the stored id back into the design, so a refresh can bring the
 *  photo back. Reports when storage is full or blocked. */
export function usePhotoStore({
  orderId, surfaceStates, setSurfaceStates, fileIdByFileRef, fileSaveInFlightRef, sessionFilesRef, deletedFileIdsRef,
  setPersistDegraded, setStorageBlocked, restoredPhotos,
}: {
  orderId: string;
  surfaceStates: SurfaceState[];
  setSurfaceStates: Setter<SurfaceState[]>;
  fileIdByFileRef: Ref<WeakMap<File, string>>;
  fileSaveInFlightRef: Ref<WeakMap<File, Promise<string>>>;
  sessionFilesRef: Ref<Map<string, File>>;
  deletedFileIdsRef: Ref<Set<string>>;
  setPersistDegraded: Setter<boolean>;
  setStorageBlocked: Setter<boolean>;
  /** Previews standing in for originals our server holds (a restored design).
   *  They are never stored here: a stored preview would come back after a
   *  refresh as an ordinary photo and be uploaded in the original's place. */
  restoredPhotos?: RestoredPhotos;
}) {
  // ── Persist Files to IndexedDB on add (B1: survives page refresh) ────────
  // Watches surfaceStates for any frame/overlay that has an originalFile but
  // no fileId, persists the blob, then patches the fileId back into state.
  // Self-stabilising: once every File has a fileId the effect no-ops.
  useEffect(() => {
    if (!orderId) return;
    type Pending = { surfaceKey: string; canvasIdx: number; kind: 'frame' | 'overlay'; idx: number; file: File };
    const pending: Pending[] = [];
    const needsId = (fileId?: string) => !fileId || deletedFileIdsRef.current.has(fileId);

    surfaceStates.forEach(s => {
      s.canvases.forEach((c, ci) => {
        c.frames.forEach((f, fi) => {
          if (f.originalFile && needsId(f.fileId)) {
            pending.push({ surfaceKey: s.key, canvasIdx: ci, kind: 'frame', idx: fi, file: f.originalFile });
          }
        });
        c.overlays.forEach((o, oi) => {
          if (o.type === 'image' && o.source === 'local' && o.originalFile && needsId(o.fileId)) {
            pending.push({ surfaceKey: s.key, canvasIdx: ci, kind: 'overlay', idx: oi, file: o.originalFile });
          }
        });
      });
    });

    if (!pending.length) return;

    // One stored copy per File: reuse the id it already has, or join a save
    // already in flight (a re-run of this effect cancels the previous run's
    // patch, not its saves).
    const persistFile = (file: File): Promise<string> => {
      // A restored preview keeps the id it was restored under and is not stored.
      const restoredAs = restoredPhotos?.serverPhotoOf(file)?.fileId;
      if (restoredAs) return Promise.resolve(restoredAs);
      if (restoredPhotos?.isStandIn(file)) return Promise.reject(new Error('preview without an id'));
      const known = fileIdByFileRef.current.get(file);
      if (known && !deletedFileIdsRef.current.has(known)) return Promise.resolve(known);
      let saving = fileSaveInFlightRef.current.get(file);
      if (!saving) {
        saving = saveFile(orderId, file).then(id => {
          fileIdByFileRef.current.set(file, id);
          sessionFilesRef.current.set(id, file);
          return id;
        });
        fileSaveInFlightRef.current.set(file, saving);
        const settle = () => { fileSaveInFlightRef.current.delete(file); };
        saving.then(settle, settle);
      }
      return saving;
    };

    let cancelled = false;
    (async () => {
      const results = await Promise.all(pending.map(async (p) => {
        try {
          const fileId = await persistFile(p.file);
          return { ...p, fileId };
        } catch (e) {
          // Quota exhaustion must be VISIBLE (Phase 3): the photo still works
          // this session, but it can't be recovered after a refresh — warn
          // instead of silently printing blank later.
          if (e instanceof FileStoreQuotaError) setPersistDegraded(true);
          return null;
        }
      }));
      if (cancelled) return;
      if (getPersistenceMode() === 'memory') setStorageBlocked(true);
      const ok = results.filter((r): r is Pending & { fileId: string } => r !== null);
      if (!ok.length) return;

      setSurfaceStates(prev => prev.map(s => {
        const sIds = ok.filter(i => i.surfaceKey === s.key);
        if (!sIds.length) return s;
        return {
          ...s,
          canvases: s.canvases.map((c, ci) => {
            const cIds = sIds.filter(i => i.canvasIdx === ci);
            if (!cIds.length) return c;
            return {
              ...c,
              frames: c.frames.map((f, fi) => {
                const m = cIds.find(i => i.kind === 'frame' && i.idx === fi);
                return m ? { ...f, fileId: m.fileId } : f;
              }),
              overlays: c.overlays.map((o, oi) => {
                const m = cIds.find(i => i.kind === 'overlay' && i.idx === oi);
                if (!m || o.type !== 'image') return o;
                return { ...o, fileId: m.fileId };
              }),
            };
          }),
        };
      }));
    })();

    return () => { cancelled = true; };
  }, [surfaceStates, orderId, setSurfaceStates, fileIdByFileRef, fileSaveInFlightRef, sessionFilesRef, deletedFileIdsRef, setPersistDegraded, setStorageBlocked, restoredPhotos]);
}
