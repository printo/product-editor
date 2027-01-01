import { fileExtension } from '@/lib/file-identity';
import { partitionByAllowedType, unsupportedFilesMessage } from '@/lib/upload-utils';
import { messageOf, reportClientError } from '@/lib/client-error-report';

/**
 * Client-side HEIC/HEIF (iPhone photo format) to JPEG conversion.
 *
 * Chrome, Firefox, and Android can't decode HEIC in <img>/canvas at all —
 * only Safari can, via Apple's own codec. So HEIC must be normalized to
 * JPEG at pick-time, before the file is ever previewed on the Fabric canvas
 * or uploaded. Once converted, it's just a JPEG for the rest of the
 * pipeline — no backend changes needed.
 *
 * heic2any is dynamically imported so its WASM decoder (~1-1.5MB) is only
 * fetched when a customer actually picks a HEIC file.
 */

const HEIC_EXTENSIONS = ['heic', 'heif'];
const HEIC_MIME_TYPES = ['image/heic', 'image/heif'];

export function isHeicFile(file: File): boolean {
  return (
    HEIC_EXTENSIONS.includes(fileExtension(file.name)) ||
    HEIC_MIME_TYPES.includes(file.type.toLowerCase())
  );
}

/** iPhone "Original" exports can be HEIC inside a file named .jpeg, so the
 * first bytes are read too: `....ftyp<brand>`. */
export async function isHeicPhoto(file: File): Promise<boolean> {
  if (isHeicFile(file)) return true;
  try {
    const head = new Uint8Array(await file.slice(4, 12).arrayBuffer());
    return /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(String.fromCharCode(...head));
  } catch {
    return false; // unreadable: left to the checks that follow, as before
  }
}

export class HeicConversionError extends Error {
  /** Which half of the conversion failed — see reportHeicFailure. */
  readonly stage: HeicFailureStage;

  constructor(message: string, stage: HeicFailureStage, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HeicConversionError';
    this.stage = stage;
  }
}

/**
 * 'load'   — the heic2any chunk itself never arrived (offline, a blocked or
 *            404'd chunk, a CSP that rejects it inside the embed iframe).
 *            Retrying usually works, and it is NOT a problem with the photo.
 * 'decode' — the chunk loaded and the decoder rejected this specific file.
 *            Retrying will fail identically; re-exporting as JPEG is the fix.
 *
 * The two used to share one bare `catch {}`, which discarded the underlying
 * error entirely — so a live failure reported by a customer could not be
 * told apart from a bad photo. Never widen this back into a single silent
 * catch.
 */
export type HeicFailureStage = 'load' | 'decode';

/** What each decoder said, for the report. heic2any rejects with a plain
 * `{code, message}` object, which `String()` turned into "[object Object]",
 * and the server step's reason used to reach only the customer's console, so
 * a dropped upload, an expired session and a bad photo all read the same. */
export interface HeicAttempts {
  heic2any: unknown;
  browser?: unknown;
  /** Absent: the server step was not available to this caller. */
  server?: unknown;
}

export function describeHeicAttempts(attempts: HeicAttempts): string {
  const part = (label: string, err: unknown) => `${label}: ${messageOf(err).message.slice(0, 160)}`;
  const parts = [part('heic2any', attempts.heic2any)];
  if (attempts.browser !== undefined) parts.push(part('browser', attempts.browser));
  parts.push(attempts.server === undefined ? 'server: not tried' : part('server', attempts.server));
  return parts.join('; ');
}

/**
 * What the customer is told. "Re-export it as JPEG" is right only when the
 * photo itself could not be read; when our server was never reached (the
 * upload dropped) or refused the page (its session had run out) the photo is
 * fine and the customer only needs to try again (2026-12-08: of three such
 * failures, none was the photo).
 */
export function heicFailureMessage(fileName: string, serverError: unknown): string {
  const status = (serverError as { status?: unknown } | undefined)?.status;
  if (status === 401 || status === 403) {
    return `"${fileName}" couldn't be added because this page has been open too long. ` +
      `Please reload the page and add it again.`;
  }
  if (serverError instanceof TypeError) {
    return `"${fileName}" couldn't be uploaded because the connection dropped. ` +
      `Please check your internet connection and add it again.`;
  }
  return `"${fileName}" is an iPhone photo (HEIC) that couldn't be converted. ` +
    `Please re-export it as JPEG from Photos and add it again.`;
}

