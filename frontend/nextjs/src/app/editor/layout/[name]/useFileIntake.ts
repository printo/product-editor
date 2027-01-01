'use client';

import { hasGap, reportPhotoListGap, withoutGaps } from './photo-list-gaps';
import { sideCount } from '@/lib/calendar-covers';
import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from 'react';
import type React from 'react';
import { convertAndPartitionFiles, convertHeicFileIfNeeded, isHeicPhoto } from '@/lib/heic-convert';
import { detectJpegColorSpace, isImageComplete } from '@/lib/image-utils';
import { checkOrderQty, duplicateFingerprint } from '@/lib/submit-guards';
import { isAllowedImageFile, unsupportedFilesMessage } from '@/lib/upload-utils';
import { pageCountBounds, resolvePageCount, type BookLayoutLike } from '@/lib/book-layout';
import type { NormalizedLayout } from '@/lib/layout-utils';
import { reconcilePageCount } from './book-pages';
import { countCanvasesLosingEdits } from './canvas-merge';
import { fillFrames, frameWithPhoto, hasOpenArea, hasRepeatBeforeLastCard, isWaitingFrame, locateCard, ownPhoto, photosOnCards, planPhotosOnCards, samePhotoFrame, strayRepeats } from './card-photos';
import { markFilesOnCards } from './files-on-cards';
import { addToSidesNotice, bookPagesNotice, planAddToSides, sidePhotos } from './surface-allocation';
import type { RestoredPhotoStatus } from './restored-photos';
import type { CanvasItem, FitMode, FrameState, SurfaceState } from './types';
import type { SavedTemplate } from './layout-template';

type Setter<T> = Dispatch<SetStateAction<T>>;
type Ref<T> = MutableRefObject<T>;
type BookOverflow = { files: File[]; currentCapacity: number; suggestedCount: number; roomAfter: number };

/** Getting photos in: Add Photos (which appends), the per-frame Replace, and
 *  the prompts a pick can stop at — incomplete photos, more photos than
 *  ordered (a hard cap) or than the book holds, and re-picking over edited
 *  pages — plus filling an order up with repeats. The state those prompts
 *  hold lives here; the photos and cards are the page's. */
/** A fresh cache for the next selection. Done here, not inline: the ref arrives as a hook argument, which the compiler lint will not let a hook assign into. */
function resetFileUrlCache(ref: Ref<WeakMap<File, string>>) {
  ref.current = new WeakMap();
}

