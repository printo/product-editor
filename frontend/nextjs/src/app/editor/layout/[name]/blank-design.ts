import { isWaitingFrame } from './card-photos';
import { customerDecoration, seedCard, surfaceGeometry, type LayoutTemplate, type SavedTemplate } from './layout-template';
import { blankCard } from './template-authoring';
import type { CanvasItem, FitMode, FrameState, SurfaceState } from './types';

type Look = { fitMode: FitMode; blur: boolean };

/** A card with no photo, carrying the template's decoration. `look` is the Fit / Cover and blur a photo put into it starts with. */
export function emptyCard(
  def: SurfaceState['def'], template: LayoutTemplate | SavedTemplate | null, look?: Look,
): CanvasItem {
  // Seeded as a photo's card is, so the decoration is marked as the template's.
  const card = { ...blankCard(def, null), ...seedCard(template, def.key, surfaceGeometry(def)) };
  if (!look) return card;
  return { ...card, frames: card.frames.map(f => ({ ...f, fitMode: look.fitMode, fillStyle: look.blur ? 'blur' as const : undefined })) };
}

/** A print area with no photo, and none on its way back from a saved design. */
export const isEmptyFrame = (frame: FrameState): boolean => !frame.originalFile && !isWaitingFrame(frame);

/** Whether the customer has put nothing on this card yet: no photo, no text or picture, no colour of their own.
 *  A template's own decoration does not count. */
export function isUntouchedCard(card: CanvasItem, template: LayoutTemplate | SavedTemplate | null | undefined, surfaceKey: string): boolean {
  const own = customerDecoration(card, template, surfaceKey);
  return card.frames.every(isEmptyFrame) && own.overlays.length === 0 && !own.bgChanged && !own.paperChanged;
}

/** A saved design without the cards nobody has touched. The page makes those itself (useBlankCards), so a saved one
 *  is not work to bring back: it would stop the embedding page being asked for an earlier design. */
export function withoutUntouchedCards<T extends { surfaces: Array<{ key: string; canvases?: CanvasItem[] }>; template?: SavedTemplate | null }>(saved: T): T {
  return {
    ...saved,
    surfaces: saved.surfaces.map(s => ({ ...s, canvases: (s.canvases ?? []).filter(c => !isUntouchedCard(c, saved.template, s.key)) })),
  };
}

/** The print area without its photo; Fit or Cover and the blur stay. */
export function withoutPhoto(frame: FrameState): FrameState {
  const next: FrameState = { ...frame, originalFile: null, offset: { x: 0, y: 0 }, scale: 1, rotation: 0 };
  delete next.fileId;
  delete next.fileName;
  delete next.fileSize;
  return next;
}
