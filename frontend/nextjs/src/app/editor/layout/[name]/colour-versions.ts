import { isWhite } from '@/lib/colour-match';
import { inksOf } from '@/lib/line-art';

export type VersionName = 'Colour' | 'Black' | 'White' | 'Own colour';

const ownColour = new WeakSet<File>();

export function versionName(file: File): VersionName {
  if (ownColour.has(file)) return 'Own colour';
  const inks = inksOf(file) ?? [];
  if (inks.length > 0 && inks.every(([ink]) => ink === '#000000')) return 'Black';
  if (inks.length > 0 && inks.every(([ink]) => isWhite(ink))) return 'White';
  return 'Colour';
}

type Convert = (file: File, colours: number, recolour?: ReadonlyMap<string, string>) => Promise<File | null>;

/** A one-ink version in a colour the customer picked. */
export async function inColour(single: File, colour: string, convert: Convert): Promise<File | null> {
  const made = await convert(single, 1, new Map((inksOf(single) ?? []).map(([ink]) => [ink, colour])));
  if (made) ownColour.add(made);
  return made;
}

/** The ways a converted picture can print: in its colours, all black, and all
 *  white where `white` can be seen. `drawn` is what the order's number of
 *  colours made of `from`. A version that could not be made is left out. */
export async function colourVersions(from: File, drawn: File, white: boolean, convert: Convert): Promise<File[]> {
  const made: File[] = [drawn];
  const single = versionName(drawn) === 'Colour' ? await convert(from, 1) : drawn;
  if (single) {
    const target = versionName(single) === 'White' ? '#000000' : '#ffffff';
    made.push(single);
    if (white || target === '#000000') {
      const other = await convert(single, 1, new Map((inksOf(single) ?? []).map(([ink]) => [ink, target])));
      if (other) made.push(other);
    }
  }
  const order: VersionName[] = ['Colour', 'Black', 'White'];
  return order.flatMap(name => made.find(f => versionName(f) === name && (white || name !== 'White')) ?? []);
}
