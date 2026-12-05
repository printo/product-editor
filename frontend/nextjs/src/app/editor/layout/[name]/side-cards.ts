/**
 * The cards of one side of a product of separate sides (a front and a back, a
 * set of magnets, the pages of a book), and what moving them between sides
 * needs to know. Pure, no React.
 *
 * Each side keeps its own photo list (`SurfaceState.files`) next to its cards,
 * but only the side that is open is loaded into the page's working state, so
 * after a saved design comes back every other side's list used to be empty
 * while its cards were full. Anything that read a list instead of the cards
 * (a swap handed a side the other's empty list and rebuilt it blank) lost a
 * photo. The cards are the truth: a list is derived from them
 * (`photosOnSide`), and a swap moves the cards themselves.
 */
import { markFilesOnCards } from './files-on-cards';
import type { CanvasItem } from './types';

/** Every photo on a side's cards, in card and print-area order: the list a
 *  restore sets the page's own list to. A print area still waiting for its
 *  photo has no entry. */
export function photosOnSide(cards: ReadonlyArray<CanvasItem>): File[] {
  return cards.flatMap(c => c.frames.map(f => f.originalFile)).filter((f): f is File => !!f);
}

/** `photosOnSide`, marked as already on the cards (files-on-cards.ts): the
 *  list a side keeps beside its cards. Setting the page's list to an unmarked
 *  one would build the cards from it all over again. */
export function sideFilesFor(cards: ReadonlyArray<CanvasItem>): File[] {
  return markFilesOnCards(photosOnSide(cards));
}

/** Whether a card holds a print area whose photo this device does not have
 *  ("Photo not on this device — tap to add"). */
export function hasWaitingPhoto(cards: ReadonlyArray<CanvasItem>): boolean {
  return cards.some(c => c.frames.some(f => !f.originalFile && !!(f.fileId || f.fileName)));
}

type SideShape = { canvas?: object | null; frames?: ReadonlyArray<object> | null; printSheet?: unknown };

const stable = (value: unknown): string => JSON.stringify(value, (_key, v) => (
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
    : v
));

/**
 * Whether a card drawn for one side fits the other as it is: the same canvas,
 * the same print areas in the same places, the same print file. A frame's own
 * id is a name, not a shape, and is left out. The photo's offset and zoom are
 * measured against its print area, so a card can only change sides whole when
 * the print areas are the same.
 */
export function sidesShareGeometry(a: SideShape, b: SideShape): boolean {
  const shape = (s: SideShape) => stable({
    canvas: s.canvas ?? null,
    frames: (s.frames ?? []).map(f => { const { id: _id, ...rest } = f as { id?: unknown }; return rest; }),
    printSheet: s.printSheet ?? null,
  });
  return shape(a) === shape(b);
}
