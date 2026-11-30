import { randomId } from './random-id';
import { reportClientError } from './client-error-report';
/**
 * IndexedDB-backed File persistence for the editor.
 *
 * Background: the canvas auto-save (page.tsx → /api/canvas-state/{orderId})
 * strips `originalFile` from the JSON because Files can't be serialised. After
 * a refresh the dataUrl previews come back fine, but submitting / re-rendering
 * needs the original File. This module persists the raw blob client-side
 * keyed by a stable `fileId` so it survives reloads.
 *
 * Trade-offs:
 *  - IndexedDB has a per-origin quota (typically 50%–60% of free disk on
 *    desktop, less on mobile). 200 photos × 5 MB ≈ 1 GB; usually OK on
 *    desktop, may evict on phones. We don't shard or compress.
 *  - Single-process; if the user opens the same order in two tabs, both write
 *    to the same store. Last write wins. That matches the existing canvas
 *    state behavior.
 */

const DB_NAME = "product-editor-files";
const DB_VERSION = 2;
const STORE = "files";
// Smartcrop results — keyed by `${fileId}:${w}x${h}:${rotation}`. Computing a
// crop scans every pixel of the source image (~50–200 ms per 12 MP photo), so
// re-running on the same input is wasted work. Tiny JSON values; safe to keep
// across sessions until the file is removed.
const CROP_STORE = "crop_cache";

interface FileRecord {
  fileId: string;
  orderId: string;
  /** The photo as a Blob (a page opened on its own). */
  blob?: Blob;
  /** The photo's raw bytes (a page inside another site's page; see `keptAsData`). */
  data?: ArrayBuffer;
  name: string;
  type: string;
  lastModified: number;
  createdAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

// ── In-memory fallback (Phase 3 — storage degrade path) ─────────────────────
// Safari ITP can block IndexedDB entirely inside a cross-site iframe (and
// private mode elsewhere). Rather than silently losing persistence, file
// operations transparently fall back to this Map: fileIds still get
// assigned (the B1 self-stabilising effect drains), submit and re-render
// keep working — only refresh durability is lost, and the UI is told via
// getPersistenceMode() so it can warn once.
const memFiles = new Map<string, FileRecord>();
let persistenceMode: "unknown" | "durable" | "memory" = "unknown";

export function getPersistenceMode(): "unknown" | "durable" | "memory" {
  return persistenceMode;
}

function openDb(): Promise<IDBDatabase> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    persistenceMode = "memory";
    return Promise.reject(new Error("IndexedDB unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "fileId" });
        store.createIndex("orderId", "orderId", { unique: false });
      }
      if (!db.objectStoreNames.contains(CROP_STORE)) {
        // Keyed by composite string; value is { x, y, width, height }.
        db.createObjectStore(CROP_STORE);
      }
    };
    req.onsuccess = () => { persistenceMode = "durable"; resolve(req.result); };
    req.onerror = () => { persistenceMode = "memory"; reject(req.error); };
  });
  // Blocked/erroring opens must not cache a rejected promise forever —
  // allow a later retry (e.g. user grants storage access).
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

// In-memory fast-path so repeat lookups within a session don't pay an IDB
// round-trip. Cleared when the page reloads — IDB is the durable layer.
const cropMemo = new Map<string, { x: number; y: number; width: number; height: number }>();

export type CropResult = { x: number; y: number; width: number; height: number };

