// Who may add curved text (docs/CURVED_TEXT_PRD.md D4, D9, D10, C1, section 11).
// The backend's `CURVED_TEXT` setting says which layouts; the product says the rest.
// It decides who can ADD a ring, never whether one prints. A template cannot hold a ring (C1): the
// Templates authoring page never gives the editor a mode, so it stays off (pinned by a test that
// reads that page).

export type CurvedTextMode = 'off' | 'vector' | 'all';

/** The backend's setting, read defensively: anything unrecognised, or no answer, is off. */
export function parseCurvedTextMode(raw: unknown): CurvedTextMode {
  return raw === 'vector' || raw === 'all' ? raw : 'off';
}

export interface CurveContext {
  mode: CurvedTextMode;
  /** The layout is marked for vector PDF output. */
  vectorLayout: boolean;
  productType?: string;
  /** The side being edited (a calendar's `cover_front` / `cover_back` are its covers). */
  surfaceKey?: string;
}

const CALENDAR_COVERS = ['cover_front', 'cover_back'];

/** Whether the Curve section is offered. Hidden for a calendar's month pages
 *  and poster (D10: the server refuses a ring there whatever this says). */
export function curveAvailable(c: CurveContext): boolean {
  if (c.mode === 'off') return false;
  if (c.mode === 'vector' && !c.vectorLayout) return false;
  if (c.productType === 'calendar') return CALENDAR_COVERS.includes(c.surfaceKey ?? '');
  return true;
}
