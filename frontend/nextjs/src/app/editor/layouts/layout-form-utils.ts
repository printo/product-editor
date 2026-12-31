/**
 * The ops layout editor's form: its types and the pure helpers that read a
 * saved layout into the form, check it, and build the save request.
 * Moved out of page.tsx unchanged (docs/LAYOUTS_PAGE_SPLIT_PLAN.md, step 1).
 */
import { mmToPx as mmToPxExact, pxToMm as pxToMmExact, type LengthUnit } from '@/lib/units';
import { resolveMaskSlots } from '@/lib/mask-slots';
import { readPrintSheet, type PrintSheet, type PrintSheetMode } from '@/lib/print-sheet';
import type { MaskSlotSource } from './LayoutFabricPreview';
import { snapshotOf } from '@/lib/use-ask-before-leaving';

export interface LayoutFrame {
  id?: string;
  x: number; // percentage (Area + Bleed)
  y: number; // percentage (Area + Bleed)
  width: number; // percentage (Area + Bleed)
  height: number; // percentage (Area + Bleed)
  xMm?: number | string; // Print Area X
  yMm?: number | string; // Print Area Y
  widthMm?: number | string; // Print Area Width
  heightMm?: number | string; // Print Area Height
  bleedMm?: number | string; // Margin for Bleed
  borderRadiusMm?: number | string; // Corner Radius
}

/** Black only, or as many colours as the order says. */
export type VectorInk = 'black' | 'colour';

export interface LayoutConfig {
  name: string;
  canvas: {
    width: number;
    height: number;
    widthMm?: number;
    heightMm?: number;
    dpi?: number;
  };
  productType?: string;
  grid?: {
    rows: number;
    cols: number;
    padding: number;
  };
  frames?: LayoutFrame[];
  tags?: string[];
  tagKeys?: string[];
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  updatedBy?: string;
  version?: number;
  metadata?: {
    key: string;
    label: string;
    value: any;
  }[];
  /** Derived legacy pair, still served for one release; the slots below are what is stored. */
  maskUrl?: string;
  maskOnExport?: boolean;
  frameMaskUrl?: string | null;
  printSheet?: PrintSheet;
  orientationRotatable?: boolean;
  vectorOutput?: boolean;
  vectorInk?: VectorInk;
  singleDesign?: boolean;
}

/** The "Print file" choice as the form holds it. */
export interface PrintSheetState {
  mode: PrintSheetMode;
  /** Printed straight onto the product: the file is see-through where nothing is placed. */
  transparent?: boolean;
  /** A print that wraps (a canvas on a bar): each Bleed is a blurred mirror of its print area's edge. */
  blurBleed?: boolean;
  /** Fold marks, TOP and the order label round the print file (canvas). */
  marks?: boolean;
  /** One photo across several panels, one print file each (single canvas only). */
  split?: boolean;
}

export interface SurfaceEditorState {
  key: string;
  label: string;
  widthMm: number;
  heightMm: number;
  dpi: number;
  frames: LayoutFrame[];
  frameMask: MaskSlotSource;
  printSheet: PrintSheetState;
}

// Template authoring works in whole pixels and 2-dp millimetres, so these
// round the shared conversions. Module scope keeps them stable across renders.
export const round2 = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;
export const mmToPx = (mm: number, dpiVal: number) => Math.round(mmToPxExact(mm, dpiVal));
export const pxToMm = (px: number, dpiVal: number) => round2(pxToMmExact(px, dpiVal));

// The display unit is a per-viewer preference; storage can be blocked
// (privacy modes), in which case the page simply starts in millimetres.
export const UNIT_PREF_KEY = 'pe:layout-editor:unit';
export const readUnitPref = (): LengthUnit => {
  if (typeof window === 'undefined') return 'mm';
  try {
    return window.localStorage.getItem(UNIT_PREF_KEY) === 'in' ? 'in' : 'mm';
  } catch {
    return 'mm';
  }
};

/** A random id for a new print area. */
export const newFrameId = () => Math.random().toString(36).slice(2, 11);