export async function getCachedCrop(key: string): Promise<CropResult | null> {
  const memo = cropMemo.get(key);
  if (memo) return memo;
  try {
    const db = await openDb();
    const value: CropResult | undefined = await new Promise((resolve, reject) => {
      const req = db.transaction(CROP_STORE, "readonly").objectStore(CROP_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (value) cropMemo.set(key, value);
    return value || null;
  } catch {
    return null;
  }
}

export async function setCachedCrop(key: string, value: CropResult): Promise<void> {
  cropMemo.set(key, value);
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const req = db.transaction(CROP_STORE, "readwrite").objectStore(CROP_STORE).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // IDB write failed (quota? blocked?) — memo cache still serves the session.
  }
}

function tx(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return openDb().then(db => db.transaction(STORE, mode).objectStore(STORE));
}

/** Runs one write and resolves only once its transaction has committed. A
 *  request can succeed and the transaction still abort afterwards; then
 *  nothing was stored, so "saved" must wait for the commit.
 *
 *  It fails only when the transaction aborts, and with the real error. A
 *  failed request reaches the transaction's error event while the
 *  transaction has no error of its own yet (it gets one when it aborts, a
 *  moment later), so rejecting there would reject with nothing: a full device
 *  would no longer be told apart from any other failure. */
function commitWrite(run: (store: IDBObjectStore) => void): Promise<void> {
  return openDb().then(db => new Promise<void>((resolve, reject) => {
    const txn = db.transaction(STORE, "readwrite");
    let requestError: unknown = null;
    txn.oncomplete = () => resolve();
    txn.onerror = event => {
      requestError = (event.target as IDBRequest | null)?.error ?? requestError;
    };
    txn.onabort = () => reject(txn.error ?? requestError ?? new Error("IndexedDB transaction aborted"));
    run(txn.objectStore(STORE));
  }));
}

/** A photo kept only in this tab's memory is lost on refresh. Say so, with
 *  the error's name and nothing about the photo, so the team can see how
 *  often it happens and on which devices. */
function reportKeptInMemory(err: unknown): void {
  const name = (err as { name?: string } | null)?.name || "unknown";
  reportClientError({
    kind: "photo-save",
    level: "warning",
    message: `Photo kept in memory only, not on the device store (error: ${name})`,
    stack: `Store mode: ${getPersistenceMode()}`,
  });
}

const makeFileId = randomId;

/** Thrown when persistence is genuinely out of space (after one prune+retry).
 *  Callers surface a "photos can't be backed up on this device" notice. */
export class FileStoreQuotaError extends Error {
  constructor() {
    super("IndexedDB quota exceeded — file persistence degraded");
    this.name = "FileStoreQuotaError";
  }
}

function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "QuotaExceededError"
    : (err as { name?: string } | null)?.name === "QuotaExceededError";
}

/** Advisory only — Safari private mode returns null; the estimate covers the
 *  whole origin, not just this DB. Never block on it. */
export async function estimateUsage(): Promise<{ usage: number; quota: number } | null> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
    const { usage, quota } = await navigator.storage.estimate();
    if (typeof usage !== "number" || typeof quota !== "number") return null;
    return { usage, quota };
  } catch {
    return null;
  }
}

interface OrderFootprint {
  orderId: string;
  bytes: number;
  count: number;
  newestCreatedAt: number;
}

