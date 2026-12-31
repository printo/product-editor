import { Path } from 'fabric';
import type { FrameGeom } from './frame-fill';

/**
 * Preview-only treatment of the part of a frame's box that the finished
 * product does not include: the four corners outside a rounded, oval-ish or
 * circular photo window. Never drawn in an export, and never printed.
 *
 * The corners are cut out of the preview (`destination-out`), so whatever is
 * behind the canvas shows through: the editor's workspace, or the card's own
 * box in the grid. The product then reads as its real shape (decision
 * 2026-12-01, Kannan: a dark grey shade there looked like part of the
 * design). The frame's thin outline is drawn after this and still shows the
 * shape. Works because both previews are PNG with a transparent canvas
 * behind the objects; a JPEG would turn the corners black.
 *
 * On a see-through layout the product picture is drawn under the design, and
 * cutting the corners would cut the product picture too, so there they keep
 * the translucent shade.
 *
 * Shared by the live editor (FabricEditor.tsx) and the thumbnail renderer
 * (fabric-renderer.ts) so the two cannot drift.
 */

export const CUT_AWAY_SHADE = 'rgba(68,68,65,0.45)';

const MIN_VISIBLE_RADIUS_PX = 0.5;

/**
 * SVG path in the frame's own coordinates (0,0 to fw,fh): the box minus the
 * rounded shape, to be filled with the even-odd rule. Null for a square
 * frame, where nothing is cut away.
 */
export function cutAwayPath(fw: number, fh: number, fr: number): string | null {
  const r = Math.min(fr, fw / 2, fh / 2);
  if (!(fw > 0) || !(fh > 0) || !(r > MIN_VISIBLE_RADIUS_PX)) return null;
  return `M 0 0 H ${fw} V ${fh} H 0 Z ${shapePath(0, 0, fw, fh, r)}`;
}

function shapePath(x: number, y: number, w: number, h: number, r: number): string {
  if (!(r > 0)) return `M ${x} ${y} H ${x + w} V ${y + h} H ${x} Z`;
  return (
    `M ${x + r} ${y} H ${x + w - r} A ${r} ${r} 0 0 1 ${x + w} ${y + r} V ${y + h - r} ` +
    `A ${r} ${r} 0 0 1 ${x + w - r} ${y + h} H ${x + r} A ${r} ${r} 0 0 1 ${x} ${y + h - r} ` +
    `V ${y + r} A ${r} ${r} 0 0 1 ${x + r} ${y} Z`
  );
}

/** Cuts the bleed out of a card: everything in `saved` that is outside the
 *  finished shape. Add it AFTER the overlays, so whatever
 *  sits in the bleed goes too, as it does when the piece is trimmed. */
export function makeBleedCut(saved: FrameGeom, trim: FrameGeom): Path {
  const { fw, fh } = saved;
  const d = `${shapePath(0, 0, fw, fh, 0)} ${shapePath(trim.fx - saved.fx, trim.fy - saved.fy, trim.fw, trim.fh, trim.fr)}`;
  return cutPath(d, saved, false);
}

/** The object that cuts one frame's corners out of the preview (or shades
 *  them on a see-through layout), or null when its corners are square. Add
 *  it BEFORE the frame's outline, or it cuts away the outer half of the line. */
export function makeCutAwayShade({ fx, fy, fw, fh, fr }: FrameGeom, seeThrough = false): Path | null {
  const d = cutAwayPath(fw, fh, fr);
  return d ? cutPath(d, { fx, fy }, seeThrough) : null;
}

function cutPath(d: string, { fx, fy }: { fx: number; fy: number }, seeThrough: boolean): Path {
  return new Path(d, {
    left: fx,
    top: fy,
    originX: 'left',
    originY: 'top',
    fill: seeThrough ? CUT_AWAY_SHADE : '#000000',
    globalCompositeOperation: seeThrough ? 'source-over' : 'destination-out',
    fillRule: 'evenodd',
    strokeWidth: 0,
    selectable: false,
    evented: false,
  });
}
