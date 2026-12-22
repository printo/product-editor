import { readFileSync } from 'fs';
import { join } from 'path';
import { curveAvailable, parseCurvedTextMode } from '../curved-text';

describe('who may add curved text', () => {
  it('reads the setting defensively: anything unknown is off', () => {
    expect(['off', 'vector', 'all', 'ALL', undefined, 3].map(parseCurvedTextMode)).toEqual(['off', 'vector', 'all', 'off', 'off', 'off']);
  });
  it('off offers nothing', () => {
    expect(curveAvailable({ mode: 'off', vectorLayout: true })).toBe(false);
  });
  it('vector offers it on layouts marked for vector PDF output only', () => {
    expect(curveAvailable({ mode: 'vector', vectorLayout: true })).toBe(true);
    expect(curveAvailable({ mode: 'vector', vectorLayout: false })).toBe(false);
  });
  it('all offers it on every kind of layout', () => {
    expect(curveAvailable({ mode: 'all', vectorLayout: false })).toBe(true);
  });
  it('a calendar takes it on its covers only, whatever the setting', () => {
    for (const mode of ['vector', 'all'] as const) {
      const cal = { mode, vectorLayout: mode === 'vector', productType: 'calendar' };
      expect(curveAvailable({ ...cal, surfaceKey: 'cover_front' })).toBe(true);
      expect(curveAvailable({ ...cal, surfaceKey: 'cover_back' })).toBe(true);
      expect(curveAvailable({ ...cal, surfaceKey: 'month_01' })).toBe(false);
      expect(curveAvailable(cal)).toBe(false);
    }
  });
  it('the Templates authoring page never gives the canvas editor a mode, so it never offers it (C1)', () => {
    const page = readFileSync(join(__dirname, '../../app/editor/layouts/templates/[layout]/[id]/page.tsx'), 'utf8');
    expect(page).toContain('<CanvasEditorModal');
    expect(page).not.toMatch(/curvedTextMode|onWarn/);
  });
});
