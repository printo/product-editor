import type { Canvas, FabricObject } from 'fabric';

/**
 * The object the customer has hold of right now: the one a press-and-drag is
 * moving, sizing or turning, from the first change that gesture makes until
 * the release.
 *
 * While it is held, its place on the canvas belongs to the hand, not to the
 * saved design. The saved position, size and angle are the ones from before
 * the gesture, and putting them back mid-gesture moves the object out from
 * under the pointer. The next move puts it back, so a drag that keeps going
 * hides it; if the hand holds still, the release saves that old place and the
 * move is lost. So an update of the canvas from the saved design must leave
 * the held object's geometry alone. The release always saves it
 * (`object:modified`), which runs that update again with the new values.
 *
 * A press that has not moved anything yet holds nothing: the object is still
 * exactly where the saved design has it.
 */
export function objectInHand(fc: Pick<Canvas, '_currentTransform'>): FabricObject | null {
  const transform = fc._currentTransform;
  return transform?.actionPerformed ? transform.target : null;
}
