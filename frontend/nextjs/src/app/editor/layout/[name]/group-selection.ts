/**
 * Several items selected together in the canvas editor (Shift + click, or
 * Shift + drag a box): who may be in such a group, and what the group can do.
 *
 * A group is moved and lined up as one block, and deleted together. It is
 * never resized or turned: text, shapes and images each save their size in a
 * different way, and stretching a group would stretch the letters. So every
 * change a group makes is the same shift added to each member's saved place,
 * and nothing else about a member changes.
 *
 * Pure: no Fabric, no DOM. FabricEditor.tsx holds the canvas half.
 */
import type { FabricObject } from 'fabric';
import type { Overlay } from './types';
import type { OverlayAlignment } from './editor-utils';
import { ARTWORK_LABEL } from './template-authoring';

export type OverlayId = Overlay['id'];

/** The box round a group, in percent of the canvas. */
export type GroupBox = { left: number; top: number; width: number; height: number };

/** Why an object cannot be in a group. `other` is anything the editor draws itself (a fill, a guide). */
export type GroupRefusal = 'mainPhoto' | 'artwork' | 'other';

type Marked = Pick<FabricObject, '__fabricEditor' | '__overlayIdx'>;

/**
 * Why this canvas object stays out of a group, or null when it may join.
 *
 * The main photo slides inside its print area instead of across the page, so
 * it cannot move in step with a text. A template's full-page artwork covers
 * the whole page, so every drag box would pick it up.
 */
export function groupRefusal(obj: Marked, overlays: readonly Overlay[]): GroupRefusal | null {
  if (obj.__fabricEditor === 'frame') return 'mainPhoto';
  const overlay = typeof obj.__overlayIdx === 'number' ? overlays[obj.__overlayIdx] : undefined;
  if (!overlay) return 'other';
  if (overlay.type === 'image' && overlay.label === ARTWORK_LABEL) return 'artwork';
  return null;
}

/** The members of a selection that may stay together, and the ones that may not. */
export function splitGroupMembers<T extends Marked>(
  members: readonly T[], overlays: readonly Overlay[],
): { keep: T[]; drop: T[] } {
  const keep: T[] = [];
  const drop: T[] = [];
  for (const member of members) (groupRefusal(member, overlays) ? drop : keep).push(member);
  return { keep, drop };
}

/** Where the group's members are in the list now. Fewer than two left is no group. */
export function groupIndices(overlays: readonly Overlay[], ids: readonly OverlayId[]): number[] {
  const found = ids
    .map(id => overlays.findIndex(o => o.id === id))
    .filter((idx, n, all) => idx >= 0 && all.indexOf(idx) === n)
    .sort((a, b) => a - b);
  return found.length >= 2 ? found : [];
}

const hundredth = (v: number): number => Math.round(v * 100) / 100;
// A sum without the float's tail (50.300000000000004).
const tidy = (v: number): number => Math.round(v * 1e4) / 1e4;

/**
 * Every listed item moved by the same distance (percent of the canvas) from
 * where `from` has it, so the items keep their arrangement exactly. The shift
 * is rounded once, to a hundredth of a percent: a tenth, which a single
 * item's saved place has, left a group lined up on the page's edge half a
 * print pixel past it.
 */
export function shiftOverlays(
  overlays: readonly Overlay[], from: ReadonlyMap<number, { x: number; y: number }>, dx: number, dy: number,
): Overlay[] {
  const sx = hundredth(dx);
  const sy = hundredth(dy);
  return overlays.map((o, idx) => {
    const start = from.get(idx);
    return start ? { ...o, x: tidy(start.x + sx), y: tidy(start.y + sy) } : o;
  });
}

/** Where each listed item is saved now, for `shiftOverlays`. */
export function placesOf(overlays: readonly Overlay[], indices: readonly number[]): Map<number, { x: number; y: number }> {
  const at = new Map<number, { x: number; y: number }>();
  for (const idx of indices) {
    const o = overlays[idx];
    if (o) at.set(idx, { x: o.x, y: o.y });
  }
  return at;
}

/**
 * How far the group moves for a Position button: its box goes to that edge
 * of the page, or to the page's middle, and the items keep their arrangement.
 */
export function groupAlignShift(box: GroupBox, key: OverlayAlignment): { dx: number; dy: number } {
  switch (key) {
    case 'left': return { dx: -box.left, dy: 0 };
    case 'center': return { dx: 50 - (box.left + box.width / 2), dy: 0 };
    case 'right': return { dx: 100 - (box.left + box.width), dy: 0 };
    case 'top': return { dx: 0, dy: -box.top };
    case 'middle': return { dx: 0, dy: 50 - (box.top + box.height / 2) };
    case 'bottom': return { dx: 0, dy: 100 - (box.top + box.height) };
  }
}

/**
 * Shown when a Shift + click lands on something that cannot join a group.
 * Short on purpose (Kannan, 2026-12-05: people do not read a long sentence):
 * it can still be selected, on its own, and what can be selected together.
 */
export const GROUP_REFUSED_TEXT: Record<Exclude<GroupRefusal, 'other'>, string> = {
  mainPhoto: 'Select the main photo on its own. Text, extra images and icons can be selected together.',
  artwork: 'Select the artwork on its own. Text, extra images and icons can be selected together.',
};

/**
 * The Position buttons a group offers. A text's box is its wrap width with the
 * letters centred inside it, so lining that box up with an edge leaves a short
 * text visibly away from the edge. A single text offers only centre and middle
 * for that reason, and so does a group that holds a text.
 */
export function groupAlignments(overlays: readonly Overlay[], indices: readonly number[]): OverlayAlignment[] {
  return indices.some(idx => overlays[idx]?.type === 'text' || overlays[idx]?.type === 'arcText')
    ? ['center', 'middle']
    : ['left', 'center', 'right', 'top', 'middle', 'bottom'];
}
