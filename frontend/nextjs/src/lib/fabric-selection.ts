import type { FabricObject } from 'fabric';

/** A layer of the card, as the sidebar and the Layers list name the selection. */
type Layer = { type: string; index: number };

type Marked = Pick<FabricObject, '__fabricEditor' | '__frameIdx' | '__overlayIdx'>;

/**
 * The canvas object a layer of the card is drawn as: the photo for a print
 * area, the text, shape or image for an added layer.
 *
 * A print area puts several objects on the canvas that all carry its index:
 * the photo, the blurred or coloured fill slotted directly under it, its
 * green guide and its bleed layers. The photo is the only one a
 * customer moves and sizes, so only the object marked 'frame' is the print
 * area's. Matching the index alone took whichever came first in the stack,
 * which in Fit with a fill is the fill: the editor opened with handles round
 * the whole print area and none on the photo.
 */
export function objectForLayer<T extends Marked>(objects: readonly T[], layer: Layer | null | undefined): T | undefined {
  if (!layer || layer.index < 0) return undefined;
  if (layer.type === 'frame') {
    return objects.find(o => o.__fabricEditor === 'frame' && o.__frameIdx === layer.index);
  }
  if (layer.type === 'text' || layer.type === 'arcText' || layer.type === 'shape' || layer.type === 'image') {
    return objects.find(o => o.__overlayIdx === layer.index);
  }
  return undefined;
}
