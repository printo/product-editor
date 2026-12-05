'use client';

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { getImageSize } from '@/lib/image-utils';
import type { ServerCopy } from '@/lib/server-copy';
import { uploadFile } from '@/lib/upload-utils';
import type { RestoredPhotos } from './restored-photos';
import type { SurfaceState } from './types';

/** Photos uploaded at once in the background. Low on purpose: the customer is
 *  still working, and the submit uploads four at a time. */
const AT_ONCE = 2;
/** A failed upload is tried again after this long, up to MAX_TRIES in all. */
const RETRY_AFTER_MS = 30_000;
const MAX_TRIES = 3;

interface Tracked {
  tries: number;
  /** Queued or uploading. */
  busy: boolean;
}

/** Keeps a copy of every photo in the design on our server, uploaded as it is
 *  added (see lib/server-copy.ts for why). Each upload is the same one the
 *  submit would make, only earlier: the submit joins or reuses it, so a photo
 *  is sent once. A finished copy is recorded in `copiesRef`, keyed by the id
 *  the photo goes by in the design, and `onCopy` asks for a save so the saved
 *  design names it.
 *
 *  Best effort and silent: a photo whose copy cannot be made is simply not
 *  covered, and the submit uploads it as it always did. Photos that are
 *  stand-ins for an original the server already holds are skipped. Who keeps
 *  copies, and the off switch, are the backend's setting (lib/server-copy.ts). */
export function useServerPhotoCopies({
  enabled, off = false, orderId, apiBase, getAuthHeaders, surfaceStates, copiesRef, restoredPhotos, onCopy,
}: {
  enabled: boolean;
  /** The backend's kill switch (`SERVER_PHOTO_COPIES=off`): nothing more is
   *  uploaded, whatever else says yes. Copies already made stay. */
  off?: boolean;
  orderId: string;
  apiBase: string;
  getAuthHeaders: () => Record<string, string>;
  surfaceStates: SurfaceState[];
  copiesRef: MutableRefObject<Map<string, ServerCopy>>;
  restoredPhotos: RestoredPhotos;
  onCopy: () => void;
}) {
  // Once wanted, always wanted: the storage-blocked notice can be dismissed,
  // and photos already copied must not stop being tracked.
  const wantedRef = useRef(false);

  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const trackedRef = useRef(new WeakMap<File, Tracked>());
  const queueRef = useRef<Array<{ fileId: string; file: File }>>([]);
  const runningRef = useRef(0);
  const [retryTick, setRetryTick] = useState(0);

  const latest = useRef({ orderId, apiBase, getAuthHeaders, onCopy });
  useEffect(() => {
    latest.current = { orderId, apiBase, getAuthHeaders, onCopy };
  }, [orderId, apiBase, getAuthHeaders, onCopy]);

  useEffect(() => {
    if (off) {
      // Switched off: forget what is waiting; an upload under way finishes.
      for (const waiting of queueRef.current) {
        const state = trackedRef.current.get(waiting.file);
        if (state) state.busy = false;
      }
      queueRef.current = [];
      wantedRef.current = false;
      return;
    }
    if (enabled) wantedRef.current = true;
    if (!wantedRef.current || !orderId) return;

    const upload = async (fileId: string, file: File) => {
      const state = trackedRef.current.get(file)!;
      const { orderId: order, apiBase: base, getAuthHeaders: auth } = latest.current;
      try {
        const [result, size] = await Promise.all([
          uploadFile(file, base, auth, undefined, order),
          getImageSize(file),
        ]);
        copiesRef.current.set(fileId, { uploadId: result.uploadId, width: size.width, height: size.height });
        state.busy = false;
        if (aliveRef.current) latest.current.onCopy();
      } catch {
        state.tries += 1;
        state.busy = false;
        if (state.tries < MAX_TRIES) {
          setTimeout(() => { if (aliveRef.current) setRetryTick(t => t + 1); }, RETRY_AFTER_MS);
        }
      }
    };

    const pump = () => {
      while (runningRef.current < AT_ONCE && queueRef.current.length) {
        const next = queueRef.current.shift()!;
        runningRef.current += 1;
        void upload(next.fileId, next.file).finally(() => {
          runningRef.current -= 1;
          pump();
        });
      }
    };

    const consider = (fileId: string | undefined, file: File | null | undefined) => {
      if (!fileId || !file) return;
      if (restoredPhotos.isStandIn(file) || restoredPhotos.serverPhotoOf(file)) return;
      if (copiesRef.current.has(fileId)) return;
      let state = trackedRef.current.get(file);
      if (!state) {
        state = { tries: 0, busy: false };
        trackedRef.current.set(file, state);
      }
      if (state.busy || state.tries >= MAX_TRIES) return;
      state.busy = true;
      queueRef.current.push({ fileId, file });
    };

    for (const surface of surfaceStates) {
      for (const card of surface.canvases) {
        card.frames.forEach(f => consider(f.fileId, f.originalFile));
        card.overlays.forEach(o => {
          if (o.type === 'image' && o.source === 'local') consider(o.fileId, o.originalFile);
        });
      }
    }
    pump();
  }, [enabled, off, orderId, surfaceStates, retryTick, copiesRef, restoredPhotos]);
}
