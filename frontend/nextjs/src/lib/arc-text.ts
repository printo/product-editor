// Curved text: where each letter of a ring sits on its circle. The browser's
// twin of backend/django/services/arc_text.py (docs/CURVED_TEXT_PRD.md 5.1),
// pinned to the same numbers by storage/parity-fixtures/arc-text.json.
//
// Pure: no Fabric, no DOM. The browser's own measuring is passed in.

export type ArcReading = 'cw' | 'ccw';

/** What the placement needs from a ring (an `arcText` overlay). */
export interface ArcSpec {
  text: string;
  /** The circle's centre, in percent of the canvas. */
  x: number;
  y: number;
  /** Percent of the canvas WIDTH, to the letters' baseline. */
  radius: number;
  /** Degrees; 0 is the top, clockwise positive; where the middle of the text sits. */
  centerAngle: number;
  reading: ArcReading;
  /** Fraction of the font size. */
  letterSpacing: number;
  /** Print pixels. */
  fontSize: number;
}

export interface ArcLetter {
  cluster: string;
  advance: number;
  /** Degrees round the circle. */
  theta: number;
  /** Clockwise turn of the letter, degrees. */
  turn: number;
  /** Where the middle of the letter's advance sits, canvas px. */
  x: number;
  y: number;
}

export interface ArcLayout {
  cx: number;
  cy: number;
  radiusPx: number;
  length: number;
  letters: ArcLetter[];
}

/** Width in px of `text` in the ring's font at the ring's size. */
export type Measure = (text: string) => number;

const RAD = Math.PI / 180;

/** The text a ring draws: the invisible variation selectors dropped (as
 *  `canvasText` does for a text) and trimmed, as the print trims it. */
export function ringText(text: string): string {
  return text.replace(/[\uFE0E\uFE0F]/g, '').trim();
}

/** A letter with its accents is one unit (Latin only in release 1). */
export function splitClusters(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  if (!Segmenter) return Array.from(text);
  return Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text), s => s.segment);
}

/**
 * The kerned advance of each cluster. A pair's kern belongs to the FIRST
 * letter (HarfBuzz's way; Fabric's own text-on-a-path puts it on the second,
 * which is why that is not used): advance_i = width(c_i) + kern(c_i, c_i+1),
 * kern being the pair's width less the two widths apart. The font must have
 * ligatures off, or a pair such as "fi" would measure as one glyph.
 */
export function clusterAdvances(clusters: readonly string[], measure: Measure): number[] {
  return clusters.map((c, i) => {
    const own = measure(c);
    const next = clusters[i + 1];
    return next === undefined ? own : own + (measure(c + next) - own - measure(next));
  });
}

export function ringLength(advances: readonly number[], spacingPx: number): number {
  return advances.reduce((sum, a) => sum + a, 0) + spacingPx * Math.max(0, advances.length - 1);
}

/** [angle round the circle, turn of the letter] per cluster. Rule 5.1. */
export function arcAngles(
  advances: readonly number[], radiusPx: number, centerAngle: number, reading: ArcReading, spacingPx: number,
): Array<{ theta: number; turn: number }> {
  const total = ringLength(advances, spacingPx);
  const half = total / (2 * radiusPx) / RAD;
  let run = 0;
  return advances.map(a => {
    const along = (run + a / 2) / radiusPx / RAD;
    run += a + spacingPx;
    if (reading === 'ccw') {
      const theta = centerAngle + half - along;
      return { theta, turn: theta + 180 };
    }
    const theta = centerAngle - half + along;
    return { theta, turn: theta };
  });
}

export function pointOn(cx: number, cy: number, radiusPx: number, thetaDeg: number): { x: number; y: number } {
  return { x: cx + radiusPx * Math.sin(thetaDeg * RAD), y: cy - radiusPx * Math.cos(thetaDeg * RAD) };
}

/** Every letter of a ring, placed. `measure` measures at the ring's size. */
export function arcLayout(spec: ArcSpec, canvasW: number, canvasH: number, measure: Measure): ArcLayout {
  const cx = (spec.x / 100) * canvasW;
  const cy = (spec.y / 100) * canvasH;
  const radiusPx = (spec.radius / 100) * canvasW;
  const clusters = splitClusters(ringText(spec.text));
  const advances = clusterAdvances(clusters, measure);
  const spacing = spec.letterSpacing * spec.fontSize;
  const angles = arcAngles(advances, radiusPx, spec.centerAngle, spec.reading, spacing);
  return {
    cx, cy, radiusPx, length: ringLength(advances, spacing),
    letters: clusters.map((cluster, i) => ({ cluster, advance: advances[i], ...angles[i], ...pointOn(cx, cy, radiusPx, angles[i].theta) })),
  };
}
