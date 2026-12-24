/**
 * Identity-based canvas/frame reuse planning (Phase 3 — "never lose edits").
 *
 * The canvas generators used to merge old state POSITIONALLY
 * (existingCanvases[i].frames[f]): adding, removing or reordering files
 * shifted the batching so every shifted frame lost its pan/zoom/rotation to
 * smartcrop defaults, while overlays/backgrounds stayed glued to the canvas
 * INDEX and landed on the wrong photo.
 *
 * planCanvasReuse plans the merge BY FILE IDENTITY (name:size:lastModified)
 * instead, synchronously and purely so it is unit-testable:
 *   - each existing frame's edits are claimable exactly once (a queue per
 *     file key handles duplicate files deterministically);
 *   - canvas-level state (overlays, colours) is carried only when EVERY
 *     frame of the new canvas was claimed from the SAME source canvas and
 *     that source contributed all of its photo-bearing frames — i.e. the
 *     canvas provably represents the same page the customer edited; or when
 *     the card stays in its place, keeps every photo of its own, and new
 *     photos only take empty print areas or automatic repeats (one photo
 *     shown in every print area until there are more);
 *   - the cached thumbnail (dataUrl) is additionally reused only when every
 *     frame sits in its original slot, since any slot shuffle makes the
 *     cached pixels stale.
 */
import { isWaitingFrame } from './card-photos';
import type { CanvasItem, FrameState, Overlay } from './types';
import { customerDecoration, type SavedTemplate } from './layout-template';

export function fileKey(f: File): string {
  return `${f.name}:${f.size}:${f.lastModified}`;
}

export interface CanvasCarry {
  overlays: Overlay[];
  bgColor: string;
  paperColor: string;
  /** Only set when the frame slot order is unchanged (thumbnail still valid). */
  dataUrl: string | null;
}

export interface ReusePlan {
  /** frames[canvasIdx][frameIdx] — the existing FrameState whose edits this
   *  slot inherits, or null when the slot must be computed fresh. */
  frames: (FrameState | null)[][];
  /** carry[canvasIdx] — canvas-level state to inherit, or null for defaults. */
  carry: (CanvasCarry | null)[];
}

interface ClaimEntry {
  frame: FrameState;
  canvasIdx: number;
  frameIdx: number;
  /** The same photo already sits in an earlier print area or card. */
  isRepeat: boolean;
  /** The new canvas that claimed this frame. */
  claimedBy?: number;
}

/**
 * @param existing  canvases currently in state (source of edits)
 * @param slots     slots[canvasIdx][frameIdx] — the File planned for each
 *                  new frame slot (null for an empty slot)
 */
