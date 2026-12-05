/**
 * A copy of each photo on our server, kept as the photo is added.
 *
 * Why: photos live only in the browser's own storage until Save & Continue.
 * Safari (and every browser on an iPhone, which all run Apple's WebKit) keeps
 * what a page saves inside another site's page only until Safari is closed,
 * and iOS closes it by itself in the background. Checked in the iOS simulator
 * 2026-12-04: the editor inside a holding page lost its saved photos at a full
 * Safari close; opened on its own it kept them. The design (where each photo
 * sits) is saved on our server, so the customer came back to cards that said
 * "Photo not on this device".
 *
 * So a page shown inside another page uploads each photo as it is added,
 * through the same chunked upload the submit uses, and the saved design names
 * the upload (`photoCopies`, keyed by the id the photo goes by in the design).
 * When the device's store comes back without a photo, the editor shows it from
 * that copy exactly as it shows a restored photo (restored-photos.ts).
 *
 * Every framed page, not only Apple's: the loss was seen on WebKit only, but
 * in-app browsers (Instagram, Facebook, WhatsApp) and phones short of storage
 * clear a page's store too, and cannot be tested from here. The price is a
 * stored photo for customers who never finish, until the retention clock.
 */

export interface ServerCopy {
  /** The upload on our server that holds the original. */
  uploadId: string;
  /** The original's size in pixels, as a browser shows it. */
  width: number;
  height: number;
}

const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_COPIES = 2000;
const MAX_SIDE = 100_000;

/** Whether this page should keep a server copy of every photo: it is shown
 *  inside another page (the embed), in any browser. The dashboard is a page of
 *  its own, where the browser keeps what it saves, and is left alone (unless
 *  the browser reports it is keeping nothing: useServerPhotoCopies's caller). */
export function wantsServerCopies(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    // Reading the top window threw: another site's page is holding this one.
    return true;
  }
}

/** The copies a saved design names, read defensively: the saved design is
 *  data from the server and may be old or malformed. An entry that is not a
 *  well-formed upload id with a size is left out. */
export function parsePhotoCopies(raw: unknown): Map<string, ServerCopy> {
  const out = new Map<string, ServerCopy>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [fileId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (out.size >= MAX_COPIES) break;
    if (!fileId || fileId.length > 100 || !value || typeof value !== 'object') continue;
    const { uploadId, width, height } = value as Record<string, unknown>;
    if (typeof uploadId !== 'string' || !UPLOAD_ID.test(uploadId)) continue;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= MAX_SIDE;
    if (!ok(width) || !ok(height)) continue;
    out.set(fileId, { uploadId, width: Math.round(width), height: Math.round(height) });
  }
  return out;
}

/** The copies, as saved in the design. */
export function serializePhotoCopies(copies: ReadonlyMap<string, ServerCopy>, named: ReadonlySet<string>): Record<string, ServerCopy> {
  const out: Record<string, ServerCopy> = {};
  copies.forEach((copy, fileId) => {
    if (named.has(fileId)) out[fileId] = { uploadId: copy.uploadId, width: copy.width, height: copy.height };
  });
  return out;
}