/** Print areas as saved: mm rounded to 2 dp, plus the area+bleed box as fractions of the canvas. */
export const mapFramesForSave = (frameList: LayoutFrame[], wMmVal: number, hMmVal: number, dpiVal: number) => {
  const canvasW = mmToPx(wMmVal, dpiVal);
  const canvasH = mmToPx(hMmVal, dpiVal);
  return frameList.map(f => {
    const bleed = round2(Number(f.bleedMm || 0));
    const xMm = round2(Number(f.xMm || 0));
    const yMm = round2(Number(f.yMm || 0));
    const wMm = round2(Number(f.widthMm || 0));
    const hMm = round2(Number(f.heightMm || 0));
    const radiusMm = round2(Number(f.borderRadiusMm || 0));
    const pxX = mmToPx(xMm - bleed, dpiVal);
    const pxY = mmToPx(yMm - bleed, dpiVal);
    const pxW = mmToPx(wMm + (bleed * 2), dpiVal);
    const pxH = mmToPx(hMm + (bleed * 2), dpiVal);
    return {
      ...f,
      xMm, yMm, widthMm: wMm, heightMm: hMm, bleedMm: bleed, borderRadiusMm: radiusMm,
      x: pxX / canvasW,
      y: pxY / canvasH,
      width: pxW / canvasW,
      height: pxH / canvasH,
    };
  });
};

/** A saved block's print areas in form shape (mm, fresh ids); a frame without mm is read from its fractions. */
export const framesFromData = (data: any, canvas: any): LayoutFrame[] => {
  const displayDpi = canvas.dpi || 300;
  if (data.frames) {
    return data.frames.map((f: any) => ({
      ...f,
      id: newFrameId(),
      xMm: round2(f.xMm ?? pxToMm(f.x * canvas.width, displayDpi)),
      yMm: round2(f.yMm ?? pxToMm(f.y * canvas.height, displayDpi)),
      widthMm: round2(f.widthMm ?? pxToMm(f.width * canvas.width, displayDpi)),
      heightMm: round2(f.heightMm ?? pxToMm(f.height * canvas.height, displayDpi)),
      bleedMm: round2(Number(f.bleedMm || 0))
    }));
  }
  return [];
};

/** The grid generator: rows × cols equal print areas with `padding` mm around and between them. */
export const gridFrames = (widthMm: number, heightMm: number, rows: number, cols: number, padding: number): LayoutFrame[] => {
  const newFrames: LayoutFrame[] = [];
  const cellW = (widthMm - (cols + 1) * padding) / cols;
  const cellH = (heightMm - (rows + 1) * padding) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = padding + c * (cellW + padding);
      const y = padding + r * (cellH + padding);
      newFrames.push({
        id: newFrameId(),
        xMm: round2(x),
        yMm: round2(y),
        widthMm: round2(cellW),
        heightMm: round2(cellH),
        bleedMm: 0,
        x: 0, y: 0, width: 0, height: 0
      });
    }
  }
  return newFrames;
};

/** The frames with `cornerMm` as their corner radius; the same array back when nothing changes. */
export const withCorner = (list: LayoutFrame[], cornerMm: number): LayoutFrame[] =>
  list.every(f => Number(f.borderRadiusMm || 0) === cornerMm)
    ? list
    : list.map(f => ({ ...f, borderRadiusMm: cornerMm }));

/**
 * The one corner radius every print area of every side already shares (0 when they differ or none is set).
 * A lone print area is never taken for a layout-wide corner, so its own box stays editable.
 */
export const sharedCorner = (lists: LayoutFrame[][]): number => {
  const all = lists.flat();
  if (all.length < 2) return 0;
  const first = round2(Number(all[0].borderRadiusMm || 0));
  return all.every(f => round2(Number(f.borderRadiusMm || 0)) === first) ? first : 0;
};

/**
 * The print areas whose corner is more than half their smaller side. The print rounds a box no
 * further than that (a circle is the limit), so each prints with `maxMm` instead of what was typed.
 */
export const oversizeCornerAreas = (list: LayoutFrame[]): Array<{ maxMm: number }> =>
  list.flatMap((f) => {
    const corner = Number(f.borderRadiusMm || 0);
    const maxMm = Math.min(Number(f.widthMm || 0), Number(f.heightMm || 0)) / 2;
    return corner > 0 && maxMm > 0 && round2(corner) > round2(maxMm) ? [{ maxMm: round2(maxMm) }] : [];
  });

