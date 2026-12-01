import { Path } from 'fabric';
import type { FrameGeom } from './frame-fill';

/**
 * Preview-only cover for the part of a frame's box that the finished product
 * does not include: the four corners outside a rounded, oval-ish or circular
 * photo window. Never drawn in an export, and never printed (the print puts
 * the paper colour there, and the corners are cut off the product).
 *
 * The corners take the card's background colour, so they blend with the rest
 * of the card and follow the BG tab (decision 2026-12-01, Kannan: a dark grey
 * shade looked like part of the design). The frame's thin outline, drawn above
 * this, still shows the shape. On a see-through layout the product picture
 * shows under the design, so a solid colour would hide it: there the corners
 * keep the translucent shade (`cutAwayFill`).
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
  const box = `M 0 0 H ${fw} V ${fh} H 0 Z`;
  const shape =
    `M ${r} 0 H ${fw - r} A ${r} ${r} 0 0 1 ${fw} ${r} V ${fh - r} ` +
    `A ${r} ${r} 0 0 1 ${fw - r} ${fh} H ${r} A ${r} ${r} 0 0 1 0 ${fh - r} ` +
    `V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;
  return `${box} ${shape}`;
}

/** What the cut-away corners are filled with: the card's background colour,
 *  or the translucent shade on a see-through layout. */
export function cutAwayFill(bgColor: string | undefined | null, seeThrough: boolean): string {
  return seeThrough ? CUT_AWAY_SHADE : (bgColor || '#ffffff');
}

/** The cover for one frame's corners, or null when its corners are square. */
export function makeCutAwayShade({ fx, fy, fw, fh, fr }: FrameGeom, fill: string = CUT_AWAY_SHADE): Path | null {
  const d = cutAwayPath(fw, fh, fr);
  if (!d) return null;
  return new Path(d, {
    left: fx,
    top: fy,
    originX: 'left',
    originY: 'top',
    fill,
    fillRule: 'evenodd',
    strokeWidth: 0,
    selectable: false,
    evented: false,
  });
}