function reportHeicFailure(stage: HeicFailureStage, file: File, cause: unknown, attempts: HeicAttempts): void {
  const detail = describeHeicAttempts(attempts);
  console.error(
    `[heic-convert] ${stage} failed for "${file.name}" ` +
      `(${file.type || 'no mime'}, ${file.size} bytes): ${detail}`,
  );
  // A chunk that never arrived is ours to fix; a photo the decoder rejects is
  // usually the photo, so it is reported as a warning. The file name is left
  // out: it is the customer's.
  reportClientError({
    kind: 'heic',
    level: stage === 'load' ? 'error' : 'warning',
    message: `HEIC ${stage} failed (${file.type || 'no mime'}, ${Math.round(file.size / 1024)} KB): ${detail}`,
    stack: cause instanceof Error ? cause.stack : undefined,
  });
}

/**
 * Second-chance decode using the browser's own image pipeline.
 *
 * heic2any bundles a 2021 build of libheif, which rejects some HEICs current
 * iPhones produce (10-bit HEVC, certain HDR/Live Photo containers). Safari
 * and iOS decode those natively via Apple's system codec, and HEIC uploads
 * come overwhelmingly from iPhones — so when the bundled decoder gives up,
 * the platform underneath it very often succeeds. Chrome/Firefox have no HEIC
 * codec and throw here, which is fine: they land back on the caller's error.
 *
 * Off-screen canvas only — never attached to the document.
 */
/**
 * Last-resort decode on the server, where a current libheif runs.
 *
 * This is the path that actually rescues a modern iPhone photo. `heic2any`
 * bundles a 2021 libheif that cannot read the `tmap` gain-map HDR structure
 * iOS 18 writes, and the browser fallback above only exists on Safari/iOS —
 * Chrome and Firefox ship no HEIC codec at all. So on the desktop browsers
 * most customers use, neither client-side attempt can succeed and this is the
 * only thing standing between the customer and "please re-export as JPEG".
 *
 * Built by the caller because only it knows which proxy to talk to (embed vs
 * internal) and how to authenticate — keeping this module free of both.
 */
export type ServerHeicConverter = (file: File) => Promise<File>;

export function createServerHeicConverter(
  apiBase: string,
  getAuthHeaders: () => Record<string, string>,
): ServerHeicConverter {
  return async (file: File): Promise<File> => {
    const blob = await fetchJpeg(`${apiBase}/heic/convert`, file, getAuthHeaders);
    if (blob.size === 0) throw new Error('server returned an empty image');
    return new File([blob], jpegName(file.name), {
      type: 'image/jpeg',
      lastModified: file.lastModified,
    });
  };
}

const SERVER_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
/** Per try, upload and reply together: a stalled reply otherwise never ends. */
const ATTEMPT_TIMEOUT_MS = 120_000;
const GATEWAY_STATUS = new Set([502, 503, 504]);

/**
 * Asks again when the connection drops, including part-way through reading the
 * JPEG (several MB): in production the server had converted the photo and the
 * reply never arrived. Any other answer is final.
 */
async function fetchJpeg(
  url: string,
  file: File,
  getAuthHeaders: () => Record<string, string>,
  attempt = 1,
): Promise<Blob> {
  // Absent before Safari 16, where the try simply has no limit.
  const signal = AbortSignal.timeout?.(ATTEMPT_TIMEOUT_MS);
  try {
    const body = new FormData();
    body.append('file', file, file.name);
    // No Content-Type header: the browser must set the multipart boundary.
    const res = await fetch(url, {
      method: 'POST',
      headers: getAuthHeaders(),
      body,
      signal,
    });
    if (!res.ok) {
      throw Object.assign(new Error(`server HEIC convert failed: ${res.status}`), { status: res.status });
    }
    return await res.blob();
  } catch (caught) {
    // A timeout is a dropped connection, for the retry and for what the customer is told.
    // Older Chrome reports one that fires while the reply is being read as AbortError.
    const err = signal?.aborted || (caught as Error | undefined)?.name === 'TimeoutError'
      ? new TypeError('server HEIC convert timed out')
      : caught;
    const status = (err as { status?: number }).status;
    const dropped = err instanceof TypeError || GATEWAY_STATUS.has(status ?? 0);
    if (!dropped || attempt >= SERVER_ATTEMPTS) throw err;
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * attempt));
    return fetchJpeg(url, file, getAuthHeaders, attempt + 1);
  }
}

function jpegName(name: string): string {
  return name.replace(/\.(heic|heif|jpe?g|png)$/i, '') + '.jpg';
}

async function decodeHeicViaBrowser(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2d canvas context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92),
    );
    if (!blob) throw new Error('canvas.toBlob returned null');
    return blob;
  } finally {
    bitmap.close();
  }
}

