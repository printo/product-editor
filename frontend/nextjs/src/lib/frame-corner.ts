/**
 * The corner radii of a print area as the print draws them. A saved frame is the box around
 * the print area plus its bleed, and the engine (`_frame_corner_radius`) and the customer
 * preview round THAT box with min(w/2, h/2, corner + bleed): the corner is the print area's
 * own, and the bleed edge sits one bleed outside it, concentric, so a circle (corner = half
 * the print area) has a circular bleed edge too.
 */
export function frameRadiusMm(frame: { borderRadiusMm?: number | string; bleedMm?: number | string }): number {
  const corner = Number(frame.borderRadiusMm || 0);
  if (!(corner > 0)) return 0;
  return corner + Math.max(0, Number(frame.bleedMm || 0));
}

export function frameCornerRadiiMm(
  radiusMm: number,
  bleedMm: number,
  widthMm: number,
  heightMm: number,
): { outer: number; inner: number } {
  if (!(radiusMm > 0)) return { outer: 0, inner: 0 };
  const bleed = Math.max(0, bleedMm);
  const outer = Math.max(0, Math.min(radiusMm + bleed, (widthMm + bleed * 2) / 2, (heightMm + bleed * 2) / 2));
  const inner = Math.max(0, Math.min(radiusMm, widthMm / 2, heightMm / 2));
  return { outer, inner };
}