export function planCanvasReuse(
  existing: ReadonlyArray<CanvasItem>,
  slots: ReadonlyArray<ReadonlyArray<File | null>>,
): ReusePlan {
  // Queue of claimable frames per file key, in stable (canvas, frame) order.
  const claimable = new Map<string, ClaimEntry[]>();
  const entriesOf: ClaimEntry[][] = existing.map(() => []);
  existing.forEach((canvas, canvasIdx) => {
    (canvas.frames || []).forEach((frame, frameIdx) => {
      if (!frame?.originalFile) return;
      const key = fileKey(frame.originalFile);
      const queue = claimable.get(key);
      const entry: ClaimEntry = { frame, canvasIdx, frameIdx, isRepeat: !!queue };
      entriesOf[canvasIdx].push(entry);
      if (queue) queue.push(entry);
      else claimable.set(key, [entry]);
    });
  });

  const frames: (FrameState | null)[][] = [];
  const claims: (ClaimEntry | null)[][] = [];

  slots.forEach((canvasSlots, newIdx) => {
    const rowFrames: (FrameState | null)[] = [];
    const rowClaims: (ClaimEntry | null)[] = [];
    canvasSlots.forEach((file, slot) => {
      if (!file) {
        rowFrames.push(null);
        rowClaims.push(null);
        return;
      }
      const queue = claimable.get(fileKey(file)) ?? [];
      // Of several copies of one photo, a slot takes the one already in it.
      const inPlace = queue.findIndex(e => e.canvasIdx === newIdx && e.frameIdx === slot);
      const entry = queue.splice(Math.max(0, inPlace), 1)[0] ?? null;
      rowFrames.push(entry ? entry.frame : null);
      rowClaims.push(entry);
      if (entry) entry.claimedBy = newIdx;
    });
    frames.push(rowFrames);
    claims.push(rowClaims);
  });

  const carry: (CanvasCarry | null)[] = slots.map((canvasSlots, newIdx) => {
    const rowClaims = claims[newIdx];
    const filledSlots = canvasSlots.filter(Boolean).length;
    if (filledSlots === 0) return null;
    const hits = rowClaims.filter(Boolean) as ClaimEntry[];
    // A card that never had a photo (blank-design.ts) keeps its text and
    // colours when its first photo arrives.
    const here = existing[newIdx];
    if (hits.length === 0 && here && here.frames.length > 0 && here.frames.every(f => !f.originalFile && !f.fileId && !f.fileName)) {
      return { overlays: here.overlays || [], bgColor: here.bgColor || '#ffffff', paperColor: here.paperColor || '#ffffff', dataUrl: null };
    }
    const sources = new Set(hits.map(h => h.canvasIdx));
    if (sources.size !== 1) return null;                    // mixed pages
    const srcIdx = hits[0].canvasIdx;
    const src = existing[srcIdx];
    // The source page must have given ALL its photos to this new canvas —
    // otherwise its overlays/colours belong to photos that went elsewhere.
    const movedWhole = hits.length === filledSlots && entriesOf[srcIdx].every(e => e.claimedBy === newIdx);
    // A card that took new photos: only a repeat of another photo here may have
    // given way, and a print area waiting for a lost photo is not an empty one.
    const tookPhotos = srcIdx === newIdx && !src.frames.some(isWaitingFrame)
      && entriesOf[srcIdx].every(e => e.claimedBy === newIdx || e.isRepeat);
    if (!movedWhole && !tookPhotos) return null;
    const slotOrderUnchanged =
      movedWhole && srcIdx === newIdx && rowClaims.every((c, p) => !c || c.frameIdx === p);
    return {
      overlays: src.overlays || [],
      bgColor: src.bgColor || '#ffffff',
      paperColor: src.paperColor || '#ffffff',
      dataUrl: slotOrderUnchanged ? (src.dataUrl || null) : null,
    };
  });

  return { frames, carry };
}

/**
 * True when a canvas carries edits the customer would miss: a moved/zoomed/
 * rotated frame, any overlay, or a non-default background. Used by the
 * re-pick confirm to decide whether replacing photos needs an "are you
 * sure" (Phase 3 — ask before discarding work).
 */
export function canvasHasRealEdits(canvas: CanvasItem, template?: SavedTemplate | null, surfaceKey = 'default'): boolean {
  // Decoration a layout template put there is not the customer's work: a
  // card that carries only its template never asks "are you sure".
  const own = customerDecoration(canvas, template, surfaceKey);
  if (own.overlays.length > 0) return true;
  if (own.bgChanged || own.paperChanged) return true;
  return (canvas.frames || []).some(f =>
    !!f?.originalFile && (
      f.offset.x !== 0 || f.offset.y !== 0 || f.scale !== 1 || f.rotation !== 0
    )
  );
}

/**
 * Count canvases whose edits would be lost if `newFiles` replaced the
 * current selection: edited canvases none of whose files appear in the new
 * selection (identity claim would fail for every frame).
 */
export function countCanvasesLosingEdits(
  existing: ReadonlyArray<CanvasItem>,
  newFiles: ReadonlyArray<File>,
  template?: SavedTemplate | null,
  surfaceKey = 'default',
): number {
  const newKeys = new Set(newFiles.map(fileKey));
  return existing.filter(c =>
    canvasHasRealEdits(c, template, surfaceKey) &&
    (c.frames || []).some(f => f?.originalFile) &&
    !(c.frames || []).some(f => f?.originalFile && newKeys.has(fileKey(f.originalFile)))
  ).length;
}
