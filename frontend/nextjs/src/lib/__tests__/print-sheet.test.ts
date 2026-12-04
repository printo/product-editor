/**
 * Reading a layout's print sheet and the rectangle the ops editor and the
 * layout cards draw for it. The print itself is cut by services/print_sheet.py.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  wrapGuidesPx,
  printSheetOf,
  canvasPxPerMm,
  blurredBleed,
  boxKey, boxLabelIn, inches, printAreaBoxMm, printSheetAreaMm, printSheetAreaPx, printSheetLabel, printSheetMode, readPrintSheet,
  seeThroughPrintBoxPx, transparentBackground, windowBoxMm, windowGuidesPx, windowsBleedAreaMm,
} from '../print-sheet';

// Two windows as the ops editor holds them (visible rect + bleed).
const windows = [
  { xMm: 10, yMm: 20, widthMm: 35, heightMm: 50, bleedMm: 2 },
  { xMm: '55', yMm: '80', widthMm: '35', heightMm: '50', bleedMm: '2' },
];

describe('reading the setting', () => {
  it('is the whole canvas unless the mode says bleed', () => {
    expect(printSheetMode(undefined)).toBe('canvas');
    expect(printSheetMode({ mode: 'canvas' })).toBe('canvas');
    expect(printSheetMode({ mode: 'window' })).toBe('canvas');
    expect(printSheetMode({ mode: 'bleed' })).toBe('bleed');
    expect(readPrintSheet(null)).toEqual({ mode: 'canvas' });
    expect(readPrintSheet({ mode: 'bleed' })).toEqual({ mode: 'bleed' });
  });

  it('keeps only the mode of whatever it is handed', () => {
    expect(readPrintSheet({ mode: 'bleed', xMm: 1, yMm: 2, widthMm: 3, heightMm: 4 })).toEqual({ mode: 'bleed' });
  });

  it('labels the two choices', () => {
    expect(printSheetLabel(undefined)).toBe('Whole canvas');
    expect(printSheetLabel({ mode: 'bleed' })).toBe('Bleed area');
  });
});

describe('the bleed area from the photo windows', () => {
  it('is the box around every window grown by its own bleed', () => {
    expect(windowsBleedAreaMm(windows)).toEqual({ xMm: 8, yMm: 18, widthMm: 84, heightMm: 114 });
    expect(windowsBleedAreaMm([])).toBeNull();
  });

  it('follows the windows: move one and the box moves', () => {
    const moved = [{ ...windows[0], xMm: 20 }, windows[1]];
    expect(windowsBleedAreaMm(moved)).toEqual({ xMm: 18, yMm: 18, widthMm: 74, heightMm: 114 });
  });

  it('gives the ops editor the rectangle, or nothing for a whole-canvas print', () => {
    expect(printSheetAreaMm({ mode: 'canvas' }, windows)).toBeNull();
    expect(printSheetAreaMm({ mode: 'bleed' }, windows)).toEqual({ xMm: 8, yMm: 18, widthMm: 84, heightMm: 114 });
    expect(printSheetAreaMm({ mode: 'bleed' }, [])).toBeNull();
  });
});

describe('the rectangle on a layout card', () => {
  // 100 x 150 mm at 10 px/mm; stored windows are fractions that already include the bleed.
  const canvas = { width: 1000, height: 1500 };
  const stored = [
    { x: 0.08, y: 18 / 150, width: 0.39, height: 54 / 150 },
    { x: 0.53, y: 78 / 150, width: 0.39, height: 54 / 150 },
  ];

  it('comes from the windows, rounded like the frames', () => {
    expect(printSheetAreaPx({ mode: 'bleed' }, canvas, stored)).toEqual({ x: 80, y: 180, width: 840, height: 1140 });
  });

  it('is nothing for a whole-canvas print or no windows', () => {
    expect(printSheetAreaPx(undefined, canvas, stored)).toBeNull();
    expect(printSheetAreaPx({ mode: 'bleed' }, canvas, [])).toBeNull();
  });
});

describe('the window box a template is keyed on (parity with services/print_sheet.py)', () => {
  interface Case {
    name: string;
    canvas: { width: number; height: number; widthMm?: number; heightMm?: number };
    frames: Array<{ x: number; y: number; width: number; height: number; bleedMm?: number }>;
    windowBox: { xMm: number; yMm: number; widthMm: number; heightMm: number } | null;
    windowKey: string | null;
    printAreaBox: { xMm: number; yMm: number; widthMm: number; heightMm: number } | null;
    printAreaKey: string | null;
  }
  const fixture = path.resolve(__dirname, '../../../../../storage/parity-fixtures/template-window-box.json');
  const cases: Case[] = JSON.parse(fs.readFileSync(fixture, 'utf8')).cases;

  it('loads the shared fixture', () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
  });

  it.each(cases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    expect(windowBoxMm(c.canvas, c.frames)).toEqual(c.windowBox);
    expect(boxKey(windowBoxMm(c.canvas, c.frames))).toBe(c.windowKey);
    expect(printAreaBoxMm(c.canvas, c.frames)).toEqual(c.printAreaBox);
    expect(boxKey(printAreaBoxMm(c.canvas, c.frames))).toBe(c.printAreaKey);
  });

  it('keys a 1-inch and a half-inch frame picture around one window the same', () => {
    const byName = Object.fromEntries(cases.map(c => [c.name, c]));
    const key = (c: Case) => boxKey(windowBoxMm(c.canvas, c.frames));
    expect(key(byName['4x6 window with 0.3 in bleed inside a 1 in frame picture'])).toBe('117x168');
    expect(key(byName['the same window with 0.3 in bleed inside a half-inch frame picture'])).toBe('117x168');
    expect(key(byName['classic 4x6 print: one full-canvas window, no bleed'])).toBe('102x152');
  });

  it('labels a box in inches for the ops pages', () => {
    expect(boxLabelIn({ xMm: 0, yMm: 0, widthMm: 101.6, heightMm: 152.4 })).toBe('4 × 6 in');
    expect(boxLabelIn({ xMm: 0, yMm: 0, widthMm: 116.84, heightMm: 167.64 })).toBe('4.6 × 6.6 in');
    expect(boxLabelIn({ xMm: 0, yMm: 0, widthMm: 210.06, heightMm: 296.93 })).toBe('8.27 × 11.69 in');
    expect(boxLabelIn(null)).toBe('no print areas');
    expect(inches(7.62)).toBe('0.3');
    expect(inches(5)).toBe('0.2');
    expect(boxKey(null)).toBeNull();
  });
});

describe('a see-through print (printed straight onto the product)', () => {
  const frames = [{ x: 0.2, y: 0.2, width: 0.6, height: 0.6 }];

  it('is read from `background`, and only the word transparent switches it on', () => {
    expect(transparentBackground({ mode: 'bleed', background: 'transparent' })).toBe(true);
    expect(transparentBackground({ mode: 'bleed', background: 'white' })).toBe(false);
    expect(transparentBackground({ mode: 'bleed' })).toBe(false);
    expect(transparentBackground(undefined)).toBe(false);
  });

  it('is kept by readPrintSheet, and a layout without it reads exactly as before', () => {
    expect(readPrintSheet({ mode: 'bleed', background: 'transparent' })).toEqual({ mode: 'bleed', background: 'transparent' });
    expect(readPrintSheet({ mode: 'canvas', background: 'transparent' })).toEqual({ mode: 'canvas', background: 'transparent' });
    expect(readPrintSheet({ mode: 'bleed' })).toEqual({ mode: 'bleed' });
    expect(readPrintSheet({ mode: 'bleed', background: 'white' })).toEqual({ mode: 'bleed' });
  });

  it('cuts the bleed area out of the top copy of the product picture on a Bleed area print', () => {
    expect(seeThroughPrintBoxPx({ mode: 'bleed', background: 'transparent' }, { width: 1000, height: 1500 }, frames))
      .toEqual({ x: 200, y: 300, width: 600, height: 900 });
  });

  it('draws no top copy on a Whole canvas print, where everything on the canvas prints', () => {
    expect(seeThroughPrintBoxPx({ mode: 'canvas', background: 'transparent' }, { width: 1000, height: 1500 }, frames)).toBeNull();
  });

  it('is nothing at all for a layout that prints on white', () => {
    expect(seeThroughPrintBoxPx({ mode: 'bleed' }, { width: 1000, height: 1500 }, frames)).toBeNull();
  });

  it('reads print areas stored in pixels, scaled to a smaller card', () => {
    const px = [{ x: 200, y: 300, width: 600, height: 900 }];
    expect(seeThroughPrintBoxPx({ mode: 'bleed', background: 'transparent' }, { width: 500, height: 750 }, px, 1000))
      .toEqual({ x: 100, y: 150, width: 300, height: 450 });
  });
});

describe('a print that wraps (a canvas on a bar)', () => {
  it('is read from `bleedFill`, and only the word blur switches it on', () => {
    expect(blurredBleed({ mode: 'bleed', bleedFill: 'blur' })).toBe(true);
    expect(blurredBleed({ mode: 'canvas', bleedFill: 'blur' })).toBe(true);
    expect(blurredBleed({ mode: 'bleed', bleedFill: 'photo' })).toBe(false);
    expect(blurredBleed({ mode: 'bleed' })).toBe(false);
    expect(blurredBleed(undefined)).toBe(false);
    expect(blurredBleed('blur')).toBe(false);
  });

  it('never applies on a see-through print, which takes no fill at all', () => {
    expect(blurredBleed({ mode: 'bleed', bleedFill: 'blur', background: 'transparent' })).toBe(false);
  });

  it('is kept beside the mode, and left out when it is not set', () => {
    expect(readPrintSheet({ mode: 'bleed', bleedFill: 'blur' })).toEqual({ mode: 'bleed', bleedFill: 'blur' });
    expect(readPrintSheet({ mode: 'bleed', bleedFill: 'photo' })).toEqual({ mode: 'bleed' });
    expect(readPrintSheet({ mode: 'bleed', bleedFill: 'blur', background: 'transparent' }))
      .toEqual({ mode: 'bleed', background: 'transparent' });
  });
});

describe('where a photo is held on a print that wraps', () => {
  // A 100 x 150 mm print area with a 10 mm bleed, saved as the whole 120 x 170 mm canvas at 10 px per mm.
  const canvas = { widthMm: 120 };
  const frame = { x: 0, y: 0, width: 1, height: 1, bleedMm: 10, borderRadiusMm: 5 };
  const WRAP = { mode: 'bleed', bleedFill: 'blur' };

  it('is the print area inside the saved frame', () => {
    const g = wrapGuidesPx(WRAP, canvas, frame, 1200, 1700);
    expect(g?.visible).toEqual({ x: 100, y: 100, width: 1000, height: 1500 });
    expect(g?.print).toEqual({ x: 0, y: 0, width: 1200, height: 1700 });
    expect(g?.visibleRadius).toBe(50);
    expect(g?.printRadius).toBe(150);
  });

  it('is nothing on any other layout: the photo keeps the saved frame', () => {
    expect(wrapGuidesPx({ mode: 'bleed' }, canvas, frame, 1200, 1700)).toBeNull();
    expect(wrapGuidesPx(undefined, canvas, frame, 1200, 1700)).toBeNull();
    expect(wrapGuidesPx({ ...WRAP, background: 'transparent' }, canvas, frame, 1200, 1700)).toBeNull();
  });

  it('is nothing for a print area without a bleed, or with one too deep to leave a print area', () => {
    expect(wrapGuidesPx(WRAP, canvas, { ...frame, bleedMm: 0 }, 1200, 1700)).toBeNull();
    expect(wrapGuidesPx(WRAP, canvas, { ...frame, bleedMm: 60 }, 1200, 1700)).toBeNull();
  });

  it('works out pixels per millimetre as the print does: widthMm, else the dpi, else 300', () => {
    expect(canvasPxPerMm({ widthMm: 120 }, 1200)).toBe(10);
    expect(canvasPxPerMm({ dpi: 254 }, 1200)).toBeCloseTo(10, 6);
    expect(canvasPxPerMm(undefined, 1200)).toBeCloseTo(300 / 25.4, 6);
  });

  it('reads the sheet of either layout shape', () => {
    expect(printSheetOf({ printSheet: WRAP })).toBe(WRAP);
    expect(printSheetOf({ surfaces: [{ printSheet: WRAP }, { printSheet: { mode: 'canvas' } }] })).toBe(WRAP);
    expect(printSheetOf(null)).toBeUndefined();
  });
});

describe("the guide lines the customer's editor draws for one print area", () => {
  // A 100 x 150 mm canvas at 10 px/mm. The ops editor stores a print area
  // grown by its bleed: 20..80 x 30..120 mm with 3 mm is 17..83 x 27..123 mm.
  const canvas = { width: 1000, height: 1500 };
  const stored = { x: 0.17, y: 0.18, width: 0.66, height: 0.64, bleedMm: 3 };

  it('puts the print edge on the stored rectangle and the visible window a bleed inside it', () => {
    const g = windowGuidesPx(stored, canvas, 10);
    expect(g.print).toEqual({ x: 170, y: 270, width: 660, height: 960 });
    expect(g.bleedPx).toBe(30);
    expect(g.visible.x).toBeCloseTo(200);
    expect(g.visible.y).toBeCloseTo(300);
    expect(g.visible.width).toBeCloseTo(600);
    expect(g.visible.height).toBeCloseTo(900);
  });

  it('never draws anything outside what prints', () => {
    const g = windowGuidesPx(stored, canvas, 10);
    expect(g.visible.x).toBeGreaterThanOrEqual(g.print.x);
    expect(g.visible.y).toBeGreaterThanOrEqual(g.print.y);
    expect(g.visible.x + g.visible.width).toBeLessThanOrEqual(g.print.x + g.print.width);
    expect(g.visible.y + g.visible.height).toBeLessThanOrEqual(g.print.y + g.print.height);
  });

  it('is one rectangle when the print area has no bleed', () => {
    const g = windowGuidesPx({ x: 0.2, y: 0.2, width: 0.6, height: 0.6 }, canvas, 10);
    expect(g.bleedPx).toBe(0);
    expect(g.visible).toEqual(g.print);
  });

  it('keeps the window round on a badge: the radius is the window\'s, the bleed lies outside it', () => {
    // A 58 mm circle with a 3 mm bleed on a 64 mm canvas, stored as the whole canvas.
    const g = windowGuidesPx({ x: 0, y: 0, width: 1, height: 1, bleedMm: 3, borderRadiusMm: 29 }, { width: 640, height: 640 }, 10);
    expect(g.visible).toEqual({ x: 30, y: 30, width: 580, height: 580 });
    expect(g.visibleRadius).toBe(290);
    expect(g.printRadius).toBe(320);
  });

  it('a 48 mm circle with 2 mm bleed has a round print edge too', () => {
    // Stored as the 52 mm box (area plus bleed), corner far over half: both edges are circles.
    const g = windowGuidesPx({ x: 0, y: 0, width: 1, height: 1, bleedMm: 2, borderRadiusMm: 24 }, { width: 520, height: 520 }, 10);
    expect(g.visibleRadius).toBe(240);
    expect(g.printRadius).toBe(260);
  });

  it('ignores a bleed too deep for its print area, as the template size does', () => {
    const g = windowGuidesPx({ x: 0.4, y: 0.4, width: 0.05, height: 0.05, bleedMm: 30 }, canvas, 10);
    expect(g.bleedPx).toBe(0);
    expect(g.visible).toEqual(g.print);
  });

  it('reads a print area stored in pixels, and one with strings for its numbers', () => {
    const g = windowGuidesPx({ x: 170, y: 270, width: 660, height: 960, bleedMm: '3', borderRadiusMm: '5' }, canvas, 10);
    expect(g.print).toEqual({ x: 170, y: 270, width: 660, height: 960 });
    expect(g.visible).toEqual({ x: 200, y: 300, width: 600, height: 900 });
    expect(g.printRadius).toBe(80);
    expect(g.visibleRadius).toBe(50);
  });

  it('has no bleed or radius to draw when the layout has no millimetres', () => {
    const g = windowGuidesPx(stored, canvas, 0);
    expect(g.bleedPx).toBe(0);
    expect(g.printRadius).toBe(0);
  });
});
