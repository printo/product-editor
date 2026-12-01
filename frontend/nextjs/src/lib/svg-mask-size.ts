/**
 * A mask file picked in an ops editor but not saved yet, made ready for the
 * Fabric preview.
 *
 * An SVG with a viewBox and no width or height has no size of its own, and
 * Chrome then gives it a default box (150 px). Fabric draws such an SVG as a
 * zoomed-in corner instead of the whole picture. On save the server writes a
 * width and height taken from the viewBox (`normalize_svg_mask` in
 * `services/svg_mask.py`), so a saved mask already shows right; this does the
 * same for the file before it is saved, so the preview matches what will be
 * stored.
 */

const PLAIN_LENGTH = /^\s*\d*\.?\d+(?:e[-+]?\d+)?\s*(?:px)?\s*$/i;

export function isSvgFile(file: File): boolean {
  return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

/** The SVG with a pixel width and height from its viewBox, or unchanged when it has them or cannot be read. */
export function withPixelSize(svgText: string): string {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.localName !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) return svgText;
  if (PLAIN_LENGTH.test(svg.getAttribute('width') ?? '') && PLAIN_LENGTH.test(svg.getAttribute('height') ?? '')) {
    return svgText;
  }
  const box = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || !(box[2] > 0) || !(box[3] > 0)) return svgText;
  svg.setAttribute('width', String(box[2]));
  svg.setAttribute('height', String(box[3]));
  return new XMLSerializer().serializeToString(doc);
}

/** An object URL for the picked mask; the caller revokes it. */
export async function maskFileUrl(file: File): Promise<string> {
  if (!isSvgFile(file)) return URL.createObjectURL(file);
  const text = await file.text();
  return URL.createObjectURL(new Blob([withPixelSize(text)], { type: 'image/svg+xml' }));
}
