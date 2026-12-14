'use client';

import { randomId } from '@/lib/random-id';
import { COVER_BACK, COVER_FRONT, isCoverKey, nonCoverSurfaces, sideCount } from '@/lib/calendar-covers';
import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { CalendarTheme, CalendarType } from '@/types/calendar';
import { isAllowedImageFile, unsupportedFilesMessage, uploadFiles } from '@/lib/upload-utils';
import { getCanvasSpec, type CanvasSpec } from '@/lib/layout-utils';
import { needsRasterForPrint, overlayRasterSize, rasterFileName, rasterizeSvgUrl } from '@/lib/icon-raster';
import { ownIconUrl } from '@/lib/icon-source';
import { formatWait, isLostLocalImage } from './editor-utils';
import type { CanvasItem, FrameState, ImageOverlay, Overlay, SurfaceState } from './types';
import type { RestoredPhotos, RestoredPhotoStatus } from './restored-photos';
import type { FileIdOf } from './useDesignPersistence';

type Setter<T> = Dispatch<SetStateAction<T>>;

/** The design rides the submit only for a later restore, so it must never be
 *  what makes the request too large to accept (the server refuses a body over
 *  10 MB before any view runs). Past this size the photo ids still go; the
 *  order then restores as its photos alone. Ordinary designs are a few hundred
 *  kilobytes at most. */
export const MAX_RESTORE_STATE_CHARS = 2 * 1024 * 1024;

/** Save & Continue (embed) and Download (dashboard): upload every photo,
 *  submit the render job, then tell the storefront (embed) or poll and
 *  download the ZIP (dashboard). Holds the submit-side state: the progress
 *  label, the include-uploads choice, the disclaimer tick and the embed's
 *  submitted panel. */
