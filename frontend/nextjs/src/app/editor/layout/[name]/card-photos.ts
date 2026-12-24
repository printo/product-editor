/**
 * Acting on one card when the page's photo list does not describe the cards.
 *
 * The page keeps a list of photos (`files`) and builds its cards from it, one
 * photo per print area in order. Remove and a photo dropped on a card change
 * that list at the card's position and let the cards be rebuilt. That
 * is only right while the list and the cards agree. They stop agreeing when a
 * saved design comes back and a photo is not on this device: its card is on
 * screen, waiting ("Photo not on this device — tap to add"), and the list has
 * no entry for it, so every position after it points at the wrong photo and a
 * rebuild leaves the waiting cards out. On production a photo picked for one
 * card made another card disappear (2026-12-05).
 *
 * So: a photo picked for a card is put into that card (`fillFrames`), and
 * while the list and the cards disagree (`filesMatchCards`) Remove works on
 * the cards themselves, as Swap always does. The list is then written back from the cards
 * (`photosOnCards`) and marked as already on them (files-on-cards.ts). Pure,
 * no React.
 */
import { planFrameSlots } from './surface-allocation';
import type { CanvasItem, FrameState } from './types';

/** A print area the design says holds a photo that this device does not have. */
export function isWaitingFrame(frame: FrameState): boolean {
  return !frame.originalFile && !!(frame.fileId || frame.fileName);
}

/** The photos added to the design themselves, not only as an automatic repeat. */
function ownPhotos(cards: ReadonlyArray<CanvasItem>): Set<File | null> {
  return new Set(cards.flatMap(c => c.frames).filter(f => !f.autoRepeat).map(f => f.originalFile));
}

/** Every photo on the cards, in card and print-area order: what a restore
 *  sets the page's list to. A print area still waiting has no entry, nor has
 *  an automatic repeat, unless the photo it repeats has gone. */
export function photosOnCards(cards: ReadonlyArray<CanvasItem>): File[] {
  const listed = ownPhotos(cards);
  return cards.flatMap(c => c.frames).flatMap(({ originalFile: file, autoRepeat }) => {
    if (!file || (autoRepeat && listed.has(file))) return [];
    listed.add(file);
    return [file];
  });
}

/** Whether rebuilding the cards from `files` would give the cards as they
 *  are: the same number of cards and the same photo in every print area. */
export function filesMatchCards(
  files: ReadonlyArray<File>,
  cards: ReadonlyArray<CanvasItem>,
  frameCount: number,
): boolean {
  const perCard = Math.max(1, frameCount);
  // A hole in the list (an entry that was never set) is not a photo.
  for (let i = 0; i < files.length; i++) if (!files[i]) return false;
  if (cards.length !== Math.ceil(files.length / perCard)) return false;
  const slots = planFrameSlots(files, perCard, cards.length);
  return cards.every((card, c) => {
    const planned = slots[c].flatMap((file, slot) => (file ? [{ file, slot }] : []));
    return card.frames.length === planned.length
      && card.frames.every((frame, i) => frame.originalFile === planned[i].file && frame.id === planned[i].slot);
  });
}

/** Whether two print areas show the same photo: the same file, or, for a
 *  photo this device does not have, the same stored id (or, when none was
 *  kept, the same name and size). Two empty print areas are not the same. */
export function samePhotoFrame(a: FrameState, b: FrameState): boolean {
  if (a.originalFile || b.originalFile) return a.originalFile === b.originalFile;
  if (!isWaitingFrame(a) || !isWaitingFrame(b)) return false;
  return a.fileId || b.fileId ? a.fileId === b.fileId : a.fileName === b.fileName && a.fileSize === b.fileSize;
}

/**
 * Which of a card's print areas a photo picked for the one at `frameIdx`
 * goes into: that one, and any other on the card showing the same photo. A
 * sheet filled by repeating one photo (a passport sheet) is one photo to the
 * customer, so one pick changes every copy, as rebuilding from the list did.
 * Empty when the card has no print area there yet.
 */
export function framesToFill(card: CanvasItem, frameIdx: number): number[] {
  const target = card.frames[frameIdx];
  if (!target) return [];
  return card.frames.flatMap((f, i) => (i === frameIdx || samePhotoFrame(f, target) ? [i] : []));
}

/**
 * Where the card a photo was asked for is NOW. A photo takes a moment to read
 * and draw, and the cards can move meanwhile (another card removed or
 * swapped, the restore's thumbnails put on), so a position taken before the
 * wait is not trusted: the card itself, else the card whose print area still
 * shows the photo it was asked for (nearest to the old place when several
 * do), else -1 and nothing is written.
 */
export function locateCard(
  cards: ReadonlyArray<CanvasItem>,
  original: CanvasItem,
  hint: number,
  target: FrameState | undefined,
): number {
  if (cards[hint] === original) return hint;
  const same = cards.indexOf(original);
  if (same >= 0) return same;
  if (!target) return cards[hint] && cards[hint].frames.length === 0 ? hint : -1;
  let best = -1;
  cards.forEach((c, i) => {
    if (c.frames.some(f => samePhotoFrame(f, target)) && (best < 0 || Math.abs(i - hint) < Math.abs(best - hint))) best = i;
  });
  return best;
}

/**
 * `old` holding a new photo. The turn and the crop are the new photo's
 * (`placed`); Fit or Cover and the blur are the card's and stay.
 * The stored id goes: it named the photo that was there, and without one the
 * page stores the new photo under an id of its own. `isCopy`: the same pick
 * also went into an earlier area of the card, so an automatic repeat stays one.
 */
