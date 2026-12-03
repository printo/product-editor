/**
 * The corner radii of a print area as the print draws them. A saved frame is the box around
 * the print area plus its bleed, and the engine (`_frame_corner_radius`) and the customer
 * preview both round THAT box with min(w/2, h/2, borderRadiusMm). So the bleed outline carries
 * the radius itself, and the print area inside it, one bleed in from every side, carries what
 * is left (never `radius + bleed`, which drew a rounder outline than the print has).
 */
export function frameCornerRadiiMm(
  radiusMm: number,
  bleedMm: number,
  widthMm: number,
  heightMm: number,
): { outer: number; inner: number } {
  if (!(radiusMm > 0)) return { outer: 0, inner: 0 };
  const bleed = Math.max(0, bleedMm);
  const outer = Math.max(0, Math.min(radiusMm, (widthMm + bleed * 2) / 2, (heightMm + bleed * 2) / 2));
  return { outer, inner: Math.max(0, outer - bleed) };
}
