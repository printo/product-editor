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
 * (`sideFilesFor`, over card-photos.ts's `photosOnCards`), and a swap moves
 * the cards themselves.
 */
import { isWaitingFrame, photosOnCards } from './card-photos';
import { markFilesOnCards } from './files-on-cards';
import { isTemplateOverlay, seedCard, surfaceGeometry, templateColours, type LayoutTemplate, type SavedTemplate } from './layout-template';
import type { CanvasItem, Overlay } from './types';

/** The list a side keeps beside its cards: every photo on them once (a photo
 *  repeated across print areas is one entry, as `placePhotoOnCard` writes it),
 *  marked as already on the cards (files-on-cards.ts). Setting the page's list
 *  to an unmarked one would build the cards from it all over again. */
export function sideFilesFor(cards: ReadonlyArray<CanvasItem>): File[] {
  return markFilesOnCards([...new Set(photosOnCards(cards))]);
}

/** Whether a card holds a print area whose photo this device does not have
 *  ("Photo not on this device — tap to add"). */
export function hasWaitingPhoto(cards: ReadonlyArray<CanvasItem>): boolean {
  return cards.some(c => c.frames.some(isWaitingFrame));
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

type Side = { key: string; def: Parameters<typeof surfaceGeometry>[0] };

const sameColour = (a: string | undefined, b: string | undefined) => (a || '').toLowerCase() === (b || '').toLowerCase();

type PageSize = { width?: unknown; height?: unknown } | null | undefined;

/** A picture's or shape's box is in percent of the page, so on a page of
 *  another shape the same numbers stretch it. This keeps its shape and the
 *  share of the page's area it covers, so swapping back gives the old size
 *  (a "never bigger" rule shrank it on every round trip). Text needs nothing:
 *  its size is in print pixels. */
function keepShape(o: Overlay, from: PageSize, to: PageSize): Overlay {
  if (o.type === 'text') return o;
  const [fw, fh, tw, th] = [from?.width, from?.height, to?.width, to?.height].map(Number);
  if (!(fw > 0 && fh > 0 && tw > 0 && th > 0) || fw * th === fh * tw) return o;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  if (o.type === 'arcText') {
    // A ring has no box: its radius follows the shorter side of the page it moves to
    // (the letters stay the same size in print pixels), so it still sits inside it.
    return { ...o, radius: round(o.radius * (fw / Math.min(fw, fh)) / (tw / Math.min(tw, th))) };
  }
  const k = Math.sqrt((fw * th) / (fh * tw));
  return { ...o, width: round(o.width * k), height: round(o.height / k) };
}

/**
 * A card that moves from one side to another, whole, takes the other side's
 * template decoration and keeps the rest. A template draws each side of a
 * product its own way (a front and a back differ), so its stickers, text and
 * colours belong to the SIDE, not to the photo: the decoration the card came
 * with goes, the destination side's comes in underneath, and what the customer
 * did stays with the card. The customer's own text and pictures, a template
 * overlay they edited (`templateEdited`), and a colour they changed (one that
 * is no longer what the template set for the side it came from) all travel.
 * What travels keeps its shape on a page of another shape (keepShape).
 */
export function cardForSide(
  card: CanvasItem,
  from: Side,
  to: Side,
  template: SavedTemplate | LayoutTemplate | null | undefined,
): CanvasItem {
  const fit = (o: Overlay) => keepShape(o, from.def?.canvas as PageSize, to.def?.canvas as PageSize);
  if (!template) {
    const overlays = (card.overlays || []).map(fit);
    return overlays.every((o, i) => o === card.overlays[i]) ? card : { ...card, overlays };
  }
  const own = (card.overlays || []).filter(o => !isTemplateOverlay(o) || o.templateEdited).map(fit);
  const seed = seedCard(template, to.key, surfaceGeometry(to.def));
  const was = templateColours(template, from.key);
  const now = templateColours(template, to.key);
  return {
    ...card,
    overlays: [...seed.overlays, ...own],
    bgColor: sameColour(card.bgColor, was.bgColor) ? now.bgColor : card.bgColor,
    paperColor: sameColour(card.paperColor, was.paperColor) ? now.paperColor : card.paperColor,
  };
}
