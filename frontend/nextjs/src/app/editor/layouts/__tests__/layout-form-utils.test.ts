import {
  buildLayoutFormData, EMPTY_SLOT, framesFromData, framesOutOfBounds, gridFrames, mapFramesForSave,
  printSheetJson, printSheetStateFrom, readUnitPref, round2, UNIT_PREF_KEY, WHOLE_CANVAS, type LayoutFormState,
  dpiForSize, oversizeCornerAreas, requiredSizeProblems, sharedCorner, withCorner,
} from '../layout-form-utils';

const BASE: LayoutFormState = {
  layoutId: 'classic_4x6', layoutName: '  Classic 4x6 ', layoutType: 'single', tagKeys: ['photo_prints'],
  orientationRotatable: true, surfaces: [],
  widthMm: 101.6, heightMm: 152.4, dpi: 300,
  frames: [{ id: 'a', xMm: 10, yMm: 10, widthMm: 81.6, heightMm: 60, bleedMm: 2, x: 0, y: 0, width: 0, height: 0 }],
  frameMask: EMPTY_SLOT, printSheet: WHOLE_CANVAS,
};

function entries(fd: FormData) {
  const out: Array<[string, string]> = [];
  fd.forEach((v, k) => out.push([k, typeof v === 'string' ? v : `file:${(v as File).name}`]));
  return out;
}

describe('round2', () => {
  it('rounds to two places, halves up', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(73.155)).toBe(73.16);
  });
});

describe('mapFramesForSave', () => {
  it('rounds mm and stores the area plus bleed as fractions of the canvas', () => {
    const [f] = mapFramesForSave(BASE.frames, 101.6, 152.4, 300);
    expect(f).toMatchObject({ xMm: 10, yMm: 10, widthMm: 81.6, heightMm: 60, bleedMm: 2, borderRadiusMm: 0 });
    // 8 mm → 94 px, 85.6 mm → 1011 px on a 1200 px wide canvas
    expect(f.x).toBeCloseTo(94 / 1200, 10);
    expect(f.width).toBeCloseTo(1011 / 1200, 10);
  });
});

describe('framesFromData', () => {
  it('keeps mm when saved and reads fractions when not, with fresh ids', () => {
    const frames = framesFromData(
      { frames: [{ id: 'old', x: 0.1, y: 0.2, width: 0.5, height: 0.25 }, { id: 'mm', x: 0, y: 0, width: 1, height: 1, xMm: 3.333, yMm: 0, widthMm: 50, heightMm: 50, bleedMm: '1.5' }] },
      { width: 1200, height: 1800, dpi: 300 },
    );
    expect(frames[0]).toMatchObject({ xMm: 10.16, yMm: 30.48, widthMm: 50.8, heightMm: 38.1, bleedMm: 0 });
    expect(frames[1]).toMatchObject({ xMm: 3.33, widthMm: 50, bleedMm: 1.5 });
    expect(frames.map(f => f.id)).not.toContain('old');
  });

  it('a block without frames gives none', () => {
    expect(framesFromData({}, { width: 1, height: 1 })).toEqual([]);
  });
});

describe('gridFrames', () => {
  it('makes rows × cols equal areas with the padding around and between', () => {
    const g = gridFrames(101.6, 152.4, 2, 2, 2);
    expect(g.map(f => [f.xMm, f.yMm, f.widthMm, f.heightMm])).toEqual([
      [2, 2, 47.8, 73.2], [51.8, 2, 47.8, 73.2], [2, 77.2, 47.8, 73.2], [51.8, 77.2, 47.8, 73.2],
    ]);
    expect(new Set(g.map(f => f.id)).size).toBe(4);
  });
});

describe('framesOutOfBounds', () => {
  const at = (xMm: number, bleedMm = 0) => ({ f: { xMm, yMm: 10, widthMm: 50, heightMm: 50, bleedMm, x: 0, y: 0, width: 0, height: 0 }, w: 100, h: 100 });
  it('inside is fine, touching the edge is fine', () => {
    expect(framesOutOfBounds([at(10), at(50)])).toBe(false);
  });
  it('past the right edge, or pushed out by its bleed, is out', () => {
    expect(framesOutOfBounds([at(51)])).toBe(true);
    expect(framesOutOfBounds([at(1, 2)])).toBe(true);
  });
  it('a print area as big as a 24 x 35 in canvas is not out (24 in is 609.5999... mm)', () => {
    const f = { xMm: 0, yMm: 0, widthMm: 609.6, heightMm: 889, bleedMm: 0, x: 0, y: 0, width: 0, height: 0 };
    expect(framesOutOfBounds([{ f, w: 24 * 25.4, h: 35 * 25.4 }])).toBe(false);
  });
});

