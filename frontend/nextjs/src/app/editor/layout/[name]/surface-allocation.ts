/**
 * Photo allocation across the surfaces of a multi-surface product.
 *
 * The multi-surface upload path used to hand every surface exactly ONE photo
 * (`maxFiles = surfaceStates.length`, `[cappedFiles[idx]]`), on the assumption
 * that a surface is always a single physical side holding a single photo. That
 * holds for a laptop sleeve (front / back, one frame each) but not for a book
 * spread, which is one surface with two print areas — so the surface received
 * one photo for two frames, the generator's `% surfaceFiles.length` wrap-around
 * topped the second frame up with the SAME photo, and the spread printed the
 * customer's picture twice. Extra photos were meanwhile discarded by the cap.
 *
 * Allocation is therefore driven by each surface's OWN frame count. Once a
 * surface holds as many photos as it has frames the modulo never wraps, so the
 * repeat-fill behaviour that passport / stamp / 4-up sheets depend on (upload
 * one photo, fill every slot) is left completely untouched — those are
 * single-surface layouts on a different code path.
 *
 * Kept pure and separate from page.tsx so the index arithmetic is unit-testable.
 */

/** Frame count of one surface, floored at 1 (a surface always has a slot). */
export function surfaceFrameCount(def: { frames?: unknown[] } | null | undefined): number {
  return Math.max(1, def?.frames?.length || 1);
}

/** Total photos a product can hold: the sum of every surface's frame count. */
export function totalSurfaceCapacity(
  surfaces: ReadonlyArray<{ def?: { frames?: unknown[] } | null }>,
): number {
  return surfaces.reduce((sum, s) => sum + surfaceFrameCount(s.def), 0);
}

/**
 * Plan which File lands in each frame slot of a surface's canvases.
 *
 * The `%` wrap-around is deliberate and load-bearing: it is what lets a
 * repeat-fill sheet top every remaining slot up with the photo the customer
 * uploaded (passport prints fill 6 slots from 1 photo). It only ever engages
 * when there are FEWER photos than slots — so once allocateFilesToSurfaces has
 * given a surface one photo per frame, it is a no-op and each print area gets
 * its own distinct photo.
 */
export function planFrameSlots(
  files: ReadonlyArray<File>,
  frameCount: number,
  canvasCount: number,
): (File | null)[][] {
  return Array.from({ length: canvasCount }, (_, c) =>
    Array.from({ length: frameCount }, (_, f) =>
      files.length ? (files[(c * frameCount + f) % files.length] || null) : null,
    ),
  );
}

/**
 * Split `files` across `surfaces` in order, giving each surface as many photos
 * as it has frames. Surfaces past the end of the selection get an empty array
 * (they render blank and are reported by the empty-surface guard), and files
 * past the total capacity are dropped — the caller warns about those.
 *
 * @example front(1 frame) + spread(2 frames) with [a,b,c] → [[a], [b,c]]
 */
export function allocateFilesToSurfaces<T extends { def?: { frames?: unknown[] } | null }>(
  surfaces: ReadonlyArray<T>,
  files: ReadonlyArray<File>,
): File[][] {
  let cursor = 0;
  return surfaces.map(s => {
    const take = surfaceFrameCount(s.def);
    const slice = files.slice(cursor, cursor + take);
    cursor += take;
    return slice;
  });
}

type SideLike = {
  key: string;
  def?: { frames?: unknown[] } | null;
  canvases: ReadonlyArray<{ frames: ReadonlyArray<{ originalFile?: File | null; fileId?: string; fileName?: string }> }>;
};

/**
 * The customer's own photos on one side, in frame order, each once, and how
 * many print areas are still free. A side handed one photo for two print
 * areas shows it in both (planFrameSlots' wrap-around) but holds ONE photo,
 * so it still has a free area. A side holding a photo that is not on this
 * device (a lost or never-restored file) is left as it is: it counts as full.
 */
export function sidePhotos(side: SideLike): { photos: File[]; open: number } {
  const capacity = surfaceFrameCount(side.def);
  const frames = side.canvases[0]?.frames;
  if (!frames) return { photos: [], open: capacity };
  if (frames.some(f => !f.originalFile && (f.fileId || f.fileName))) return { photos: [], open: 0 };
  const photos: File[] = [];
  for (const f of frames) if (f.originalFile && !photos.includes(f.originalFile)) photos.push(f.originalFile);
  return { photos, open: Math.max(0, capacity - photos.length) };
}

/**
 * Add Photos on a product of separate sides (a set of magnets, a front and a
 * back): the picked photos go into the free print areas, side by side in
 * order, and a side's photos already there stay first and untouched. Returns
 * the full new photo list for each side that was handed something, how many
 * photos were used (the first ones picked) and whether any side had a photo
 * before.
 */
export function planAddToSides<T extends SideLike>(
  sides: ReadonlyArray<T>,
  picked: ReadonlyArray<File>,
): { filesFor: Map<string, File[]>; used: number; sidesFilled: number; hadPhotos: boolean } {
  const filesFor = new Map<string, File[]>();
  let used = 0;
  let hadPhotos = false;
  for (const side of sides) {
    const { photos, open } = sidePhotos(side);
    if (side.canvases.length > 0) hadPhotos = true;
    const take = Math.min(open, picked.length - used);
    if (take <= 0) continue;
    filesFor.set(side.key, [...photos, ...picked.slice(used, used + take)]);
    used += take;
  }
  return { filesFor, used, sidesFilled: filesFor.size, hadPhotos };
}

/** Whether every print area of every side holds a photo of its own. */
export function everySideFull(sides: ReadonlyArray<SideLike>): boolean {
  return sides.length > 0 && sides.every(s => sidePhotos(s).open === 0);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The notice after Add Photos on a product of separate sides; null when
 *  every picked photo was used. */
export function addToSidesNotice(picked: number, used: number, sidesFilled: number, hadPhotos: boolean): string | null {
  const left = picked - used;
  if (left <= 0) return null;
  if (used === 0) {
    return 'All your cards already have a photo, so nothing was added. To change one, tap the bin on that card, then tap the empty card.';
  }
  const leftOut = `${plural(left, 'photo', 'photos')} didn't fit.`;
  if (!hadPhotos) {
    return `We used the first ${used === 1 ? 'photo' : `${used} photos`} you picked. ${leftOut}`;
  }
  return `We added ${plural(used, 'photo', 'photos')} to the empty ${sidesFilled === 1 ? 'card' : 'cards'}. ${leftOut} To change a photo, tap the bin on that card, then tap the empty card.`;
}

/** The notice after Add Photos on a book; null when every picked photo was
 *  used. Said in pages, not cards. */
export function bookPagesNotice(picked: number, used: number, hadPhotos: boolean, canAddPages = true): string | null {
  const left = picked - used;
  if (left <= 0) return null;
  if (used === 0) {
    return canAddPages
      ? 'Every page already has a photo, so nothing was added. Add more pages, or tap the bin on a page to change its photo.'
      : 'Every page already has a photo, so nothing was added. To change one, tap the bin on that page, then tap the empty page.';
  }
  const leftOut = `${plural(left, 'photo', 'photos')} didn't fit.`;
  if (!hadPhotos) return `We used the first ${used === 1 ? 'photo' : `${used} photos`} you picked. ${leftOut}`;
  return `We added ${plural(used, 'photo', 'photos')} to the empty pages. ${leftOut}`;
}