/** True when any print area, with its bleed, leaves its canvas. */
export const framesOutOfBounds = (framesToCheck: Array<{ f: LayoutFrame; w: number; h: number }>): boolean =>
  framesToCheck.some(({ f, w: canvasW, h: canvasH }) => {
    // Canvas size is inches x 25.4, which can land a hair under the rounded edge (24 in = 609.5999...).
    const w = round2(canvasW);
    const h = round2(canvasH);
    const bleed = round2(Number(f.bleedMm || 0));
    const xVal = Number(f.xMm || 0);
    const yVal = Number(f.yMm || 0);
    const wVal = Number(f.widthMm || 0);
    const hVal = Number(f.heightMm || 0);
    return (
      round2(xVal - bleed) < 0 ||
      round2(wVal + (bleed * 2)) > w ||
      round2(xVal + wVal + bleed) > w ||
      round2(yVal - bleed) < 0 ||
      round2(hVal + (bleed * 2)) > h ||
      round2(yVal + hVal + bleed) > h
    );
  });

export const EMPTY_SLOT: MaskSlotSource = { url: null, file: null };
export const WHOLE_CANVAS: PrintSheetState = { mode: 'canvas' };

/** One slot from a saved layout (or surface), reading a legacy mask into the right slot. */
export const frameSlotFromData = (block: unknown): MaskSlotSource => ({
  url: resolveMaskSlots(block).frameMaskUrl,
  file: null,
});

export const printSheetStateFrom = (raw: unknown): PrintSheetState => {
  const sheet = readPrintSheet(raw);
  const state: PrintSheetState = { mode: sheet.mode };
  if (sheet.background === 'transparent') state.transparent = true;
  if (sheet.bleedFill === 'blur') state.blurBleed = true;
  if (sheet.marks) state.marks = true;
  if (sheet.split) state.split = true;
  return state;
};

/** A see-through print takes no fill at all, so it never carries the blurred bleed (the server refuses the pair). */
export const printSheetJson = (s: PrintSheetState): PrintSheet => {
  const sheet: PrintSheet = { mode: s.mode };
  if (s.transparent) return { ...sheet, background: 'transparent' };
  if (s.blurBleed) sheet.bleedFill = 'blur';
  if (s.marks) sheet.marks = true;
  if (s.split) sheet.split = true;
  return sheet;
};

/** Everything the save needs from the form. */
export interface LayoutFormState {
  layoutId: string;
  layoutName: string;
  layoutType: 'single' | 'product';
  tagKeys: string[];
  orientationRotatable: boolean;
  /** Undefined until a layout has it or ops tick it, so other saves are unchanged. */
  vectorOutput?: boolean;
  /** What a vector file prints in. Undefined on a layout never set, which prints every colour as it is. */
  vectorInk?: VectorInk;
  /** One design whatever the quantity ordered. Undefined for the same reason. */
  singleDesign?: boolean;
  surfaces: SurfaceEditorState[];
  widthMm: number;
  heightMm: number;
  dpi: number;
  frames: LayoutFrame[];
  frameMask: MaskSlotSource;
  printSheet: PrintSheetState;
}

/** What a save would store, as text, to tell whether the form was changed. */
export const formSnapshot = (s: LayoutFormState): string => snapshotOf([
  s.layoutId, s.layoutName, s.layoutType, s.tagKeys, s.orientationRotatable, s.vectorOutput, s.vectorInk, s.singleDesign,
  s.surfaces, s.widthMm, s.heightMm, s.dpi, s.frames, s.frameMask, s.printSheet,
]);