describe('buildLayoutFormData', () => {
  it('single canvas: name, trimmed display_name and the layout JSON, no files', () => {
    const fd = buildLayoutFormData(BASE);
    const e = entries(fd);
    expect(e.map(([k]) => k)).toEqual(['name', 'display_name', 'layout']);
    expect(e[1][1]).toBe('Classic 4x6');
    const layout = JSON.parse(e[2][1]);
    expect(layout).toMatchObject({
      name: 'classic_4x6', tagKeys: ['photo_prints'], canvas: { width: 1200, height: 1800, widthMm: 101.6, heightMm: 152.4, dpi: 300 },
      frameMaskUrl: null, printSheet: { mode: 'canvas' }, orientationRotatable: true,
    });
    expect(layout.type).toBeUndefined();
  });

  it('sends the one-design setting only once a layout has it or ops tick it', () => {
    const saved = (s: LayoutFormState) => JSON.parse(buildLayoutFormData(s).get('layout') as string);
    expect(saved(BASE)).not.toHaveProperty('singleDesign');
    expect(saved({ ...BASE, singleDesign: true }).singleDesign).toBe(true);
    expect(saved({ ...BASE, singleDesign: false }).singleDesign).toBe(false);
    expect(saved(BASE)).not.toHaveProperty('vectorInk');
    expect(saved({ ...BASE, vectorInk: 'black' }).vectorInk).toBe('black');
    expect(saved({ ...BASE, layoutType: 'product', vectorInk: 'colour' }).vectorInk).toBe('colour');
  });

  it('single canvas with a new frame picture: the file goes first, as frame_mask', () => {
    const fd = buildLayoutFormData({ ...BASE, frameMask: { url: 'https://cdn/x.png', file: new File(['p'], 'wood.png') } });
    expect(entries(fd).map(([k, v]) => (k === 'layout' ? k : `${k}=${v}`))).toEqual(['frame_mask=file:wood.png', 'name=classic_4x6', 'display_name=Classic 4x6', 'layout']);
    expect(JSON.parse(fd.get('layout') as string).frameMaskUrl).toBe('https://cdn/x.png');
  });

  it('product: one block per side, each new mask under frame_mask_<key>', () => {
    const fd = buildLayoutFormData({
      ...BASE, layoutType: 'product',
      surfaces: [
        { key: 'front', label: 'Front', widthMm: 203.2, heightMm: 101.6, dpi: 300, frames: [], frameMask: EMPTY_SLOT, printSheet: WHOLE_CANVAS },
        { key: 'back', label: 'Back', widthMm: 101.6, heightMm: 101.6, dpi: 300, frames: [], frameMask: { url: null, file: new File(['p'], 'b.png') }, printSheet: { mode: 'bleed' } },
      ],
    });
    expect(entries(fd)[0]).toEqual(['frame_mask_back', 'file:b.png']);
    const layout = JSON.parse(fd.get('layout') as string);
    expect(layout.type).toBe('product');
    expect(layout.canvas).toBeUndefined();
    expect(layout.surfaces.map((s: { key: string; canvas: { width: number }; printSheet: unknown }) => [s.key, s.canvas.width, s.printSheet])).toEqual([
      ['front', 2400, { mode: 'canvas' }], ['back', 1200, { mode: 'bleed' }],
    ]);
  });
});

describe('readUnitPref', () => {
  afterEach(() => localStorage.clear());
  it('inches only when remembered as inches', () => {
    expect(readUnitPref()).toBe('mm');
    localStorage.setItem(UNIT_PREF_KEY, 'in');
    expect(readUnitPref()).toBe('in');
    localStorage.setItem(UNIT_PREF_KEY, 'cm');
    expect(readUnitPref()).toBe('mm');
  });
});

describe('the Print file box: transparent background', () => {
  it('saves the setting beside the mode only when it is ticked', () => {
    expect(printSheetJson({ mode: 'bleed', transparent: true })).toEqual({ mode: 'bleed', background: 'transparent' });
    expect(printSheetJson({ mode: 'bleed', transparent: false })).toEqual({ mode: 'bleed' });
    expect(printSheetJson({ mode: 'canvas' })).toEqual({ mode: 'canvas' });
  });

  it('reads it back from a saved layout', () => {
    expect(printSheetStateFrom({ mode: 'bleed', background: 'transparent' })).toEqual({ mode: 'bleed', transparent: true });
    expect(printSheetStateFrom({ mode: 'bleed' })).toEqual({ mode: 'bleed' });
    expect(printSheetStateFrom(undefined)).toEqual({ mode: 'canvas' });
  });
});

describe('the Print file box: split canvas', () => {
  it('is stored only when ticked, never with a transparent background, and is read back', () => {
    expect(printSheetJson({ mode: 'canvas', split: true })).toEqual({ mode: 'canvas', split: true });
    expect(printSheetJson({ mode: 'canvas', split: false })).toEqual({ mode: 'canvas' });
    expect(printSheetJson({ mode: 'canvas', split: true, transparent: true })).toEqual({ mode: 'canvas', background: 'transparent' });
    expect(printSheetStateFrom({ mode: 'canvas', split: true })).toEqual({ mode: 'canvas', split: true });
  });
});