/** One cursor pass over the store summing blob sizes per order. */
export async function getOrderFootprints(): Promise<OrderFootprint[]> {
  const store = await tx("readonly");
  return new Promise((resolve, reject) => {
    const acc = new Map<string, OrderFootprint>();
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve(Array.from(acc.values()));
      const rec = cursor.value as FileRecord;
      const entry = acc.get(rec.orderId) || {
        orderId: rec.orderId, bytes: 0, count: 0, newestCreatedAt: 0,
      };
      entry.bytes += rec.data?.byteLength ?? rec.blob?.size ?? 0;
      entry.count += 1;
      entry.newestCreatedAt = Math.max(entry.newestCreatedAt, rec.createdAt || 0);
      acc.set(rec.orderId, entry);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// Bounds (Phase 3): stale orders age out after a week (well under the 30-day
// server-side CanvasData expiry); above the soft budget or half the origin
// quota, remaining non-current orders evict oldest-first.
const MAX_ORDER_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SOFT_BUDGET_BYTES = 800 * 1024 * 1024;

/**
 * Bound the store: never touches the CURRENT order (post-submit resume is a
 * Phase 1 guarantee). Failures are swallowed — pruning is best-effort.
 */
export async function pruneStaleOrders(currentOrderId: string): Promise<void> {
  try {
    const footprints = (await getOrderFootprints()).filter(f => f.orderId !== currentOrderId);
    if (footprints.length === 0) return;

    const now = Date.now();
    const stale = footprints.filter(f => now - f.newestCreatedAt > MAX_ORDER_AGE_MS);
    for (const f of stale) {
      await deleteOrder(f.orderId).catch(() => {});
    }

    let remaining = footprints.filter(f => now - f.newestCreatedAt <= MAX_ORDER_AGE_MS);
    let totalBytes = remaining.reduce((n, f) => n + f.bytes, 0);
    const est = await estimateUsage();
    const overQuota = est ? est.quota > 0 && est.usage / est.quota > 0.5 : false;
    if (totalBytes > SOFT_BUDGET_BYTES || overQuota) {
      remaining = remaining.sort((a, b) => a.newestCreatedAt - b.newestCreatedAt);
      for (const f of remaining) {
        if (totalBytes <= SOFT_BUDGET_BYTES && !overQuota) break;
        await deleteOrder(f.orderId).catch(() => {});
        totalBytes -= f.bytes;
      }
    }
  } catch {
    // Best-effort only.
  }
}

// ── Stored photos are copies, and are checked when read back ───────────────
// Every browser on an iPhone runs Apple's WebKit, Chrome included. Storing the
// File that came from the photo picker kept a reference to the picker's
// temporary file rather than the photo's bytes; once iOS removed that file the
// record read back as nothing, and after a refresh every card was drawn white
// with the photo still counted as placed (seen 2026-11-20, Chrome on iPhone,
// confirmed blank in the canvas editor too). So the bytes are copied into a
// Blob of their own before they are stored, two photos at a time so a large
// pick does not hold every photo in memory at once, and a record that cannot
// be read is left out on restore: its card then says the photo is not on this
// device, and the submit names it, instead of printing nothing.
const COPY_SLOTS = 2;
let copiesRunning = 0;
const copyQueue: Array<() => void> = [];

async function withCopySlot<T>(fn: () => Promise<T>): Promise<T> {
  while (copiesRunning >= COPY_SLOTS) {
    await new Promise<void>(resolve => copyQueue.push(resolve));
  }
  copiesRunning += 1;
  try {
    return await fn();
  } finally {
    copiesRunning -= 1;
    copyQueue.shift()?.();
  }
}

/** The photo's bytes in a Blob of their own; the File itself if it cannot be
 *  read now (it is then stored as before, and the read-back check decides). */
async function ownCopy(file: File): Promise<Blob> {
  try {
    return await withCopySlot(async () => new Blob([await file.arrayBuffer()], { type: file.type }));
  } catch {
    return file;
  }
}

// Inside another site's page an iPhone browser kept the record but could not
// read the Blob in it after a refresh ("kept but unreadable", Chrome on iPhone
// inside printo.in, 2026-11-22, from the missing-photos report), even as the
// copy above. Raw bytes are stored inside the database itself rather than as a
// separate Blob, so a framed page keeps them that way. Opened on its own the
// page keeps the Blob: it is read lazily, while raw bytes are all held in
// memory once a design comes back, which a very large order would feel.
function keptAsData(): boolean {
  try {
    return typeof window !== "undefined" && window.self !== window.top;
  } catch {
    return true;
  }
}

/** Whether a stored photo can still be read: one byte is enough to tell. */
async function isReadable(rec: FileRecord): Promise<boolean> {
  if (rec.data) return rec.data.byteLength > 0;
  const blob = rec.blob;
  if (!blob || blob.size === 0) return false;
  try {
    return (await blob.slice(0, 1).arrayBuffer()).byteLength === 1;
  } catch {
    return false;
  }
}

export async function saveFile(orderId: string, file: File): Promise<string> {
  if (!keptAsData()) return saveRecord(orderId, file, { blob: await ownCopy(file) });
  // Held for the whole save, so a large pick keeps at most two photos' bytes
  // in memory while they are written.
  return withCopySlot(async () => {
    let photo: Pick<FileRecord, "blob" | "data">;
    try {
      photo = { data: await file.arrayBuffer() };
    } catch {
      photo = { blob: file };
    }
    return saveRecord(orderId, file, photo);
  });
}

async function saveRecord(
  orderId: string,
  file: File,
  photo: Pick<FileRecord, "blob" | "data">,
): Promise<string> {
  const fileId = makeFileId();
  const record: FileRecord = {
    fileId,
    orderId,
    ...photo,
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
    createdAt: Date.now(),
  };
  const putOnce = async (): Promise<string> => {
    await commitWrite(store => { store.put(record); });
    return fileId;
  };
  try {
    return await putOnce();
  } catch (err) {
    if (!isQuotaError(err)) {
      // IndexedDB unavailable (ITP-blocked iframe, private mode) or the write
      // did not commit: degrade to the in-memory map so fileIds resolve and
      // in-session flows keep working. Refresh durability is lost; the UI
      // warns once, and the team hears about it (reportKeptInMemory).
      memFiles.set(fileId, record);
      persistenceMode = "memory";
      reportKeptInMemory(err);
      return fileId;
    }
    // Out of space: reclaim stale orders once, retry once, then surface a
    // typed error so the editor can warn that persistence is degraded
    // (previously this was swallowed and the photo silently printed blank
    // after a refresh — a quota-triggered wrong print).
    await pruneStaleOrders(orderId);
    try {
      return await putOnce();
    } catch (err2) {
      if (isQuotaError(err2)) throw new FileStoreQuotaError();
      throw err2;
    }
  }
}

function recordToFile(rec: FileRecord): File {
  const bytes: BlobPart = rec.data ?? rec.blob ?? new Blob();
  return new File([bytes], rec.name, { type: rec.type, lastModified: rec.lastModified });
}

/** What the last `getFilesForOrder` found for an order, for the report sent
 *  when a restored design names photos this device no longer has. */
export interface OrderFilesReadout {
  /** Whether IndexedDB opened at all on this page. */
  storeOpened: boolean;
  /** Records kept for the order, readable or not. */
  recordsForOrder: number;
  /** Of those, how many could not be read back. */
  unreadable: number;
  /** Of those, how many were kept as raw bytes rather than a Blob. */
  keptAsData: number;
}

const readouts = new Map<string, OrderFilesReadout>();

export function lastOrderFilesReadout(orderId: string): OrderFilesReadout | null {
  return readouts.get(orderId) ?? null;
}

/** Every record in the store, for any order; null when the store won't open. */
export async function countStoredFiles(): Promise<number | null> {
  try {
    const store = await tx("readonly");
    return await new Promise<number>((resolve, reject) => {
      const req = store.count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

/** This order's stored photos that can still be read (see `isReadable`). */
export async function getFilesForOrder(orderId: string): Promise<Map<string, File>> {
  let storeOpened = false;
  const records: FileRecord[] = [];
  memFiles.forEach(rec => {
    if (rec.orderId === orderId) records.push(rec);
  });
  try {
    const store = await tx("readonly");
    storeOpened = true;
    await new Promise<void>((resolve, reject) => {
      const idx = store.index("orderId");
      const req = idx.openCursor(IDBKeyRange.only(orderId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        records.push(cursor.value as FileRecord);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    // memory-mode: whatever this session holds
  }
  // Checked after the cursor is done: awaiting inside it would end the transaction.
  const readable = await Promise.all(records.map(isReadable));
  const out = new Map<string, File>();
  records.forEach((rec, i) => {
    if (readable[i]) out.set(rec.fileId, recordToFile(rec));
  });
  readouts.set(orderId, {
    storeOpened,
    recordsForOrder: records.length,
    unreadable: records.length - out.size,
    keptAsData: records.filter(rec => rec.data).length,
  });
  return out;
}

export async function deleteOrder(orderId: string): Promise<void> {
  memFiles.forEach((rec, id) => {
    if (rec.orderId === orderId) memFiles.delete(id);
  });
  try {
    const store = await tx("readwrite");
    return await new Promise((resolve, reject) => {
      const idx = store.index("orderId");
      const req = idx.openCursor(IDBKeyRange.only(orderId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        cursor.delete();
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    // memory-mode: already cleared above
  }
}

/**
 * Delete this order's records that `referenced` does not name and that are at
 * least `minAgeMs` old. Returns how many were deleted.
 *
 * The age floor is what makes this safe with the order open in a second tab:
 * that tab's newest photos are referenced only by its own in-memory state,
 * which this tab cannot see.
 */
export async function pruneUnreferencedFiles(
  orderId: string,
  referenced: ReadonlySet<string>,
  minAgeMs: number,
): Promise<number> {
  const cutoff = Date.now() - minAgeMs;
  const isOrphan = (rec: FileRecord) =>
    !referenced.has(rec.fileId) && (rec.createdAt || 0) <= cutoff;
  let deleted = 0;
  memFiles.forEach((rec, id) => {
    if (rec.orderId === orderId && isOrphan(rec)) {
      memFiles.delete(id);
      deleted += 1;
    }
  });
  try {
    const store = await tx("readwrite");
    return await new Promise((resolve, reject) => {
      const req = store.index("orderId").openCursor(IDBKeyRange.only(orderId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(deleted);
        if (isOrphan(cursor.value as FileRecord)) {
          cursor.delete();
          deleted += 1;
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return deleted; // memory-mode: already pruned above
  }
}

export async function deleteFile(fileId: string): Promise<void> {
  memFiles.delete(fileId);
  try {
    const store = await tx("readwrite");
    return await new Promise((resolve, reject) => {
      const req = store.delete(fileId);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // memory-mode: already cleared above
  }
}
