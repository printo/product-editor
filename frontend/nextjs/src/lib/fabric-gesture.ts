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

/**
 * Let go of whatever is held, for a gesture the browser has taken away.
 *
 * Fabric ends a move, resize or turn only on mouseup or touchend. A touch the
 * phone hands to the system (a call, the app switcher), or a mouse button
 * still down when another window comes to the front, never sends one, so the
 * object would stay in the hand: the canvas would ignore the sidebar for it,
 * and the next release anywhere would save its stale place over whatever had
 * been changed meanwhile. Ending the transform here is the release that never
 * came: Fabric fires `object:modified`, the move so far is saved, and nothing
 * is held. Does nothing when nothing is held.
 */
export function endAbandonedGesture(fc: Pick<Canvas, '_currentTransform' | 'endCurrentTransform'>): void {
  if (fc._currentTransform) fc.endCurrentTransform();
}