export function useFileIntake({
  layout, files, setFiles, setCanvases, canvasesRef, surfaceStates, setSurfaceStates, surfaceStatesRef, activeSurfaceKey,
  normalizedLayoutState, isCalendarProduct, isBookProduct, bookPageCount, setBookPageCount, bookHiddenPages, setBookHiddenPages,
  bookHiddenPagesRef, bookOverflowDecidedRef, pendingBookOverflow, setPendingBookOverflow, orderQty, qtyUnder, setQtyUnder,
  intentionalDupesRef, uploadInputRef, createdObjectURLs, fileUrlCache, generateCanvasesForLayout, skipNextGenerateRef,
  expandPdfPages, serverHeicConvert, setHeicConverting, setIsProcessing, setError, setColorWarning, setUploadWarning,
  setUnsupportedWarning, templateRef, activeSurfaceKeyRef, buildFrame, renderCanvas, globalFitModeRef, setRenderProgress,
  restoredPhotoStatus,
}: {
  layout: any;
  files: File[];
  setFiles: Setter<File[]>;
  setCanvases: Setter<CanvasItem[]>;
  canvasesRef: Ref<CanvasItem[]>;
  surfaceStates: SurfaceState[];
  setSurfaceStates: Setter<SurfaceState[]>;
  surfaceStatesRef: Ref<SurfaceState[]>;
  activeSurfaceKey: string;
  normalizedLayoutState: NormalizedLayout | null;
  isCalendarProduct: boolean;
  isBookProduct: boolean;
  bookPageCount: number;
  setBookPageCount: Setter<number>;
  bookHiddenPages: Record<string, SurfaceState>;
  setBookHiddenPages: Setter<Record<string, SurfaceState>>;
  bookHiddenPagesRef: Ref<Record<string, SurfaceState>>;
  bookOverflowDecidedRef: Ref<boolean>;
  pendingBookOverflow: BookOverflow | null;
  setPendingBookOverflow: Setter<BookOverflow | null>;
  orderQty: number | null;
  qtyUnder: { uploaded: number; needed: number } | null;
  setQtyUnder: Setter<{ uploaded: number; needed: number } | null>;
  intentionalDupesRef: Ref<Set<string>>;
  uploadInputRef: RefObject<HTMLInputElement | null>;
  createdObjectURLs: Ref<Set<string>>;
  fileUrlCache: Ref<WeakMap<File, string>>;
  generateCanvasesForLayout: (layoutDef: any, files: File[], fitMode: FitMode, existingCanvases?: CanvasItem[]) => Promise<CanvasItem[]>;
  /** One photo placed fresh in one print area (useCanvasGeneration). */
  buildFrame: (layoutDef: any, file: File, slot: number, fitMode: FitMode) => Promise<FrameState>;
  renderCanvas: (card: CanvasItem, options?: { thumbnail?: boolean; layoutOverride?: any }) => Promise<string | null>;
  globalFitModeRef: Ref<FitMode>;
  /** The blocking progress card; shown while a picked photo is read and drawn. */
  setRenderProgress: Setter<{ current: number; total: number } | null>;
  skipNextGenerateRef: Ref<boolean>;
  expandPdfPages: (files: File[], opts: { maxSelectable: number | null }) => Promise<File[]>;
  serverHeicConvert: Parameters<typeof convertAndPartitionFiles>[1];
  setHeicConverting: Setter<boolean>;
  setIsProcessing: Setter<boolean>;
  setError: Setter<string | null>;
  setColorWarning: Setter<string | null>;
  setUploadWarning: Setter<string | null>;
  setUnsupportedWarning: Setter<string | null>;
  /** Photos of a restored design still on their way, by their stored id. */
  restoredPhotoStatus?: ReadonlyMap<string, RestoredPhotoStatus>;
  /** The page's side as it is now (the prop is the side when the pick began). */
  activeSurfaceKeyRef?: Ref<string>;
  /** The layout template in force; its decoration never counts as an edit to lose. */
  templateRef?: Ref<SavedTemplate | null>;
}) {
  const [pendingOverFiles, setPendingOverFiles] = useState<File[] | null>(null);
  // Set while pendingOverFiles is held because a product of separate sides
  // has fewer empty spaces than photos picked (not the order quantity): how
  // many spaces are free.
  const [overRoom, setOverRoom] = useState<number | null>(null);
  // Re-pick confirm (Phase 3): held selection + how many edited pages would
  // lose their work if it replaced the current photos.
  const [pendingRepick, setPendingRepick] = useState<{ files: File[]; base: File[] | null; losingCount: number } | null>(null);
  const repickConfirmedRef = useRef(false);
  // Per-frame photo replace (Phase 3): which slot the hidden input feeds.
  const [pendingReplace, setPendingReplace] = useState<{ canvasIdx: number; frameIdx: number; surfaceKey: string | null } | null>(null);
  const replacePhotoInputRef = useRef<HTMLInputElement | null>(null);
  // Files flagged as truncated/incomplete by the client-side completeness check,
  // held pending the customer's Keep-anyway / Remove decision (see handleFileChange).
  const [pendingTruncated, setPendingTruncated] = useState<{ all: File[]; bad: File[]; base: File[] | null } | null>(null);
  const [showAutoFillPicker, setShowAutoFillPicker] = useState(false);
  // What Add Photos did on a product of separate sides, when some photos were
  // left out. Its own notice and its own timer: the upload warning's 5 s
  // timers from earlier picks would cut it short.
  const [sidesNotice, setSidesNotice] = useState<string | null>(null);
  const sidesNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showSidesNotice = (text: string | null) => {
    if (sidesNoticeTimerRef.current) clearTimeout(sidesNoticeTimerRef.current);
    sidesNoticeTimerRef.current = null;
    setSidesNotice(text);
    if (text) sidesNoticeTimerRef.current = setTimeout(() => setSidesNotice(null), 15000);
  };
  useEffect(() => () => { if (sidesNoticeTimerRef.current) clearTimeout(sidesNoticeTimerRef.current); }, []);
  const [pickerSelected, setPickerSelected] = useState<Set<number>>(new Set());
  const filesRef = useRef(files);
  useEffect(() => { filesRef.current = files; }, [files]);
  // A photo that had failed may be on its way again by the time a pick is placed.
  const photoStatusRef = useRef(restoredPhotoStatus);
  useEffect(() => { photoStatusRef.current = restoredPhotoStatus; }, [restoredPhotoStatus]);
  // The page's photos the pick held in pendingOverFiles was added to. Every
  // pick carries its own `base`: a second one can start while the first is
  // still checked. Null when the pick is the whole list (an earlier order's
  // photos placed again).
  const overBaseRef = useRef<File[] | null>(null);
  // The checks and prompts take time, and a photo of the design may arrive
  // meanwhile: the new photos go after the page's photos as they are now.
  const onLatestPhotos = (allFiles: File[], base: File[] | null) => {
    if (!base) return { all: allFiles, base };
    const now = withoutGaps(filesRef.current);
    return { all: [...now, ...allFiles.slice(base.length)], base: now };
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;

    // Reject unsupported types up-front (e.g. .svg) and name them, so the
    // customer learns which file is wrong here — not via a cryptic failure at
    // render time. Supported files still proceed. Done before the URL-revoke
    // below so an only-unsupported selection leaves existing previews intact.
    // Routed through unsupportedWarning (not `error`) so the notice isn't wiped
    // by generateCanvases() when a partial selection still produces canvases.
    // iPhone HEIC photos are converted to JPEG here first (see heic-convert.ts)
    // — neither the Fabric canvas preview nor the backend can open HEIC.
    // PDFs are expanded into customer-picked page images even earlier (see
    // pdf-import.ts) — before HEIC conversion, so its downstream checks
    // never need to know a file originated from a PDF.
    const rawFiles = await expandPdfPages(Array.from(e.target.files), { maxSelectable: null });
    const heicPresent = (await Promise.all(rawFiles.map(isHeicPhoto))).some(Boolean);
    if (heicPresent) setHeicConverting(true);
    const { accepted: newlyPicked, warning } = await convertAndPartitionFiles(rawFiles, serverHeicConvert);
    if (heicPresent) setHeicConverting(false);
    setUnsupportedWarning(warning);
    if (newlyPicked.length === 0) return;

    // "Add Files" — a native <input> selection is never cumulative (picking
    // again hands back only the new files, not the old ones), but this button
    // is meant to APPEND onto whatever's already on the canvas, filling the
    // next empty frame slots and spilling into new canvases once the current
    // one is full — not replace canvas 1's photo with whatever was just
    // picked. Multi-surface layouts are excluded: each surface is a fixed
    // physical side, not an extendable page run, so the new pick alone is
    // handed on. A product of separate sides puts it into the free print
    // areas only (addToOpenSides), a book into its empty pages (addToBookPages).
    // A slot with no photo in it is left out (photo-list-gaps.ts): it used to
    // throw while the picked photos were checked, and the pick was lost.
    if (hasGap(files)) reportPhotoListGap('add photos', files);
    const base = withoutGaps(filesRef.current);
    const allFiles = sideCount(surfaceStates) > 1 ? newlyPicked : [...base, ...newlyPicked];

    // Catch truncated / incomplete photos up-front. A file cut off during
    // transfer (common with phone & WhatsApp images) still decodes leniently in
    // the browser preview, but would print with a missing/grey edge and fails
    // the strict server decode. Name them and let the customer choose
    // Keep-anyway vs Remove BEFORE we compose anything — not at render time.
    // Only the newly-picked files need checking; already-added ones were
    // vetted on a previous pass.
    const completeness = await Promise.all(newlyPicked.map(f => isImageComplete(f)));
    const truncated = newlyPicked.filter((_, i) => !completeness[i]);
    if (truncated.length > 0) {
      setPendingTruncated({ all: allFiles, bad: truncated, base });
      return; // wait for the decision, which re-enters via processSelectedFiles()
    }

    await processSelectedFiles(allFiles, base);
  };

  // Process a vetted set of selected files: reset previews, run CMYK + quantity
  // checks, then build canvases (single- or multi-surface). Split out of
  // handleFileChange so the truncated-image prompt can re-enter it with the
  // customer's chosen subset. `extendToPageCount` is set only when a book
  // overflow decision re-enters after the customer chose to extend (D3) —
  // it must be applied and used SYNCHRONOUSLY within this call (not via a
  // separate setBookPageCount + re-render) or this run would still see the
  // pre-extend page count.
  const processSelectedFiles = async (allFiles: File[], base: File[] | null, extendToPageCount?: number) => {
    if (sideCount(surfaceStates) > 1 && normalizedLayoutState) {
      if (isBookProduct) await addToBookPages(allFiles, extendToPageCount);
      else await addToOpenSides(allFiles);
      return;
    }
    // Revoke any URLs from the previous batch — start the new selection clean.
    // Not those of pictures added on top of a card: the card stays, and its
    // overlay keeps the address it was given.
    const onTop = new Set([...canvasesRef.current, ...surfaceStatesRef.current.flatMap(s => s.canvases)]
      .flatMap(c => (c.overlays || []).map(o => (o.type === 'image' ? o.src : ''))));
    createdObjectURLs.current.forEach(url => {
      if (onTop.has(url)) return;
      URL.revokeObjectURL(url);
      createdObjectURLs.current.delete(url);
    });
    resetFileUrlCache(fileUrlCache);

    // ── CMYK color space detection ──────────────────────────────────────────
    setColorWarning(null);
    const colorSpaces = await Promise.all(allFiles.map(f => detectJpegColorSpace(f)));
    const cmykFiles = allFiles.filter((_, i) => colorSpaces[i] === 'CMYK');
    if (cmykFiles.length > 0) {
      setColorWarning(
        `${cmykFiles.length === 1 ? `"${cmykFiles[0].name}"` : `${cmykFiles.length} files`} use CMYK colour (ISOCoated). Colours may shift — convert to sRGB for accurate on-screen preview.`
      );
    }
    ({ all: allFiles, base } = onLatestPhotos(allFiles, base));
    // ── Calendar capacity (one photo per printed page) ─────────────────────
    // The product renders calendarPageCount pages (12, or 1 for a poster);
    // photos beyond pages×frames can never print. Truncate up front and say
    // so, instead of silently ignoring them.
    if (isCalendarProduct) {
      const maxFiles = (layout?.frames?.length || 1) * (layout?.calendarPageCount ?? 12);
      if (allFiles.length > maxFiles) {
        setUploadWarning(
          `Calendars hold ${maxFiles} photo${maxFiles !== 1 ? 's' : ''} — only the first ${maxFiles} were kept.`
        );
        setTimeout(() => setUploadWarning(null), 5000);
        allFiles = allFiles.slice(0, maxFiles);
      }
    }

    // ── Qty enforcement (single-surface only) ──────────────────────────────
    // Over-qty is a HARD cap: the customer keeps the first `allowed` photos or
    // discards the pick and chooses again. There is deliberately no
    // proceed-with-all path, so a submit can never carry more photos than were
    // ordered; POST /api/editor/render re-checks the same cap, so bypassing
    // this modal does not get past it. Under-qty stays warn-and-proceed — this
    // banner plus a notice in the pre-submit modal, and the server accepts a
    // shortfall too — because a wrong qty from the caller must never
    // hard-block a customer's checkout.
    setQtyUnder(null);
    setPendingOverFiles(null);
    const qtyVerdict = checkOrderQty(allFiles.length, orderQty, sideCount(surfaceStates));
    if (qtyVerdict.status === 'under') {
      setQtyUnder({ uploaded: qtyVerdict.uploaded, needed: qtyVerdict.needed });
    } else if (qtyVerdict.status === 'over') {
      setOverRoom(null);
      overBaseRef.current = base;
      setPendingOverFiles(allFiles);
      return; // held for the Keep-first-N / Choose-again decision
    }

    // NOTE (Phase 3): canvases are deliberately NOT cleared here. The
    // identity-based reuse plan in generateCanvases reconciles old edits
    // against the new selection; clearing first is what used to wipe every
    // pan/zoom/overlay on any re-pick. When the new selection drops edited
    // photos entirely, ask before discarding that work.
    const losing = countCanvasesLosingEdits(canvasesRef.current, allFiles, templateRef?.current ?? null, activeSurfaceKey);
    if (losing > 0 && !repickConfirmedRef.current) {
      setPendingRepick({ files: allFiles, base, losingCount: losing });
      return;
    }
    repickConfirmedRef.current = false;
    await commitPhotos(allFiles, base);
  };

  // The page's photos with the new ones after them. Normally the list, from
  // which the cards are built. While a card shows a print area the list has no
  // entry for (a photo not on this device, or an area left empty), or a card
  // filled up with a repeat was swapped away from the end, a rebuild from it
  // would drop or move what is on the cards, so the new photos are put on the
  // cards themselves.
  const commitPhotos = async (allFiles: File[], base: File[] | null) => {
    if (base && (hasOpenArea(canvasesRef.current) || hasRepeatBeforeLastCard(canvasesRef.current))) {
      await addPhotosToCards(allFiles.slice(base.length));
    } else {
      setFiles(allFiles);
    }
  };

  const addPhotosToCards = async (added: File[]): Promise<void> => {
    const cards = canvasesRef.current;
    const isArriving = (f: FrameState) => !!f.fileId && photoStatusRef.current?.get(f.fileId) === 'arriving';
    const plan = planPhotosOnCards(cards, added, isArriving);
    // A photo still waited for has its place in the order and in the design.
    const waitingFrames = cards.flatMap((c, i) => c.frames.filter((f, j) => isWaitingFrame(f) && !plan.placed[i].has(j)));
    const waiting = waitingFrames.length;
    const used = added.length - plan.rest.length;
    const orderRoom = orderQty === null ? Infinity : orderQty - withoutGaps(filesRef.current).length - used - waiting;
    let maxCards = Infinity;
    if (layout?.singleDesign) maxCards = 1;
    else if (isCalendarProduct) maxCards = layout?.calendarPageCount ?? 12;
    const cardRoom = (maxCards - cards.length) * (layout?.frames?.length || 1);
    const forNewCards = plan.rest.slice(0, Math.max(0, Math.min(orderRoom, cardRoom)));
    const left = plan.rest.length - forNewCards.length;
    const why = waiting ? 'this design is still waiting for one of its own photos' : 'this design has all the photos it can take';
    const hint = waitingFrames.some(f => !isArriving(f)) ? ' Tap "Photo not on this device" to add that photo.' : '';
    showSidesNotice(left === 0 ? null : `${left === 1 ? "1 photo wasn't" : `${left} photos weren't`} added, because ${why}.${hint}`);
    if (used + forNewCards.length === 0) return;

    setIsProcessing(true);
    setError(null);
    setRenderProgress({ current: 0, total: 1 });
    try {
      const filled = await Promise.all(cards.map(async (card, c) => new Map(await Promise.all(
        [...plan.placed[c]].map(async ([i, file]) => {
          const old = card.frames[i];
          const isCopy = [...plan.placed[c]].some(([j, other]) => j < i && other === file && samePhotoFrame(card.frames[j], old));
          return [i, frameWithPhoto(old, await buildFrame(layout, file, old.id, old.fitMode || globalFitModeRef.current), isCopy)] as const;
        }),
      ))));
      const fresh = forNewCards.length ? await generateCanvasesForLayout(layout, forNewCards, globalFitModeRef.current, []) : [];
      const pictures = new Map<number, string | null>();
      // Onto the cards as they are after the wait: a thumbnail put on a card
      // meanwhile keeps its frames, and an area whose own photo came is left.
      const put = (list: CanvasItem[]) => list.map((now, k) => {
        let c = cards.findIndex(was => was.frames === now.frames);
        if (c < 0 && list.length === cards.length) c = k;
        if (!filled[c]?.size) return now;
        const frames = now.frames.map((f, i) => (f.originalFile === cards[c].frames[i]?.originalFile && filled[c].get(i)) || f);
        return { ...now, frames, dataUrl: pictures.get(c) ?? null };
      });
      let drawn: CanvasItem[];
      do {
        drawn = put(canvasesRef.current);
        await Promise.all(drawn.map(async (card, k) => {
          if (card !== canvasesRef.current[k]) pictures.set(k, await renderCanvas(card, { thumbnail: true }));
        }));
        // Again if a photo came meanwhile: its card's picture lacks it.
      } while (photosOnCards(put(canvasesRef.current)).length !== photosOnCards(drawn).length);
      // An area may have been filled by something else during the wait (its own
      // photo came after a retry, or an earlier pick took it). Nothing is
      // written yet, so place the whole pick again on the cards as they are now.
      const landed = new Set(put(canvasesRef.current).flatMap(c => c.frames));
      if (filled.some(areas => [...areas.values()].some(f => !landed.has(f)))) {
        await addPhotosToCards(added);
        return;
      }
      // The list as it is now (a photo may have come while the cards were
      // drawn) with the new photos, in card order. An automatic repeat is not
      // a photo of its own: each photo is listed as often as it was added.
      const toList = [...withoutGaps(filesRef.current), ...added.slice(0, used + forNewCards.length)];
      setFiles(markFilesOnCards(photosOnCards([...put(canvasesRef.current), ...fresh]).filter(f => {
        const at = toList.indexOf(f);
        if (at >= 0) toList.splice(at, 1);
        return at >= 0;
      })));
      setCanvases(prev => [...put(prev), ...fresh]);
    } catch (err) {
      console.error(err);
      setError('Failed to process images');
    } finally {
      setIsProcessing(false);
      setRenderProgress(null);
    }
  };

  // ── Add Photos on a book ──────────────────────────────────────────────────
  // The pick goes into the pages that have no photo of their own yet, in print
  // order (cover, page 1, ... back cover), and pages already filled keep their
  // photos and edits. Re-dealing the pick over every page used to replace the
  // customer's whole book with the new photos and no warning (2026-12-01).
  // More photos than empty spaces offers more pages (BookOverflowDialog);
  // what still does not fit is left out and the notice says so. Nothing here
  // revokes object URLs: the other pages' photos still use theirs.
  // `extendToPageCount` is applied here synchronously, not through
  // setBookPageCount and a second render, so this run sees the new pages.
  const addToBookPages = async (picked: File[], extendToPageCount?: number) => {
    const raw = normalizedLayoutState!._raw as BookLayoutLike;
    let pages = surfaceStates;
    let hiddenPages = bookHiddenPages;
    let pageCount = bookPageCount;
    if (extendToPageCount && extendToPageCount !== bookPageCount) {
      const reconciled = reconcilePageCount(raw, extendToPageCount, surfaceStatesRef.current, bookHiddenPagesRef.current);
      pages = reconciled.visible;
      hiddenPages = reconciled.archive;
      pageCount = reconciled.resolvedCount;
    }

    const freeSpaces = (list: ReadonlyArray<SurfaceState>) => list.reduce((n, s) => n + sidePhotos(s).open, 0);
    const room = freeSpaces(pages);
    const [, maxPages] = pageCountBounds(raw);
    if (picked.length > room && !bookOverflowDecidedRef.current) {
      // The smallest allowed page count whose free spaces hold the whole pick,
      // tried for real: pages hidden by an earlier shrink come back WITH their
      // photos, so an added page is not always an empty one.
      let suggestedCount = pageCount;
      let roomAfter = room;
      for (let n = pageCount + 1; n <= maxPages; n++) {
        const count = resolvePageCount(raw, n);
        if (count <= suggestedCount) continue;
        suggestedCount = count;
        roomAfter = freeSpaces(reconcilePageCount(raw, count, surfaceStatesRef.current, bookHiddenPagesRef.current).visible);
        if (roomAfter >= picked.length) break;
      }
      if (suggestedCount > pageCount && roomAfter > room) {
        setPendingBookOverflow({ files: picked, currentCapacity: room, suggestedCount, roomAfter });
        return; // re-enters via handleBookOverflowDecision
      }
    }
    bookOverflowDecidedRef.current = false; // consumed — reset for the next distinct batch

    const plan = planAddToSides(pages, picked);
    showSidesNotice(bookPagesNotice(picked.length, plan.used, plan.hadPhotos, pageCount < maxPages));
    if (plan.used === 0 && pages === surfaceStates) return;
    const used = picked.slice(0, plan.used);

    setColorWarning(null);
    const colorSpaces = await Promise.all(used.map(f => detectJpegColorSpace(f)));
    const cmykFiles = used.filter((_, i) => colorSpaces[i] === 'CMYK');
    if (cmykFiles.length > 0) {
      setColorWarning(
        `${cmykFiles.length === 1 ? `"${cmykFiles[0].name}"` : `${cmykFiles.length} files`} use CMYK colour (ISOCoated). Colours may shift — convert to sRGB for accurate on-screen preview.`
      );
    }

    setIsProcessing(true);
    setError(null);
    const updated: SurfaceState[] = [];
    for (const s of pages) {
      const pageFiles = plan.filesFor.get(s.key);
      if (!pageFiles) { updated.push(s); continue; }
      const pageLayout = {
        ...normalizedLayoutState!._raw,
        canvas: s.def.canvas,
        frames: s.def.frames,
        maskUrl: s.def.maskUrl,
        maskOnExport: s.def.maskOnExport,
        frameMaskUrl: s.def.frameMaskUrl,
        artworkMaskUrl: s.def.artworkMaskUrl,
      };
      // A part-filled spread keeps its photo's edits: the identity merge
      // reuses them for the photo already there.
      const canvases = await generateCanvasesForLayout(pageLayout, pageFiles, s.globalFitMode, s.canvases);
      updated.push({ ...s, files: pageFiles, canvases });
    }
    // The photos were drawn after awaits, while the page stayed usable. If the
    // page count changed meanwhile this pick is dropped rather than written
    // over the new pages; otherwise only the pages it filled are written, and
    // only while they still hold the photos planned on (a page edited,
    // replaced or dropped onto meanwhile is left as it now is).
    if (surfaceStatesRef.current.map(s => s.key).join('|') !== surfaceStates.map(s => s.key).join('|')) {
      setIsProcessing(false);
      return;
    }
    const filled = new Map(updated.filter(u => plan.filesFor.has(u.key)).map(u => [u.key, u]));
    const plannedPhotos = new Map(surfaceStates.map(s => [s.key, sidePhotos(s).photos]));
    const unchanged = (s: SurfaceState) => {
      const was = plannedPhotos.get(s.key) ?? [];
      const now = sidePhotos(s).photos;
      return now.length === was.length && now.every((f, i) => f === was[i]) && (s.canvases.length > 0) === (was.length > 0);
    };
    setSurfaceStates(prev => {
      const prevByKey = new Map(prev.map(s => [s.key, s]));
      return updated.map(u => {
        const before = prevByKey.get(u.key);
        if (!before) return u; // a page the extend added (or brought back)
        if (filled.has(u.key)) return unchanged(before) ? u : before;
        return { ...before, def: u.def, label: u.label };
      });
    });
    setBookHiddenPages(hiddenPages);
    setBookPageCount(pageCount);
    // The page's own side, read now (the customer may have opened another
    // page while the photos were drawn), takes its new cards directly.
    const activeKey = activeSurfaceKeyRef?.current ?? activeSurfaceKey;
    const active = filled.get(activeKey);
    const activeNow = surfaceStatesRef.current.find(s => s.key === activeKey);
    if (active && activeNow && unchanged({ ...activeNow, canvases: canvasesRef.current })) {
      skipNextGenerateRef.current = true;
      setFiles(active.files);
      setCanvases(active.canvases);
    }
    setIsProcessing(false);
  };

  // ── Add Photos on a product of separate sides ─────────────────────────────
  // A set of magnets, a front and a back: the pick goes into the print areas
  // that have no photo of their own yet, side by side in order, and a side's
  // photos already there are never touched. Re-dealing the pick over every
  // side used to empty the customer's other sides with no warning
  // (2026-12-01). What does not fit is left out (decision: Kannan) and the
  // notice says how to change a side's photo instead. Nothing here revokes
  // object URLs: the other sides' photos and added images still use theirs.
  const addToOpenSides = async (picked: File[]) => {
    const plan = planAddToSides(surfaceStates, picked);
    // More photos than empty spaces: ask which to use with the same popup as
    // a pick over the order quantity (Keep first N / Choose again), rather
    // than dropping the rest with a notice (Kannan, 2026-12-01). With no
    // space at all there is nothing to choose, so the notice says so.
    if (plan.used > 0 && plan.used < picked.length) {
      setOverRoom(plan.used);
      setPendingOverFiles(picked);
      return;
    }
    showSidesNotice(addToSidesNotice(picked.length, plan.used, plan.sidesFilled, plan.hadPhotos));
    if (plan.used === 0) return;
    const used = picked.slice(0, plan.used);

    setColorWarning(null);
    const colorSpaces = await Promise.all(used.map(f => detectJpegColorSpace(f)));
    const cmykFiles = used.filter((_, i) => colorSpaces[i] === 'CMYK');
    if (cmykFiles.length > 0) {
      setColorWarning(
        `${cmykFiles.length === 1 ? `"${cmykFiles[0].name}"` : `${cmykFiles.length} files`} use CMYK colour (ISOCoated). Colours may shift — convert to sRGB for accurate on-screen preview.`
      );
    }

    setIsProcessing(true);
    setError(null);
    const built = new Map<string, { files: File[]; canvases: CanvasItem[] }>();
    for (const s of surfaceStates) {
      const sideFiles = plan.filesFor.get(s.key);
      if (!sideFiles) continue;
      const surfaceLayout = {
        ...normalizedLayoutState!._raw,
        canvas: s.def.canvas,
        frames: s.def.frames,
        maskUrl: s.def.maskUrl,
        maskOnExport: s.def.maskOnExport,
        frameMaskUrl: s.def.frameMaskUrl,
        artworkMaskUrl: s.def.artworkMaskUrl,
      };
      // A part-filled side keeps its photo's edits: the identity merge reuses
      // them for the photo already there.
      const canvases = await generateCanvasesForLayout(surfaceLayout, sideFiles, s.globalFitMode, s.canvases);
      built.set(s.key, { files: sideFiles, canvases });
    }
    // Written only to the sides this pick filled, and only while they still
    // hold the photos planned on: a side that gained a photo meanwhile (its
    // own picker, a second pick) is left as it now is.
    const plannedPhotos = new Map(surfaceStates.map(s => [s.key, sidePhotos(s).photos]));
    const hadCard = new Set(surfaceStates.filter(s => s.canvases.length > 0).map(s => s.key));
    const unchanged = (s: SurfaceState) => {
      const was = plannedPhotos.get(s.key) ?? [];
      const now = sidePhotos(s).photos;
      return now.length === was.length && now.every((f, i) => f === was[i]) && (s.canvases.length > 0) === hadCard.has(s.key);
    };
    setSurfaceStates(prev => prev.map(s => {
      const next = built.get(s.key);
      return next && unchanged(s) ? { ...s, ...next } : s;
    }));
    // The page's own side, read now (the customer may have opened another
    // side while the photos were drawn), takes its new cards directly.
    const activeKey = activeSurfaceKeyRef?.current ?? activeSurfaceKey;
    const active = built.get(activeKey);
    const activeNow = surfaceStatesRef.current.find(s => s.key === activeKey);
    if (active && activeNow && unchanged({ ...activeNow, canvases: canvasesRef.current })) {
      skipNextGenerateRef.current = true;
      setFiles(active.files);
      setCanvases(active.canvases);
    }
    setIsProcessing(false);
  };

  // ── Per-frame photo replace (Phase 3) ─────────────────────────────────────
  // Replaces the photo of exactly one card, in that card (placePhotoOnCard).
  // Also the way back for "Photo not on this device — tap to add" after a
  // design is restored without its photo.
  const requestReplacePhoto = (canvasIdx: number, frameIdx: number, surfaceKey: string | null = null) => {
    setPendingReplace({ canvasIdx, frameIdx, surfaceKey });
    replacePhotoInputRef.current?.click();
  };

  const handleReplaceFileSelected = async (file: File) => {
    if (!pendingReplace) return;
    const { canvasIdx, frameIdx, surfaceKey } = pendingReplace;
    setPendingReplace(null);
    // A single slot can only ever take one photo — single-select picker.
    const [expandedFile] = await expandPdfPages([file], { maxSelectable: 1 });
    if (!expandedFile) return; // PDF picker was cancelled
    file = expandedFile;
    const wasHeic = await isHeicPhoto(file);
    if (wasHeic) setHeicConverting(true);
    try {
      file = await convertHeicFileIfNeeded(file, serverHeicConvert);
    } catch (err) {
      setUnsupportedWarning(err instanceof Error ? err.message : `"${file.name}" couldn't be converted.`);
      return;
    } finally {
      if (wasHeic) setHeicConverting(false);
    }
    if (!isAllowedImageFile(file)) {
      setUnsupportedWarning(unsupportedFilesMessage([file]));
      return;
    }
    if (!(await isImageComplete(file))) {
      setError('That image appears incomplete — please re-export it and try again.');
      return;
    }
    await placePhotoOnCard(canvasIdx, frameIdx, file, surfaceKey);
  };

  // A photo for one card goes INTO that card (card-photos.ts): the print area
  // gets the photo with a fresh turn and crop, and the card's other print
  // areas, its text, colours, Fit or Cover and blur, and every other card,
  // stay as they are. The page's photo list is then written back from the
  // cards and marked as already on them (files-on-cards.ts), so nothing
  // rebuilds the cards from it.
  //
  // It used to write the photo into the list at the card's position and let
  // every card be rebuilt from the list. A rebuilt card starts without its
  // text and colours, so Replace Photo wiped them. And after a restore the
  // list has no entry for a card whose photo is not on this device, so the
  // position was another card's and the waiting cards were left out of the
  // rebuild: a photo picked for one card deleted or blanked others
  // (production, 2026-12-05).
  //
  // Reading and drawing the photo takes a moment, so the progress card is
  // shown (it blocks the page, as the old rebuild's did) and the card is
  // found again by what it holds before anything is written (locateCard):
  // if it has gone meanwhile, nothing is.
  const placePhotoOnCard = async (canvasIdx: number, frameIdx: number, file: File, surfaceKey: string | null = null) => {
    let busy = false;
    try {
      const side = surfaceKey ? surfaceStates.find(x => x.key === surfaceKey) : undefined;
      if (surfaceKey && !side) return;
      const cardsNow = () => (side ? surfaceStatesRef.current.find(x => x.key === surfaceKey)?.canvases ?? side.canvases : canvasesRef.current);
      const card = cardsNow()[canvasIdx];
      if (side && !card?.frames[frameIdx]) {
        // A side with no photo yet has nothing to keep: its card is built
        // from the side's own photo list, as Add Photos builds it.
        const nextFiles = [...side.files];
        nextFiles[frameIdx] = file;
        const canvases = await generateCanvasesForLayout(side.def, nextFiles, side.globalFitMode, side.canvases);
        setSurfaceStates(prev => prev.map(x => x.key === surfaceKey ? { ...x, files: nextFiles, canvases } : x));
        if (surfaceKey === (activeSurfaceKeyRef?.current ?? activeSurfaceKey)) {
          skipNextGenerateRef.current = true;
          setFiles(nextFiles);
          setCanvases(canvases);
        }
        return;
      }
      if (!card) return;
      const target = card.frames[frameIdx];
      busy = true;
      setIsProcessing(true);
      setError(null);
      setRenderProgress({ current: 0, total: 1 });
      const layoutDef = side ? side.def : layout;
      const frames = await fillFrames(card, frameIdx, (slot, old) => buildFrame(layoutDef, file, slot, old?.fitMode || (side ? side.globalFitMode : globalFitModeRef.current)));
      const at = locateCard(cardsNow(), card, canvasIdx, target);
      if (at < 0) return;
      const drawn = { ...cardsNow()[at], frames, dataUrl: null };
      const dataUrl = await renderCanvas(drawn, side ? { thumbnail: true, layoutOverride: side.def } : { thumbnail: true });
      // The cards as they are after the wait, the photo put into its card.
      const put = (list: CanvasItem[]): CanvasItem[] => {
        const k = locateCard(list, card, canvasIdx, target);
        return k < 0 ? list : list.map((c, i) => (i === k ? { ...c, frames, dataUrl } : c));
      };
      const updated = put(cardsNow());
      if (updated === cardsNow()) return;
      const photos = photosOnCards(updated);
      if (side) {
        const sideFiles = markFilesOnCards([...new Set(photos)]);
        setSurfaceStates(prev => prev.map(x => x.key === surfaceKey ? { ...x, files: sideFiles, canvases: put(x.canvases) } : x));
        if (surfaceKey === (activeSurfaceKeyRef?.current ?? activeSurfaceKey)) {
          setFiles(sideFiles);
          setCanvases(prev => put(prev));
        }
      } else {
        setFiles(markFilesOnCards(photos));
        setCanvases(prev => put(prev));
      }
    } catch (err) {
      console.error(err);
      setError('Failed to process images');
    } finally {
      if (busy) {
        setIsProcessing(false);
        setRenderProgress(null);
      }
    }
  };

  /** `cards` are the ones left after others were removed: a print area still
   *  repeating a photo that went with them shows the card's own photo instead.
   *  Every other photo keeps its place and crop. Behind the progress card, and
   *  written onto the cards as they are after the wait. */
  const refillStrayRepeats = async (cards: CanvasItem[]) => {
    setIsProcessing(true);
    setError(null);
    setRenderProgress({ current: 0, total: 1 });
    try {
      const fills = await Promise.all(cards.flatMap((card, hint) => {
        const own = ownPhoto(card);
        const strays = strayRepeats(card, cards);
        if (!own?.originalFile || !strays.length) return [];
        const file = own.originalFile;
        return [Promise.all(strays.map(async i => {
          const old = card.frames[i];
          return [i, frameWithPhoto(old, await buildFrame(layout, file, old.id, old.fitMode || globalFitModeRef.current), true)] as const;
        })).then(areas => ({ card, hint, own, areas: new Map(areas) }))];
      }));
      const put = (list: CanvasItem[], pictures?: Array<string | null>) => fills.reduce((now, { card, hint, own, areas }, n) => {
        const k = locateCard(now, card, hint, own);
        return k < 0 ? now : now.map((c, i) => (i !== k ? c : {
          ...c,
          frames: c.frames.map((f, j) => (samePhotoFrame(f, card.frames[j] ?? f) && areas.get(j)) || f),
          dataUrl: pictures ? pictures[n] : null,
        }));
      }, list);
      const drawn = put(canvasesRef.current);
      const pictures = await Promise.all(fills.map(({ card, hint, own }) => {
        const at = drawn[locateCard(drawn, card, hint, own)];
        return at ? renderCanvas(at, { thumbnail: true }) : null;
      }));
      setCanvases(prev => put(prev, pictures));
    } catch (err) {
      console.error(err);
      setError('Failed to process images');
    } finally {
      setIsProcessing(false);
      setRenderProgress(null);
    }
  };

  // Re-pick confirm (Phase 3 — ask before discarding edits). Mirrors the
  // pendingOverFiles pattern: hold the selection, show a modal, re-enter on
  // confirm with the guard ref set so we don't re-prompt.
  const handleRepickConfirm = (proceed: boolean) => {
    if (!pendingRepick) return;
    const { files: held, base } = pendingRepick;
    setPendingRepick(null);
    if (proceed) {
      repickConfirmedRef.current = true;
      void processSelectedFiles(held, base);
    }
  };

  // ── Qty: fill with user-chosen duplicates from picker ─────────────────────
  const handleFillWithPicked = () => {
    if (!qtyUnder || pickerSelected.size === 0) return;
    const needed = qtyUnder.needed - files.length;
    const picks = Array.from(pickerSelected).slice(0, needed).map(i => files[i]);
    // Pad with auto-cycling if picker selection was fewer than needed
    const filled = [...files, ...picks];
    if (filled.length < qtyUnder.needed) {
      for (let i = 0; filled.length < qtyUnder.needed; i++) filled.push(files[i % files.length]);
    }
    // Deliberate duplication — exempt from the duplicate-fill warning.
    filled.forEach(f => intentionalDupesRef.current.add(duplicateFingerprint(f)));
    setQtyUnder(null);
    setShowAutoFillPicker(false);
    setPickerSelected(new Set());
    void commitPhotos(filled, files);
  };

  // ── Qty: over-upload — hard cap, keep-first-N or discard ──────────────────
  // `keepFirst` trims the selection down to the ordered quantity; otherwise the
  // whole pick is dropped and the existing photos are left untouched so the
  // customer can choose a different set. Neither branch can produce a selection
  // larger than orderQty — that is the point of the cap.
  const handleOverConfirm = (keepFirst: boolean) => {
    if (pendingOverFiles && overRoom !== null) {
      const held = pendingOverFiles;
      setPendingOverFiles(null);
      setOverRoom(null);
      if (keepFirst) void addToOpenSides(held.slice(0, overRoom));
      else uploadInputRef.current?.click();
      return;
    }
    if (!pendingOverFiles || orderQty === null) return;
    if (keepFirst) {
      const { all, base } = onLatestPhotos(pendingOverFiles, overBaseRef.current);
      void commitPhotos(all.slice(0, orderQty), base);
    } else {
      // "Choose again" promises to let the customer pick exactly the ones
      // they want, but discarding the pick and closing the modal alone left
      // them looking at the same at-quota screen with no visible way to try
      // a different selection — the header's "Add Photos" pill is plain info
      // once quota is met, and the shortfall banner (with its own "Choose
      // which to repeat") only exists while under quota. Reopen the picker
      // immediately so the button actually does what it says.
      uploadInputRef.current?.click();
    }
    setPendingOverFiles(null);
  };

  // ── Incomplete/truncated images — customer chose Keep-anyway or Remove ─────
  const handleTruncatedDecision = (decision: 'keep' | 'remove') => {
    if (!pendingTruncated) return;
    const { all, bad, base } = pendingTruncated;
    setPendingTruncated(null);
    const chosen = decision === 'keep' ? all : all.filter(f => !bad.includes(f));
    if (chosen.length === 0) {
      setUnsupportedWarning(
        `All selected image${bad.length > 1 ? 's were' : ' was'} incomplete and removed — please re-upload.`
      );
      return;
    }
    void processSelectedFiles(chosen, base);
  };

  // ── Book overflow (D3) — customer chose Extend or Keep-as-is ───────────────
  const handleBookOverflowDecision = (decision: 'extend' | 'keep') => {
    if (!pendingBookOverflow) return;
    const { files: held, suggestedCount } = pendingBookOverflow;
    setPendingBookOverflow(null);
    bookOverflowDecidedRef.current = true;
    void processSelectedFiles(held, null, decision === 'extend' ? suggestedCount : undefined);
  };

  return {
    pendingOverFiles, setPendingOverFiles, overRoom, pendingRepick, setPendingRepick, replacePhotoInputRef,
    sidesNotice, dismissSidesNotice: () => showSidesNotice(null),
    pendingTruncated, setPendingTruncated, showAutoFillPicker, setShowAutoFillPicker, pickerSelected, setPickerSelected,
    handleFileChange, requestReplacePhoto, handleReplaceFileSelected, handleRepickConfirm, handleFillWithPicked,
    handleOverConfirm, handleTruncatedDecision, handleBookOverflowDecision, placePhotoOnCard, refillStrayRepeats,
    processSelectedFiles: (all: File[]) => processSelectedFiles(all, null),
  };
}