/** The multipart body of POST ops/layouts: mask files first, then name, display_name and the layout JSON. */
export const buildLayoutFormData = (s: LayoutFormState): FormData => {
  let layoutData: any;
  const formData = new FormData();

  if (s.layoutType === 'product') {
    // Multi-surface product layout
    const surfacesData = s.surfaces.map(sf => ({
      key: sf.key,
      label: sf.label,
      canvas: {
        width: mmToPx(sf.widthMm, sf.dpi),
        height: mmToPx(sf.heightMm, sf.dpi),
        widthMm: round2(sf.widthMm),
        heightMm: round2(sf.heightMm),
        dpi: sf.dpi,
      },
      frames: mapFramesForSave(sf.frames, sf.widthMm, sf.heightMm, sf.dpi),
      frameMaskUrl: sf.frameMask.url || null,
      printSheet: printSheetJson(sf.printSheet),
    }));

    layoutData = {
      name: s.layoutId,
      type: 'product',
      tagKeys: s.tagKeys,
      orientationRotatable: s.orientationRotatable,
      vectorOutput: s.vectorOutput,
      vectorInk: s.vectorInk,
      singleDesign: s.singleDesign,
      surfaces: surfacesData,
    };

    // Append per-surface mask files, one field per slot
    s.surfaces.forEach(sf => {
      if (sf.frameMask.file) formData.append(`frame_mask_${sf.key}`, sf.frameMask.file);
    });
  } else {
    // Single-surface layout (existing format)
    const canvasW = mmToPx(s.widthMm, s.dpi);
    const canvasH = mmToPx(s.heightMm, s.dpi);

    layoutData = {
      name: s.layoutId,
      tagKeys: s.tagKeys,
      canvas: {
        width: canvasW,
        height: canvasH,
        widthMm: round2(s.widthMm),
        heightMm: round2(s.heightMm),
        dpi: s.dpi,
      },
      frames: mapFramesForSave(s.frames, s.widthMm, s.heightMm, s.dpi),
      frameMaskUrl: s.frameMask.url || null,
      printSheet: printSheetJson(s.printSheet),
      orientationRotatable: s.orientationRotatable,
      vectorOutput: s.vectorOutput,
      vectorInk: s.vectorInk,
      singleDesign: s.singleDesign,
    };

    if (s.frameMask.file) formData.append('frame_mask', s.frameMask.file);
  }

  formData.append('name', s.layoutId);
  // The dedicated, ops-editable customer-facing name (2026-09-16) — layoutId
  // above is frozen once a layout exists, so this is the only thing editing
  // an existing layout can still change about how it's identified to a human.
  formData.append('display_name', s.layoutName.trim());
  formData.append('layout', JSON.stringify(layoutData));
  return formData;
};

/** The DPI a layout can be set to: 300, or 150 for prints too large to draw at
 *  300. The print file is labelled with it. */
export const PRINT_DPI_CHOICES = [300, 150];
export const MIN_DPI = 150;

type SizeMm = { widthMm: number; heightMm: number };

/** The DPI after ops change a canvas's size: 150 once 300 would be over the
 *  server's size limit, and 300 again once the size fits it. A DPI ops chose for
 *  a size that fitted 300 is left alone. */
export function dpiForSize(before: SizeMm, after: SizeMm, dpi: number, maxMegapixels: number): number {
  const fits = (s: SizeMm, at: number) => mmToPx(s.widthMm, at) * mmToPx(s.heightMm, at) <= maxMegapixels * 1e6;
  if (!maxMegapixels) return dpi;
  if (dpi === 300 && !fits(after, 300) && fits(after, 150)) return 150;
  if (dpi === 150 && !fits(before, 300) && fits(after, 300)) return 300;
  return dpi;
}

/** Whether a canvas of this size is too large to be drawn at 300 DPI. */
export function tooLargeFor300(size: SizeMm, maxMegapixels: number): boolean {
  return !!maxMegapixels && mmToPx(size.widthMm, 300) * mmToPx(size.heightMm, 300) > maxMegapixels * 1e6;
}

/**
 * What must be filled in before a generic layout saves. A blank box holds 0 in the form,
 * so "left empty" and "typed 0" are the same problem here and get the same message.
 */
export function requiredSizeProblems(
  sides: { label?: string; widthMm: number; heightMm: number; dpi: number }[],
): string[] {
  const out: string[] = [];
  sides.forEach((s, i) => {
    const where = sides.length > 1 ? ` (${s.label || `side ${i + 1}`})` : '';
    if (!(Number(s.widthMm) > 0)) out.push(`Width is required${where}.`);
    if (!(Number(s.heightMm) > 0)) out.push(`Height is required${where}.`);
    if (!(Number(s.dpi) >= MIN_DPI)) out.push(`DPI is required and must be ${MIN_DPI} or more${where}.`);
  });
  return out;
}
