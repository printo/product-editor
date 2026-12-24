/**
 * Pre-submit guards (Phase 3): empty-surface and duplicate-fill detection.
 * Pure collectors in the dpi-utils.ts style — warn-and-proceed only, the
 * banners never block a submit.
 */

import { fileFingerprint } from '@/lib/file-identity';

const WHITE = '#ffffff';

interface FrameLike {
  originalFile: File | null;
  fileId?: string;
}

interface CanvasLike {
  frames: ReadonlyArray<FrameLike>;
  overlays?: ReadonlyArray<{ templateId?: string; templateEdited?: boolean }>;
  bgColor?: string;
}

interface SurfaceLike {
  key: string;
  label?: string;
  canvases: ReadonlyArray<CanvasLike>;
}

export interface EmptySurface {
  key: string;
  label: string;
  /** What the side prints without a photo: nothing, its background colour, or its template's design. */
  prints: 'nothing' | 'colour' | 'template';
}

/**
 * Surfaces that will print without a photo: no canvases at all, or every
 * frame photo-less with no text or picture the customer added on it. A frame
 * with a fileId but no recovered File does NOT count as empty — the
 * lost-photo submit guard owns that case.
 */
export function collectEmptySurfaces(surfaces: ReadonlyArray<SurfaceLike>): EmptySurface[] {
  if (surfaces.length <= 1) return [];
  return surfaces
    .filter(s =>
      s.canvases.length === 0 ||
      s.canvases.every(c => c.frames.every(f => !f.originalFile && !f.fileId)
        // The customer's own text or pictures print without a photo too.
        && !c.overlays?.some(o => !o.templateId || o.templateEdited))
    )
    .map(s => ({ key: s.key, label: s.label || s.key, prints: printsWithoutPhoto(s) }));
}

function printsWithoutPhoto(s: SurfaceLike): EmptySurface['prints'] {
  if (s.canvases.some(c => c.overlays?.length)) return 'template';
  return s.canvases.some(c => c.bgColor && c.bgColor.toLowerCase() !== WHITE) ? 'colour' : 'nothing';
}

export interface DuplicateFill {
  fileName: string;
  placements: string[];   // human labels, e.g. "Front" or "Image 3, photo 1"
}

/** Fingerprint used to mark deliberate duplication (qty auto-fill). */
export function duplicateFingerprint(f: File): string {
  return fileFingerprint(f);
}

/**
 * Photos placed more than once, excluding fingerprints the customer
 * duplicated deliberately (qty auto-fill / fill-with-picked mark them).
 */
export function collectDuplicateFills(
  // A group without a label is the one design of a single-sided product: its
  // cards are named "Image N" on screen, so the warning names them the same.
  groups: ReadonlyArray<{ label?: string; canvases: ReadonlyArray<CanvasLike> }>,
  intentional: ReadonlySet<string>,
): DuplicateFill[] {
  const seen = new Map<string, { fileName: string; placements: string[] }>();
  groups.forEach(group => {
    group.canvases.forEach((c, ci) => {
      c.frames.forEach((f, fi) => {
        if (!f.originalFile) return;
        const key = fileFingerprint(f.originalFile);
        if (intentional.has(key)) return;
        const photo = c.frames.length > 1 ? `, photo ${fi + 1}` : '';
        const placement = !group.label
          ? `Image ${ci + 1}${photo}`
          : group.canvases.length > 1
            ? `${group.label}, page ${ci + 1}${photo}`
            : `${group.label}${photo}`;
        const entry = seen.get(key);
        if (entry) entry.placements.push(placement);
        else seen.set(key, { fileName: f.originalFile.name, placements: [placement] });
      });
    });
  });
  return Array.from(seen.values()).filter(e => e.placements.length > 1);
}

/** Verdict from comparing the placed photo count against the order quantity. */
export type QtyVerdict =
  | { status: 'ok' }
  | { status: 'under'; uploaded: number; needed: number }
  | { status: 'over'; uploaded: number; allowed: number };

/**
 * Compare the photo count against the order quantity — `EmbedSession.qty`,
 * echoed to the editor by `/editor/init`, with the legacy `?qty=N` URL param
 * as a rollout fallback.
 *
 * Single-surface products only: a two-sided product, calendar or book has a
 * fixed physical surface count that qty does not describe, so those always
 * come back 'ok'.
 *
 * 'over' is a HARD cap — the caller trims to `allowed` or discards the pick;
 * there is deliberately no proceed-with-all path, so a submit can never carry
 * more photos than were ordered. `POST /api/editor/render` enforces the same
 * cap against the stored session quantity, so this is the friendly half of the
 * rule rather than the whole of it — see `backend/django/services/order_qty.py`
 * for the Python twin. 'under' stays warn-and-proceed on BOTH sides: a wrong
 * qty from the caller must never block a checkout.
 */
export function checkOrderQty(
  uploaded: number,
  orderQty: number | null,
  surfaceCount: number,
): QtyVerdict {
  if (orderQty === null || orderQty <= 0 || surfaceCount > 1) return { status: 'ok' };
  if (uploaded < orderQty) return { status: 'under', uploaded, needed: orderQty };
  if (uploaded > orderQty) return { status: 'over', uploaded, allowed: orderQty };
  return { status: 'ok' };
}
