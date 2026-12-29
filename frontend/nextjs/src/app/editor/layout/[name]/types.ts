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
  /** The editor repeated a photo here to fill the last card; nobody added it
   *  for this area. Saved with the design, so a reload does not count it as a
   *  photo. A repeat the customer chose never carries it. */
  autoRepeat?: boolean;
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
  /** On a vector layout: the picture this one is not showing, the customer's
   *  own or the one made for the print. Held in memory only, so it is gone after a reload. */
  altFile?: File;
  /** On a layout with a set number of colours: the ways this picture can print
   *  (colour, black, white). Held in memory only, like `altFile`. */
  versions?: File[];
  /** `originalFile` is the one made for the print. */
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

/** Curved text: letters along a circle (docs/CURVED_TEXT_PRD.md 4.1). One
 *  object per ring, never a field on a text, because a program that predates
 *  the type would print an unknown field as straight text. Moved by x and y
 *  alone: no rotation field (`centerAngle` is the turn), no width, no handles. */
export interface ArcTextOverlay {
  id: string | number;
  /** Read by code that treats every overlay alike; a ring is never template decoration in release 1. */
  templateId?: string;
  templateEdited?: boolean;
  text: string;
  /** The circle's centre, percent of the canvas. */
  x: number;
  y: number;
  /** Percent of the canvas WIDTH, to the letters' baseline. */
  radius: number;
  /** Degrees; 0 is the top, clockwise positive; where the middle of the text sits. */
  centerAngle: number;
  /** `cw` reads clockwise with tops outward (a top arc); `ccw` reads left to
   *  right along the bottom with tops towards the centre. */
  reading: 'cw' | 'ccw';
  /** Where the letters sit against the circle line. Only the editor reads it (the print uses `radius` and
   *  `reading`); absent means Outside for a `cw` ring and Inside for a `ccw` one. */
  position?: 'outside' | 'middle' | 'inside';
  /** `full` spreads the letters evenly round the whole circle. Only the editor reads it; absent means an arc. */
  shape?: 'arc' | 'full';
  /** Fraction of the font size. */
  letterSpacing: number;
  /** Print pixels: the size actually used (after any shrink to fit). */
  fontSize: number;
  /** Print pixels: the size the customer chose. Absent means chosen = used. */
  chosenFontSize?: number;
  fontFamily: string;
  color: string;
}

export type Overlay =
  | ({ type: 'text' } & TextOverlay)
  | ({ type: 'arcText' } & ArcTextOverlay)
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