describe('the Print file box: blurred bleed (canvas wrap)', () => {
  it('is stored only when ticked', () => {
    expect(printSheetJson({ mode: 'bleed', blurBleed: true })).toEqual({ mode: 'bleed', bleedFill: 'blur' });
    expect(printSheetJson({ mode: 'canvas', blurBleed: true })).toEqual({ mode: 'canvas', bleedFill: 'blur' });
    expect(printSheetJson({ mode: 'bleed', blurBleed: false })).toEqual({ mode: 'bleed' });
  });

  it('is never sent with a transparent background, which the server refuses', () => {
    expect(printSheetJson({ mode: 'bleed', blurBleed: true, transparent: true }))
      .toEqual({ mode: 'bleed', background: 'transparent' });
  });

  it('is read back from a saved layout', () => {
    expect(printSheetStateFrom({ mode: 'bleed', bleedFill: 'blur' })).toEqual({ mode: 'bleed', blurBleed: true });
    expect(printSheetStateFrom({ mode: 'bleed', bleedFill: 'photo' })).toEqual({ mode: 'bleed' });
  });
});

describe('the Print file box: Production marks (canvas)', () => {
  it('survive a load and a save, and are stored only when ticked', () => {
    const saved = { mode: 'canvas', bleedFill: 'blur', marks: true } as const;
    expect(printSheetJson(printSheetStateFrom(saved))).toEqual(saved);
    expect(printSheetJson({ mode: 'bleed', marks: false })).toEqual({ mode: 'bleed' });
  });

  it('are never sent with a transparent background, which the server refuses', () => {
    expect(printSheetJson({ mode: 'canvas', marks: true, transparent: true }))
      .toEqual({ mode: 'canvas', background: 'transparent' });
  });
});

describe('requiredSizeProblems', () => {
  const ok = { widthMm: 100, heightMm: 150, dpi: 300 };

  it('accepts a complete size', () => {
    expect(requiredSizeProblems([ok])).toEqual([]);
  });

  it('names each blank or zero field', () => {
    expect(requiredSizeProblems([{ widthMm: 0, heightMm: 0, dpi: 0 }])).toEqual([
      'Width is required.',
      'Height is required.',
      'DPI is required and must be 150 or more.',
    ]);
  });

  it('says which side when there are several', () => {
    const out = requiredSizeProblems([{ ...ok, label: 'Front' }, { ...ok, label: 'Back', widthMm: 0 }]);
    expect(out).toEqual(['Width is required (Back).']);
  });
});

describe('canvas corner', () => {
  const area = (r?: number) => ({ id: 'x', xMm: 0, yMm: 0, widthMm: 10, heightMm: 10, borderRadiusMm: r, x: 0, y: 0, width: 0, height: 0 });
  it('gives every print area the one radius, and returns the same array when nothing changes', () => {
    const list = [area(), area(2)];
    expect(withCorner(list, 3).map(f => f.borderRadiusMm)).toEqual([3, 3]);
    const done = withCorner(list, 3);
    expect(withCorner(done, 3)).toBe(done);
  });
  it('reads a shared radius back, and nothing when they differ or none is set', () => {
    expect(sharedCorner([[area(3), area(3)], [area(3)]])).toBe(3);
    expect(sharedCorner([[area(3), area(2)]])).toBe(0);
    expect(sharedCorner([[]])).toBe(0);
    expect(sharedCorner([[area(3)]])).toBe(0);
    expect(sharedCorner([[area(), area()]])).toBe(0);
  });
  it('names the print areas whose corner is more than half their smaller side, with what fits', () => {
    const wide = { ...area(8), widthMm: 40, heightMm: 12 };
    expect(oversizeCornerAreas([wide, area(5), area(6), area(), area(5.001)])).toEqual([{ maxMm: 6 }, { maxMm: 5 }]);
    expect(oversizeCornerAreas([area(5)])).toEqual([]);
    expect(oversizeCornerAreas([{ ...area(3), widthMm: 0 }])).toEqual([]);
  });
});

describe('dpiForSize', () => {
  const size = (widthMm: number, heightMm: number) => ({ widthMm, heightMm });
  const small = size(101.6, 152.4);        // 4 x 6 in
  const large = size(635, 838.2);          // 25 x 33 in: over 70 million pixels at 300, under at 150

  it('takes 150 when 300 is over the limit, and gives 300 back when it fits again', () => {
    expect(dpiForSize(small, large, 300, 70)).toBe(150);
    expect(dpiForSize(large, small, 150, 70)).toBe(300);
  });

  it('leaves alone a DPI chosen for a size that fitted, and a server with no limit', () => {
    expect(dpiForSize(small, size(127, 177.8), 150, 70)).toBe(150);
    expect(dpiForSize(small, large, 300, 0)).toBe(300);
    expect(dpiForSize(small, size(2540, 2540), 300, 70)).toBe(300);   // too large even at 150: the save says so
  });
});