export function frameWithPhoto(old: FrameState, placed: FrameState, isCopy = false): FrameState {
  const kept: FrameState = { ...old };
  delete kept.fileId;
  if (!isCopy) delete kept.autoRepeat;
  return {
    ...kept,
    originalFile: placed.originalFile,
    fileName: placed.fileName,
    fileSize: placed.fileSize,
    offset: placed.offset,
    scale: placed.scale,
    rotation: placed.rotation,
  };
}

/**
 * The frames of `card` with a photo put into the print area at `frameIdx`.
 * `place(slot, old)` builds the photo's fresh placement for one print area.
 * A card with no print area there gets one (a card left blank).
 */
export async function fillFrames(
  card: CanvasItem,
  frameIdx: number,
  place: (slot: number, old: FrameState | null) => Promise<FrameState>,
): Promise<FrameState[]> {
  const targets = framesToFill(card, frameIdx);
  if (targets.length === 0) {
    const taken = new Set(card.frames.map(f => f.id));
    let slot = 0;
    while (taken.has(slot)) slot++;
    return [...card.frames, await place(slot, null)].sort((a, b) => a.id - b.id);
  }
  const frames = [...card.frames];
  for (const i of targets) frames[i] = frameWithPhoto(frames[i], await place(frames[i].id, frames[i]), i !== targets[0]);
  return frames;
}

/** Whether a card shows a print area with no photo in it, beside a photo or
 *  one still waited for: the page's photo list has no entry for that area, so
 *  photos added are put on the cards (`planPhotosOnCards`), not in the list. */
export function hasOpenArea(cards: ReadonlyArray<CanvasItem>): boolean {
  const frames = cards.flatMap(c => c.frames);
  return frames.some(f => !f.originalFile) && frames.some(f => f.originalFile || isWaitingFrame(f));
}

/** Whether a card before the last one is filled up with an automatic repeat,
 *  as after a swap with the last card. The list has room for one only at its
 *  end, so photos added go on the cards then too. */
export function hasRepeatBeforeLastCard(cards: ReadonlyArray<CanvasItem>): boolean {
  return cards.slice(0, -1).some(c => c.frames.some(f => f.autoRepeat));
}

/** The print areas of `card` that automatically repeat a photo no longer in
 *  the design (its card was removed), when the card has a photo of its own
 *  here (`ownPhoto`) to show there instead. */
export function strayRepeats(card: CanvasItem, cards: ReadonlyArray<CanvasItem>): number[] {
  if (!ownPhoto(card)) return [];
  const own = cards.flatMap(c => c.frames).filter(f => !f.autoRepeat);
  return card.frames.flatMap((f, i) => (f.autoRepeat && !own.some(o => samePhotoFrame(o, f)) ? [i] : []));
}

/** The first photo a card holds itself, not only as an automatic repeat. */
export function ownPhoto(card: CanvasItem): FrameState | undefined {
  return card.frames.find(f => f.originalFile && !f.autoRepeat);
}

/**
 * Where photos added to the page go while the list does not describe the
 * cards: into print areas with no photo, then in place of a repeat (a photo
 * already in an earlier area of its card, or an automatic repeat of one on
 * another card, on this device or not); `rest` is left for new cards.
 * A card none of whose photos are on this device is filled (Kannan,
 * 2026-12-24); one that has a photo here goes on waiting for the others, and
 * so does an area whose photo is on its way (`isArriving`).
 * `placed[card]` holds the photo for each print area filled.
 */
export function planPhotosOnCards(
  cards: ReadonlyArray<CanvasItem>,
  photos: ReadonlyArray<File>,
  isArriving: (frame: FrameState) => boolean,
): { placed: Map<number, File>[]; rest: File[] } {
  const rest = [...photos];
  const placed = cards.map(() => new Map<number, File>());
  cards.forEach((card, c) => {
    const hasPhotoHere = card.frames.some(f => f.originalFile);
    card.frames.forEach((f, i) => {
      if (f.originalFile || placed[c].has(i) || !rest.length) return;
      if (isWaitingFrame(f) && (hasPhotoHere || isArriving(f))) return;
      const file = rest.shift()!;
      for (const same of framesToFill(card, i)) placed[c].set(same, file);
    });
  });
  const own = cards.flatMap(c => c.frames).filter(f => !f.autoRepeat);
  cards.forEach((card, c) => card.frames.forEach((f, i) => {
    const isRepeat = (!!f.originalFile && card.frames.findIndex(x => x.originalFile === f.originalFile) < i)
      || (!!f.autoRepeat && !isArriving(f) && own.some(o => samePhotoFrame(o, f)));
    if (isRepeat && !placed[c].has(i) && rest.length) placed[c].set(i, rest.shift()!);
  }));
  return { placed, rest };
}

/** The cards without the ones at `gone`. The others are the very objects they
 *  were (a card's `id` is not read once the cards are built). */
export function withoutCards(cards: ReadonlyArray<CanvasItem>, gone: ReadonlySet<number>): CanvasItem[] {
  return cards.filter((_, i) => !gone.has(i));
}

/** The cards with the two at `a` and `b` in each other's place, each whole:
 *  its photos, their edits, its text and colours. */
export function withCardsSwapped(cards: ReadonlyArray<CanvasItem>, a: number, b: number): CanvasItem[] {
  const next = [...cards];
  if (a === b || !cards[a] || !cards[b]) return next;
  next[a] = cards[b];
  next[b] = cards[a];
  return next;
}
