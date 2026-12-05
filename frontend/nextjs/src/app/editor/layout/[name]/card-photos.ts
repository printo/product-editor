/**
 * Acting on one card when the page's photo list does not describe the cards.
 *
 * The page keeps a list of photos (`files`) and builds its cards from it, one
 * photo per print area in order. Remove, Swap and a photo dropped on a card
 * change that list at the card's position and let the cards be rebuilt. That
 * is only right while the list and the cards agree. They stop agreeing when a
 * saved design comes back and a photo is not on this device: its card is on
 * screen, waiting ("Photo not on this device — tap to add"), and the list has
 * no entry for it, so every position after it points at the wrong photo and a
 * rebuild leaves the waiting cards out. On production a photo picked for one
 * card made another card disappear (2026-12-05).
 *
 * So: a photo picked for a card is put into that card (`fillFrames`), and
 * while the list and the cards disagree (`filesMatchCards`) Remove and Swap
 * work on the cards themselves. The list is then written back from the cards
 * (`photosOnCards`). Pure, no React.
 */
import { planFrameSlots } from './surface-allocation';
import type { CanvasItem, FrameState } from './types';

/** A print area the design says holds a photo that this device does not have. */
export function isWaitingFrame(frame: FrameState): boolean {
  return !frame.originalFile && !!(frame.fileId || frame.fileName);
}

/** Every photo on the cards, in card and print-area order: what a restore
 *  sets the page's list to. A print area still waiting has no entry. */
export function photosOnCards(cards: ReadonlyArray<CanvasItem>): File[] {
  return cards.flatMap(c => c.frames.map(f => f.originalFile)).filter((f): f is File => !!f);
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

const sameWaitingPhoto = (a: FrameState, b: FrameState): boolean =>
  a.fileId || b.fileId ? a.fileId === b.fileId : a.fileName === b.fileName && a.fileSize === b.fileSize;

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
  const same = (f: FrameState) => (target.originalFile
    ? f.originalFile === target.originalFile
    : isWaitingFrame(target) && isWaitingFrame(f) && sameWaitingPhoto(f, target));
  return card.frames.flatMap((f, i) => (i === frameIdx || same(f) ? [i] : []));
}

/**
 * `old` holding a new photo. The turn and the crop are the new photo's
 * (`placed`); Fit or Cover, the blur and a caption are the card's and stay.
 * The stored id goes: it named the photo that was there, and without one the
 * page stores the new photo under an id of its own.
 */
export function frameWithPhoto(old: FrameState, placed: FrameState): FrameState {
  const kept: FrameState = { ...old };
  delete kept.fileId;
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
  for (const i of targets) frames[i] = frameWithPhoto(frames[i], await place(frames[i].id, frames[i]));
  return frames;
}

const numbered = (cards: CanvasItem[]): CanvasItem[] => cards.map((c, i) => (c.id === i ? c : { ...c, id: i }));

/** The cards without the one at `idx`. */
export function withoutCard(cards: ReadonlyArray<CanvasItem>, idx: number): CanvasItem[] {
  return numbered(cards.filter((_, i) => i !== idx));
}

/** The cards with the two at `a` and `b` in each other's place, each whole:
 *  its photos, their edits, its text and colours. */
export function withCardsSwapped(cards: ReadonlyArray<CanvasItem>, a: number, b: number): CanvasItem[] {
  if (a === b || !cards[a] || !cards[b]) return [...cards];
  const next = [...cards];
  next[a] = cards[b];
  next[b] = cards[a];
  return numbered(next);
}
