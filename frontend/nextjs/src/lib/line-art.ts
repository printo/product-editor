type AuthHeaders = (() => Record<string, string>) | undefined;

async function askConverter(file: File, apiBase: string, getAuthHeaders: AuthHeaders, fields: Record<string, string>): Promise<Response> {
  const body = new FormData();
  body.append('file', file, file.name);
  Object.entries(fields).forEach(([name, value]) => body.append(name, value));
  const headers = new Headers(getAuthHeaders?.());
  headers.delete('Content-Type'); // FormData sets its own, with the boundary
  return fetch(`${apiBase}/vector/line-art`, { method: 'POST', body, headers });
}

const artName = (file: File) => `${file.name.replace(/(-line-art)?\.[^.]+$/, '')}-line-art.png`;

/** What a vector layout prints in place of an uploaded picture
 *  (services/line_art.py), or null to keep the picture: it needs no change, or
 *  the server could not convert it. */
export async function fetchLineArt(
  file: File, apiBase: string, getAuthHeaders?: () => Record<string, string>,
): Promise<File | null> {
  try {
    const res = await askConverter(file, apiBase, getAuthHeaders, {});
    if (res.status !== 200) return null;
    return new File([await res.blob()], artName(file), { type: 'image/png' });
  } catch {
    return null;
  }
}

/** A colour (`#rrggbb`) of a converted picture and how many pixels it covers. */
export type Ink = [string, number];

/** The exact colours of pictures the server has converted or checked. It is the
 *  server's reading, as some browsers alter pixels a page reads back. */
const knownInks = new WeakMap<File, Ink[]>();
export const inksOf = (file: File): Ink[] | undefined => knownInks.get(file);
/** For a preview standing in for a picture the server holds and has read. */
export const rememberInks = (file: File, inks: Ink[]) => { knownInks.set(file, inks); };

const BUSY_TRIES = 3;
const BUSY_WAIT_MS = 3000;

/** The picture as solid shapes in at most `colours` colours, for an order that
 *  prints a set number: the same file when it already is, null when it could
 *  not be made. `recolour` changes colours of a picture already converted. */
export async function fetchColourArt(
  file: File, apiBase: string, getAuthHeaders: AuthHeaders,
  { colours, white, recolour }: { colours: number; white: boolean; recolour?: ReadonlyMap<string, string> },
): Promise<File | null> {
  try {
    const fields: Record<string, string> = { colours: String(colours) };
    if (white) fields.white = '1';
    if (recolour) fields.recolour = [...recolour].map(pair => pair.map(c => c.slice(1)).join('>')).join(',');
    let res = await askConverter(file, apiBase, getAuthHeaders, fields);
    for (let tries = 1; res.status === 429 && tries < BUSY_TRIES; tries++) {
      await new Promise(resolve => setTimeout(resolve, BUSY_WAIT_MS));
      res = await askConverter(file, apiBase, getAuthHeaders, fields);
    }
    if (!res.ok) return null;
    const { inks, art } = await res.json() as { inks: Ink[] | null; art: string | null };
    if (!inks) return null;
    const made = art
      ? new File([Uint8Array.from(atob(art), c => c.charCodeAt(0))], artName(file), { type: 'image/png' })
      : file;
    knownInks.set(made, inks);
    return made;
  } catch {
    return null;
  }
}
