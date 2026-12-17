import type { SurfaceDefinition } from '@/lib/layout-utils';

export type FitMode = 'contain' | 'cover';

export interface FrameState {
  id: number;
  originalFile: File | null;
  fillStyle?: 'blur' | 'border';
  /** UUID assigned when the File is first persisted to IndexedDB so the blob
   *  can be recovered after a page refresh. Persists in canvas_state JSON. */
  fileId?: string;
  /** Lightweight fingerprint of the placed photo (Phase 3). Unlike fileId it
   *  survives even when IndexedDB persistence FAILED (quota) — after a
   *  refresh the lost-photo submit guard can still tell "this frame should
   *  have a photo" instead of letting it print blank. */
  fileName?: string;
  fileSize?: number;
  offset: { x: number; y: number };
  scale: number;
  rotation: number; // 0, 90, 180, 270
  fitMode: FitMode;
}

export interface TextOverlay {
  id: string | number;
  /** Set on an overlay copied from a layout template (layout-template.ts);
   *  the customer's own overlays never carry it. */
  templateId?: string;
  /** Set once the customer changed a template overlay in the canvas editor:
   *  still template decoration (a re-apply replaces it), but now also their
   *  work, so the re-pick confirm protects it. */
  templateEdited?: boolean;
  text: string;
  x: number;      // percentage 0–100 from left
  y: number;      // percentage 0–100 from top
  fontSize: number; // print px — the editor canvas is the layout's print size
  /** Width of the box the text wraps in, % of canvas width. Saved when the
   *  customer resizes it; absent on older overlays, which wrap at the
   *  historical 80% (`lib/overlay-text.ts`). The print uses the same rule. */
  width?: number;
  color: string;
  fontFamily: string;
  textAlign: CanvasTextAlign;
  rotation: number; // degrees
}

export interface ShapeOverlay {
  id: string | number;
  templateId?: string;
  templateEdited?: boolean;
  shapeType: string;
  svgPath?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
}

export interface ImageOverlay {
  id: string | number;
  templateId?: string;
  templateEdited?: boolean;
  src: string;
  originalFile?: File;
  /** On a one-ink layout: the picture this one is not showing, the customer's
   *  own or its line art. Held in memory only, so it is gone after a reload. */
  altFile?: File;
  /** `originalFile` is the line art. */
  isLineArt?: boolean;
  /** UUID for IndexedDB blob recovery (only set for `source === 'local'`). */
  fileId?: string;
  source: 'clipart' | 'icon' | 'local';
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
}

export type Overlay =
  | ({ type: 'text' } & TextOverlay)
  | ({ type: 'shape' } & ShapeOverlay)
  | ({ type: 'image' } & ImageOverlay);

export interface CanvasItem {
  id: number;
  frames: FrameState[];
  overlays: Overlay[];
  bgColor: string;    // bottom background layer colour (shows inside frame holes), default '#ffffff'
  paperColor: string; // mat / border overlay colour (the paper around frames), default '#ffffff'
  dataUrl: string | null;
  /** Which surface of a multi-surface product this canvas belongs to. */
  surfaceKey?: string;
}

export interface ImpositionSettings {
  preset: 'a4' | 'a3' | '12x18' | '13x19' | 'custom';
  widthIn: number;
  heightIn: number;
  marginMm: number;
  gutterMm: number;
  orientation: 'portrait' | 'landscape';
  /** Draw crop marks at each item's corners. */
  cropMarksEnabled: boolean;
  /** Requested mark length in mm. Automatically clamped down when the gutter
   *  or margin can't hold it — a mark is never allowed to cross into the
   *  neighbouring artwork or run off the sheet. */
  cropMarkLenMm: number;
}

export interface PlacedItem {
  canvasIdx: number;
  x: number; y: number; w: number; h: number; rotated: boolean;
}

export interface SheetLayout { items: PlacedItem[] }

export interface SurfaceState {
  key: string;
  label: string;
  def: SurfaceDefinition;
  files: File[];
  canvases: CanvasItem[];
  globalFitMode: FitMode;
}