/**
 * Converts a single HEIC/HEIF File to JPEG. Non-HEIC files pass through
 * unchanged, so callers can await this unconditionally on every pick.
 *
 * Three decoders are tried in order, cheapest first:
 *   1. heic2any        — no round-trip, but a 2021 libheif: fails on the
 *                        tmap gain-map HDR photos current iPhones produce.
 *   2. the browser     — free and instant where it exists, i.e. Safari/iOS
 *                        only; Chrome and Firefox have no HEIC codec.
 *   3. the server      — current libheif, works everywhere, costs one upload.
 *
 * Throws HeicConversionError only when all available decoders fail.
 */
export async function convertHeicFileIfNeeded(
  file: File,
  serverConvert?: ServerHeicConverter,
): Promise<File> {
  if (!(await isHeicPhoto(file))) return file;

  let result: Blob | Blob[] | null = null;
  // Kept for the report if every decoder fails: the FIRST failure describes
  // the photo, while later ones mostly describe the browser ("no HEIC codec"),
  // which says nothing useful about why this file could not be read.
  let primaryError: unknown = null;
  let stage: HeicFailureStage = 'decode';

  // 1. heic2any — no network round-trip when it works.
  try {
    const { default: heic2any } = await import('heic2any');
    result = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.92 });
  } catch (err) {
    primaryError = err;
    // A failed dynamic import is a chunk-load problem, not a bad photo.
    stage = err instanceof Error && /import|chunk|fetch|network/i.test(err.message)
      ? 'load'
      : 'decode';
  }

  const attempts: HeicAttempts = { heic2any: primaryError };

  // 2. The browser's own codec — Safari/iOS only.
  if (result === null) {
    try {
      result = await decodeHeicViaBrowser(file);
    } catch (err) {
      attempts.browser = err;
      console.error('[heic-convert] browser codec unavailable or failed:', err);
    }
  }

  // 3. The server — current libheif. Returns a finished File, not a Blob.
  if (result === null && serverConvert) {
    try {
      return await serverConvert(file);
    } catch (err) {
      attempts.server = err;
      console.error('[heic-convert] server conversion failed:', err);
    }
  }

  if (result === null) {
    reportHeicFailure(stage, file, primaryError, attempts);
    throw new HeicConversionError(
      heicFailureMessage(file.name, attempts.server),
      stage,
      { cause: primaryError },
    );
  }

  // heic2any returns an array for multi-image HEIC (e.g. a Live Photo's
  // paired frames) — the first frame is the actual photo.
  const blob = Array.isArray(result) ? result[0] : result;
  return new File([blob], jpegName(file.name), {
    type: 'image/jpeg',
    lastModified: file.lastModified,
  });
}

export interface HeicConversionFailure {
  file: File;
  message: string;
}

/**
 * Batch variant for multi-file pickers/drops. Never throws — a file that
 * fails to convert is bucketed into `failures` (with its own message) so it
 * doesn't block the rest of the selection.
 */
export async function convertHeicFiles(
  files: File[],
  serverConvert?: ServerHeicConverter,
): Promise<{ converted: File[]; failures: HeicConversionFailure[] }> {
  const converted: File[] = [];
  const failures: HeicConversionFailure[] = [];
  // Sequential on purpose: a 24 MP HEIC decode is heavy, and a 20-photo pick
  // decoding in parallel would either wedge a phone's memory (client path) or
  // open 20 concurrent conversion requests (server path).
  for (const file of files) {
    try {
      converted.push(await convertHeicFileIfNeeded(file, serverConvert));
    } catch (err) {
      failures.push({
        file,
        message: err instanceof Error ? err.message : `"${file.name}" couldn't be converted.`,
      });
    }
  }
  return { converted, failures };
}

/**
 * Convenience wrapper for multi-file pickers/drops: converts any HEIC files,
 * then partitions the result by the backend-allowed extension list, merging
 * both kinds of rejection (wrong format, failed HEIC conversion) into one
 * user-facing warning string. Keeps handleFileChange/handleDrop in sync so
 * they can't drift on how the two rejection paths are combined.
 */
export async function convertAndPartitionFiles(
  files: File[],
  serverConvert?: ServerHeicConverter,
): Promise<{ accepted: File[]; warning: string | null }> {
  const { converted, failures } = await convertHeicFiles(files, serverConvert);
  const { accepted, rejected } = partitionByAllowedType(converted);
  const warnings = [
    ...(rejected.length > 0 ? [unsupportedFilesMessage(rejected)] : []),
    ...failures.map(f => f.message),
  ];
  return { accepted, warning: warnings.length > 0 ? warnings.join(' ') : null };
}