export function useServerRender({
  layout, layoutName, embedToken, parentOrigin, apiBase, getAuthHeaders, orderId, surfaceStates, canvases, activeSurfaceKey, urlOrientation,
  isCalendarProduct, calendarTheme, calendarType, genzPalette, calendarCells, isBookProduct, bookPageCount,
  qtyNeeded, totalUploadedCount, setIsDownloading, setShowDownloadModal, setRenderProgress, setError,
  buildEditorState, fileIdByFileRef, restoredPhotos, restoredPhotoStatus,
}: {
  layout: any;
  layoutName: string;
  /** Dashboard orientation toggle (`?orientation=`); never set in the embed. */
  urlOrientation?: 'portrait' | 'landscape' | null;
  embedToken: string | null;
  parentOrigin: string;
  apiBase: string;
  getAuthHeaders: () => Record<string, string>;
  orderId: string;
  surfaceStates: SurfaceState[];
  canvases: CanvasItem[];
  activeSurfaceKey: string;
  isCalendarProduct: boolean;
  calendarTheme: CalendarTheme;
  calendarType: CalendarType;
  genzPalette: string | undefined;
  calendarCells: Record<string, any[]>;
  isBookProduct: boolean;
  bookPageCount: number;
  qtyNeeded: number;
  totalUploadedCount: number;
  setIsDownloading: Setter<boolean>;
  setShowDownloadModal: Setter<boolean>;
  setRenderProgress: Setter<{ current: number; total: number } | null>;
  setError: Setter<string | null>;
  /** The design as the editor holds it now (useAutosaveAndRestore). Sent with
   *  the submit so the uploads ZIP can carry `restore.json`. */
  buildEditorState?: (fileIdOf?: FileIdOf) => Record<string, unknown>;
  /** The id each stored photo goes by in the saved design. */
  fileIdByFileRef?: MutableRefObject<WeakMap<File, string>>;
  /** Photos of a restored design: previews standing in for originals our
   *  server already holds. They are submitted by that upload's id and never
   *  uploaded themselves (restored-photos.ts). */
  restoredPhotos?: RestoredPhotos;
  /** Restored photos still on their way, or that could not be loaded. */
  restoredPhotoStatus?: ReadonlyMap<string, RestoredPhotoStatus>;
}) {
  const [serverRenderLabel, setServerRenderLabel] = useState<string | null>(null);
  // Include the customer's original uploads in the download ZIP — OFF by default
  // so the archive is just mock + print (much smaller/faster). The ref mirrors
  // it for the async download-URL builder below.
  const [includeUploads, setIncludeUploads] = useState(false);
  const includeUploadsRef = useRef(false);
  const [disclaimerChecked, setDisclaimerChecked] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // Job id behind the embed post-submit status panel (Phase 3).
  const [submittedJobId, setSubmittedJobId] = useState<string | null>(null);
  // One PNG per icon and print size, kept so a retried submit sends the same
  // File again and upload-utils can skip what already went up.
  const iconRastersRef = useRef(new Map<string, Promise<File>>());

  const rasterForPrint = (ov: ImageOverlay, canvas: CanvasSpec | null | undefined): Promise<File> => {
    const { width, height } = overlayRasterSize(ov, canvas);
    const key = `${ov.src}|${width}x${height}`;
    let raster = iconRastersRef.current.get(key);
    if (!raster) {
      // From our own copy of the icon, never from Iconify (lib/icon-source.ts).
      raster = rasterizeSvgUrl(ownIconUrl(ov.src), width, height, rasterFileName(ov.label));
      iconRastersRef.current.set(key, raster);
      raster.catch(() => iconRastersRef.current.delete(key));
    }
    return raster;
  };

  // All exports go through the server-side pipeline (Celery + Pillow at 300 DPI).
  // The previous "≤20 canvases → render in browser, JSZip" optimisation was
  // removed in v1.8 — uniform contract, predictable progress UI, and the
  // server pipeline is faster on big jobs while the small-job overhead
  // (~10–20 s of upload + poll) is acceptable.
  const executeServerRender = async () => {
    setIsDownloading(true);
    // Embed customers get plain product wording; the dashboard keeps the
    // operational labels staff rely on to tell a slow upload from a slow
    // render. The work is identical either way — only the copy differs.
    setServerRenderLabel(embedToken ? 'Saving your design…' : 'Preparing upload…');
    setRenderProgress({ current: 0, total: 100 });
    try {
      // 1. Collect all canvases in order across all surfaces. A surface the
      // customer left EMPTY is included as one blank canvas (null upload_ids)
      // rather than dropped: dropping it used to make the engine render that
      // surface with the other surface's photos (Phase 3 wrong-print fix) —
      // now it prints blank and the pre-submit warning tells the customer so.
      const canvasesOfSurface = (s: SurfaceState) =>
        s.canvases.length > 0
          ? s.canvases.map(c => ({ ...c, surfaceKey: s.key }))
          : [{
              id: 0,
              frames: (s.def.frames || [{ }]).map((_, fi) => ({
                id: fi,
                originalFile: null,
                offset: { x: 0, y: 0 },
                scale: 1,
                rotation: 0,
                fitMode: s.globalFitMode,
              })) as FrameState[],
              overlays: [] as Overlay[],
              bgColor: '#ffffff',
              paperColor: '#ffffff',
              dataUrl: null,
              surfaceKey: s.key,
            }];
      // A calendar's cover sheets go in the payload under their own surface
      // keys, front ahead of the months and back after them; the server takes
      // them out of the month slicing (services/calendar_covers.py). A cover
      // the customer left empty prints blank, like an empty side.
      const coverSurfaces = surfaceStates.filter(s => isCoverKey(s.key));
      const mainSurface = nonCoverSurfaces(surfaceStates)[0];
      // `canvases` mirrors the ACTIVE surface; at submit that is the month one.
      const monthCanvases = isCoverKey(activeSurfaceKey) ? (mainSurface?.canvases ?? []) : canvases;
      const allCanvases = sideCount(surfaceStates) > 1
        ? surfaceStates.flatMap(canvasesOfSurface)
        // Send the REAL surface key, not a literal 'canvas'. For a single
        // surface of a type:product layout (e.g. a ?surfaces=front view of a
        // 2-sided product) the engine's per-surface grouping keys off this;
        // the literal matched no surface and printed every side blank. Legacy
        // type:single layouts fall back to 'canvas', which the engine ignores.
        : [
            ...coverSurfaces.filter(s => s.key === COVER_FRONT).flatMap(canvasesOfSurface),
            ...monthCanvases.map(c => ({ ...c, surfaceKey: mainSurface?.key ?? activeSurfaceKey ?? 'canvas' })),
            ...coverSurfaces.filter(s => s.key === COVER_BACK).flatMap(canvasesOfSurface),
          ];

      // 2. Collect unique File objects in frame order, then any local
      //    image-overlay files (stickers the customer uploaded) so they upload
      //    in the same batch and the server can resolve them for the print.
      const allFiles: File[] = [];
      const seenFiles = new Set<File>();
      for (const c of allCanvases) {
        for (const frame of c.frames) {
          if (frame.originalFile && !seenFiles.has(frame.originalFile)) {
            seenFiles.add(frame.originalFile);
            allFiles.push(frame.originalFile);
          }
        }
        for (const ov of c.overlays) {
          if (ov.type === 'image' && ov.originalFile && !seenFiles.has(ov.originalFile)) {
            seenFiles.add(ov.originalFile);
            allFiles.push(ov.originalFile);
          }
        }
      }

      // Guard: a frame that once held a photo (it carries a persisted fileId)
      // but whose File did not rehydrate this session (originalFile === null)
      // would submit an empty slot. Rather than silently ship an incomplete
      // design, block the submit and name the photos to re-upload. This closes
      // the client side of the silent wrong-print bug (the backend now renders
      // such a slot blank instead of shifting other photos into it).
      // An added image in the same state is worse: it would go out under its
      // browser-only fileId, which the print can't resolve, and be left out
      // with nothing but a worker log line. It is blocked the same way.
      // A restored design whose photos are still arriving is not a design with
      // lost photos: say so, and let the customer try again in a moment.
      const stillArriving = allCanvases.some(c =>
        c.frames.some(f => f.fileId && !f.originalFile && restoredPhotoStatus?.get(f.fileId) === 'arriving') ||
        c.overlays.some(o => o.type === 'image' && o.fileId && !o.originalFile && restoredPhotoStatus?.get(o.fileId) === 'arriving'));
      if (stillArriving) {
        setError('Your photos are still loading. Please wait a moment and try again.');
        return;
      }

      const lostFrames: string[] = [];
      const lostImages: string[] = [];
      allCanvases.forEach((c, ci) => {
        // A single-sided design names its cards "Image N" on screen.
        const page = allCanvases.length <= 1 ? ''
          : sideCount(surfaceStates) > 1 ? `page ${ci + 1}, ` : `Image ${ci + 1}, `;
        c.frames.forEach((frame, fi) => {
          if ((frame.fileId || frame.fileName) && !frame.originalFile) {
            lostFrames.push(`${page}photo ${fi + 1}`);
          }
        });
        c.overlays.forEach((ov) => {
          if (ov.type === 'image' && isLostLocalImage(ov)) {
            lostImages.push(`${page}${ov.label ? `"${ov.label}"` : 'added image'}`);
          }
        });
      });
      const lost = [...lostFrames, ...lostImages];
      if (lost.length > 0) {
        const count = (n: number, noun: string) => `${n} ${noun}${n > 1 ? 's' : ''}`;
        const what = [
          lostFrames.length > 0 ? count(lostFrames.length, 'photo') : null,
          lostImages.length > 0 ? count(lostImages.length, 'added image') : null,
        ].filter(Boolean).join(' and ');
        const shown = lost.slice(0, 3).join('; ');
        const more = lost.length > 3 ? `, and ${lost.length - 3} more` : '';
        setError(
          `${what} could not be loaded (${shown}${more}). Please add ` +
          `${lost.length > 1 ? 'them' : 'it'} again here before continuing so your print ` +
          `matches your design.`,
        );
        return;
      }

      // Icons are remote SVGs the print can't open: draw each to a PNG at its
      // print size and upload it with the photos (see icon-raster.ts). One
      // that can't be drawn blocks the submit rather than printing without it.
      const iconRasters = new Map<Overlay, File>();
      const rasterJobs = allCanvases.flatMap(c => {
        const canvasSpec = surfaceStates.find(s => s.key === c.surfaceKey)?.def?.canvas ?? getCanvasSpec(layout);
        return c.overlays.map(ov => ov.type === 'image' && needsRasterForPrint(ov)
          ? rasterForPrint(ov, canvasSpec).then(
              file => { iconRasters.set(ov, file); return null; },
              () => ov.label || ov.src,
            )
          : null);
      });
      const failedIcons = (await Promise.all(rasterJobs)).filter((f): f is string => Boolean(f));
      if (failedIcons.length > 0) {
        const shown = failedIcons.slice(0, 3).join('; ');
        const more = failedIcons.length > 3 ? `, and ${failedIcons.length - 3} more` : '';
        setError(
          `${failedIcons.length} icon${failedIcons.length > 1 ? 's' : ''} could not be ` +
          `prepared for print (${shown}${more}). Check your connection and try again, ` +
          `or remove ${failedIcons.length > 1 ? 'them' : 'it'}.`,
        );
        return;
      }
      for (const file of iconRasters.values()) {
        if (!seenFiles.has(file)) {
          seenFiles.add(file);
          allFiles.push(file);
        }
      }

      if (allFiles.length === 0 && !layout?.vectorOutput) {
        setError('No files to upload for server render.');
        return;
      }

      // Block unsupported types before uploading so the failure names the file
      // (e.g. a .svg restored from a prior session) instead of surfacing the
      // backend's cryptic "Upload complete failed for …" mid-batch.
      // A restored photo is on screen as a preview of an original our server
      // holds; the preview itself must never be what prints. Those go by the
      // server's upload id and are left out of the upload. One marked as a
      // preview with no upload on record stops the submit here.
      if (restoredPhotos && restoredPhotos.standInWithoutUpload(allFiles).length > 0) {
        setError('Some photos from your earlier order are not ready yet. Please reload the page and try again.');
        return;
      }
      const filesToUpload = allFiles.filter(f => !restoredPhotos?.serverPhotoOf(f));

      const badFiles = filesToUpload.filter(f => !isAllowedImageFile(f));
      if (badFiles.length > 0) {
        setError(unsupportedFilesMessage(badFiles));
        return;
      }

      // 3. Upload files — progress 0–60%
      setServerRenderLabel(embedToken ? 'Saving your photos…' : 'Uploading files…');
      const uploadResults = await uploadFiles(
        filesToUpload,
        apiBase,
        getAuthHeaders,
        (completed, total) => {
          setRenderProgress({ current: Math.round((completed / total) * 60), total: 100 });
        },
        orderId,
      );

      const uploadIdOf = (file: File | null | undefined): string | null =>
        (file ? restoredPhotos?.serverPhotoOf(file)?.uploadId ?? uploadResults.get(file)?.uploadId : null) ?? null;

      // 4. Build render payload: canvases → frames → upload_id + per-frame transforms
      setServerRenderLabel(embedToken ? 'Finishing up…' : 'Submitting render job…');
      setRenderProgress({ current: 65, total: 100 });

      const canvasesPayload = allCanvases.map((c, canvasIdx) => ({
        canvas_index: canvasIdx,
        surface_key: c.surfaceKey,
        // Phase 2 (WYSIWYG): carry the customer's canvas background + paper mat
        // colours so the print matches the preview (engine defaulted to white).
        bg_color: c.bgColor ?? null,
        paper_color: c.paperColor ?? null,
        frames: c.frames.map((frame, frameIdx) => {
          return {
            frame_index: frameIdx,
            upload_id: uploadIdOf(frame.originalFile),
            offset_x: frame.offset.x,
            offset_y: frame.offset.y,
            scale: frame.scale,
            rotation: frame.rotation,
            fit_mode: frame.fitMode,
            // WYSIWYG extras. Fill sides (contain-only). Captions are a
            // per-template opt-in (layout.frameCaptionsEnabled), OFF by default,
            // so we never carry a caption into the print for a product that
            // wasn't designed for one — even if stale state has one set.
            fill_style: frame.fillStyle ?? null,
            caption: layout?.frameCaptionsEnabled ? (frame.caption?.trim() || null) : null,
            caption_enabled: Boolean(layout?.frameCaptionsEnabled && frame.captionEnabled),
          };
        }),
        // Phase 2 (WYSIWYG): carry text / shape / image overlays into the print.
        // The engine already renders them (services/overlay_renderer.py); they
        // were just never sent. Shapes already match the backend union. Drop the
        // non-serialisable File; set fileId to the server upload id (of the
        // customer's own image, or of an icon's PNG) so the backend can
        // resolve the bytes, and drop a local overlay's (revoked) blob src.
        // Other overlays keep their src; the print never fetches a URL.
        overlays: c.overlays.map((ov) => {
          if (ov.type !== 'image') return ov;
          const file = ov.originalFile ?? iconRasters.get(ov);
          const rest: Record<string, unknown> = { ...ov };
          delete rest.originalFile;
          rest.fileId = uploadIdOf(file) ?? ov.fileId ?? null;
          rest.src = ov.source === 'local' ? null : ov.src;
          return rest;
        }),
      }));

      // For calendar products, attach the product-wide calendar block to every
      // canvas entry. Cells are ONE flat ISO-keyed map (entries belong to
      // dates, not photo canvases) — the server merges duplicates
      // idempotently and each month's renderer draws only its own dates.
      if (isCalendarProduct) {
        canvasesPayload.forEach((c) => {
          Object.assign(c, {
            calendar: {
              themePreset: calendarTheme,
              calendarType,
              genzPalette,
              cells: calendarCells,
            },
          });
        });
      }

      // For book products, attach the customer's chosen page count (D2) so
      // the engine's materialize_pages() produces the SAME page count the
      // customer edited — `_extract_book_state` reads this the same way
      // `_extract_calendar_state` reads the calendar block above. No
      // pageOverrides here — that's the ops escape hatch (bespoke per-page
      // content authored on the template), never customer-editable.
      if (isBookProduct) {
        canvasesPayload.forEach((c) => {
          Object.assign(c, { book: { pageCount: bookPageCount } });
        });
      }

      // What a later restore needs (restore.json in the uploads ZIP): the
      // design as it stands, and the id each uploaded photo goes by in it. A
      // photo whose id has not reached the design yet (its browser copy is
      // still being stored, or storage is blocked) gets one here, and the
      // snapshot is built with the same ids, so the two always agree. Icon
      // PNGs made for the print are not listed: the design names an icon by
      // its address.
      let restore: { editor_state?: Record<string, unknown>; files: Array<{ file_id: string; upload_id: string }> } | undefined;
      if (buildEditorState) {
        const fileIds = new Map<File, string>();
        const idFor = (file: File): string => {
          let id = fileIds.get(file);
          if (!id) {
            id = fileIdByFileRef?.current.get(file) ?? randomId();
            fileIds.set(file, id);
          }
          return id;
        };
        const files: Array<{ file_id: string; upload_id: string }> = [];
        const listed = new Set<File>();
        const list = (file: File | null | undefined) => {
          const uploadId = uploadIdOf(file);
          if (!file || !uploadId || listed.has(file)) return;
          listed.add(file);
          files.push({ file_id: idFor(file), upload_id: uploadId });
        };
        for (const c of allCanvases) {
          c.frames.forEach(frame => list(frame.originalFile));
          c.overlays.forEach(ov => { if (ov.type === 'image') list(ov.originalFile); });
        }
        const editorState = buildEditorState(idFor);
        const fits = JSON.stringify(editorState).length <= MAX_RESTORE_STATE_CHARS;
        restore = { ...(fits ? { editor_state: editorState } : {}), files };
      }

      const renderRes = await fetch(`${apiBase}/editor/render`, {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          layout_name: layoutName,
          order_id: orderId,
          // Dashboard toggle only; the embed's orientation lives on its session.
          ...(urlOrientation ? { orientation: urlOrientation } : {}),
          canvases: canvasesPayload,
          // True when the pre-submit modal showed QtyShortfallWarning and the
          // customer submitted anyway. The server recounts the photos itself
          // and only forwards this flag in the webhook's qty_summary.
          qty_shortfall_acknowledged: qtyNeeded > 0 && totalUploadedCount < qtyNeeded,
          ...(restore ? { restore } : {}),
        }),
      });

      if (!renderRes.ok) {
        const err = await renderRes.json().catch(() => ({}));
        throw new Error(err.detail ?? `Render job submission failed: ${renderRes.status}`);
      }

      const { job_id, order_id: serverOrderId } = await renderRes.json();

      // 5. Embed path: fire postMessage, then show the LIVE status panel
      // (Phase 3 — no more dead-end): the overlay polls render-status via the
      // embed proxy, surfaces queued/rendering/done/failed honestly, and
      // offers a way back into the editor.
      if (embedToken) {
        window.parent.postMessage({
          type: 'pe:render_job',
          jobId: job_id,
          orderID: serverOrderId || orderId,
        }, parentOrigin);
        setSubmittedJobId(job_id);
        setSubmitted(true);
        return;
      }

      // 6. Direct/admin path: poll render-status until done.
      // Exponential backoff: starts at 2 s, doubles to 10 s cap, with ±20%
      // jitter so concurrent jobs don't synchronise their polls. A 10-min
      // render now triggers ~50 requests instead of the previous 150.
      setServerRenderLabel('Rendering on server…');
      setRenderProgress({ current: 70, total: 100 });

      const POLL_DEADLINE = Date.now() + 10 * 60 * 1000; // 10 minutes
      let pollDelay = 2000;
      let pollCount = 0;
      while (Date.now() < POLL_DEADLINE) {
        const jitter = 0.8 + Math.random() * 0.4; // 0.8x - 1.2x
        await new Promise(r => setTimeout(r, Math.round(pollDelay * jitter)));
        pollDelay = Math.min(pollDelay * 1.5, 10000);
        pollCount += 1;

        const statusRes = await fetch(`${apiBase}/render-status/${job_id}/`, {
          headers: getAuthHeaders(),
        });
        if (!statusRes.ok) continue;

        const jobStatus = await statusRes.json();

        // Honest wait status (Phase 3): show the REAL queue position/state
        // from RenderStatusView instead of a synthetic "rendering" animation.
        if (jobStatus.status === 'queued') {
          setServerRenderLabel(
            jobStatus.estimated_wait_seconds != null
              ? `Queued — about ${formatWait(jobStatus.estimated_wait_seconds)} wait`
              : 'Queued…'
          );
          setRenderProgress({ current: 70, total: 100 });
          continue;
        }
        if (jobStatus.status === 'processing') {
          setServerRenderLabel('Rendering your print files…');
        }

        if (jobStatus.status === 'completed') {
          setServerRenderLabel('Downloading…');
          setRenderProgress({ current: 100, total: 100 });

          // Trigger a native browser download instead of fetch+blob.
          // For 200-photo jobs the ZIP is 500–700 MB — buffering that into
          // a JS Blob via `await dlRes.blob()` pushes the browser tab past
          // its heap budget AND fights Cloudflare's 100 s time-to-first-
          // byte limit. A `<a download>` navigation streams chunks
          // straight to disk via the browser's native download manager
          // (its own progress UI included). The internal proxy already
          // forwards Content-Disposition from Django so the saved
          // filename is correct without us having to set the `download`
          // attribute. Cookie auth flows through navigation just like fetch.
          const downloadUrl = `${apiBase}/jobs/${job_id}/download/?include_uploads=${includeUploadsRef.current ? '1' : '0'}`;
          const a = document.createElement('a');
          a.href = downloadUrl;
          a.rel = 'noopener';
          // download attr is a hint — Content-Disposition from upstream wins
          // when present (Django sends "<layout>-<short-id>.zip"). This is just
          // the fallback name if that header is ever stripped.
          a.download = `${layout?.name || layoutName}.zip`;
          // Detached on purpose: a link needn't be in the document to download.
          a.click();
          return;
        }

        if (jobStatus.status === 'failed') {
          throw new Error(jobStatus.error || 'Server render failed');
        }

        // Ease progress 70 → 99 while rendering (cap at poll #15 so the bar
        // doesn't stall when polls slow down due to backoff).
        setRenderProgress({ current: Math.min(99, 70 + Math.min(pollCount, 15) * 2), total: 100 });
      }

      throw new Error('Render job timed out after 10 minutes');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Server render failed.');
    } finally {
      setIsDownloading(false);
      setShowDownloadModal(false);
      setServerRenderLabel(null);
      setRenderProgress(null);
    }
  };

  // Dashboard ZIP download: always server-render. The previous client-side
  // path (in-browser canvas-to-blob → JSZip → downloadBlob) was removed in
  // v1.8 to give all users — regardless of canvas count — the same Celery
  // pipeline. The server pipeline is faster on large batches, more memory-
  // friendly on small ones, and produces identical output. Trade-off: small
  // (≤20 canvas) jobs now incur an upload + poll round-trip (~10–20 s extra
  // on a fast connection) instead of rendering instantly in the browser.
  const executeBatchDownload = async () => {
    const allCanvases = sideCount(surfaceStates) > 1
      ? surfaceStates.flatMap(s => s.canvases)
      : canvases;
    if (allCanvases.length === 0) {
      setError('No canvases to download.');
      return;
    }
    setShowDownloadModal(false);
    return executeServerRender();
  };

  // Embed Save & Continue: always server-render. The Celery render task
  // produces a downloadable ZIP and (when the parent registered a callback at
  // session creation) POSTs the download URL + HMAC-signed payload to the
  // parent's webhook. The iframe additionally fires `pe:render_job` so the
  // parent's frontend can show "your design is being prepared" UX.
  const handleSubmitDesign = async () => {
    const allCanvases = sideCount(surfaceStates) > 1
      ? surfaceStates.flatMap(s => s.canvases)
      : canvases;
    if (allCanvases.length === 0) return;
    return executeServerRender();
  };

  return {
    serverRenderLabel, includeUploads, setIncludeUploads, includeUploadsRef, disclaimerChecked, setDisclaimerChecked,
    submitted, setSubmitted, submittedJobId, setSubmittedJobId, executeBatchDownload, handleSubmitDesign,
  };
}
