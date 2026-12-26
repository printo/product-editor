/** One colour of a design: how much of it there is, and whether a picture holds it. */
export interface UsedColour { amount: number; inPicture: boolean }

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

/** `#rrggbb` in lower case, or null for no colour (transparent) or one written another way. */
export function hexColour(colour: string | null | undefined): string | null {
  const c = (colour ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  return /^#[0-9a-f]{3}$/.test(c) ? `#${[...c.slice(1)].map(x => x + x).join('')}` : null;
}

/** Near enough to white to be the paper (`_is_white` in services/vector_print.py). */
export const isWhite = (hex: string) => Math.min(...channels(hex)) >= 250;

/** How different two colours look ("redmean"). */
function distance(a: string, b: string): number {
  const [r1, g1, b1] = channels(a);
  const [r2, g2, b2] = channels(b);
  const red = (r1 + r2) / 2;
  return (2 + red / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - red) / 256) * (b1 - b2) ** 2;
}

/**
 * Which colours to change, and to what, so a design prints in at most `limit`.
 * Empty when it already does. Each time the closest two become one. Text and
 * shapes give way first, so a logo keeps its colours while anything else can
 * change; between equals the one covering less gives way.
 * `whiteCanReplace` is false where white is the bare paper on some side: an
 * item turned white there would vanish.
 */
export function matchColours(
  used: ReadonlyMap<string, UsedColour>, limit: number, whiteCanReplace: boolean,
): Map<string, string> {
  const left = new Map(used);
  const changes = new Map<string, string>();
  while (left.size > limit) {
    const typed = [...left].some(([, u]) => !u.inPicture);
    let best: { from: string; to: string; far: number } | null = null;
    for (const [from, a] of left) {
      if (typed && a.inPicture) continue;
      for (const [to, b] of left) {
        if (from === to || (isWhite(to) && !whiteCanReplace)) continue;
        if (a.inPicture === b.inPicture && (a.amount > b.amount || (a.amount === b.amount && from < to))
          && !(isWhite(from) && !whiteCanReplace)) continue;
        const far = distance(from, to);
        if (!best || far < best.far) best = { from, to, far };
      }
    }
    if (!best) break;
    const { from, to } = best;
    const [gone, kept] = [left.get(from)!, left.get(to)!];
    left.set(to, { ...kept, amount: kept.amount + gone.amount });
    left.delete(from);
    changes.forEach((target, source) => { if (target === from) changes.set(source, to); });
    changes.set(from, to);
  }
  return changes;
}
