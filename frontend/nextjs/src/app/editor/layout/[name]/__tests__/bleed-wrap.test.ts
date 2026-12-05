import fs from 'fs';
import path from 'path';
import { buildBleedWrap, roundedRectSubpath, wrapBlurPx } from '../frame-fill';

const FIXTURE = path.resolve(
  __dirname, '..', '..', '..', '..', '..', '..', '..', '..', 'storage', 'parity-fixtures', 'bleed-wrap.json',
);

interface Case { name: string; outerW: number; outerH: number; radius: number }
const cases: Case[] = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).cases;

describe('wrapBlurPx: how strongly the ring of a wrap is blurred', () => {
  it('has cases to check', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)('matches the print engine at print size: $name', ({ outerW, outerH, radius }) => {
    expect(wrapBlurPx(outerW, outerH, 1)).toBe(radius);
  });

  it.each(cases)('is the same share of a card drawn at a quarter of print size: $name', ({ outerW, outerH, radius }) => {
    expect(wrapBlurPx(outerW * 0.25, outerH * 0.25, 0.25)).toBeCloseTo(radius * 0.25, 6);
  });

  it('treats a missing scale as print size', () => {
    expect(wrapBlurPx(4500, 6300, 0)).toBe(135);
  });
});

describe('roundedRectSubpath: one closed outline, the ring is two of them', () => {
  it('is a plain rectangle without a corner', () => {
    expect(roundedRectSubpath(10, 20, 100, 50, 0)).toBe(' M 10 20 L 10 70 L 110 70 L 110 20 Z');
  });

  it('rounds all four corners', () => {
    const d = roundedRectSubpath(0, 0, 100, 60, 10);
    expect(d.match(/ A 10 10 /g)).toHaveLength(4);
    expect(d.trim().startsWith('M 10 0')).toBe(true);
    expect(d.trim().endsWith('Z')).toBe(true);
  });

  it('draws a circle with no straight sides', () => {
    expect(roundedRectSubpath(0, 0, 100, 100, 50)).not.toContain(' L ');
  });
});

describe('buildBleedWrap: only where there is a ring to fill', () => {
  const photo = { el: {} as CanvasImageSource, imgW: 100, imgH: 100, cx: 50, cy: 50, scale: 1, rotation: 0 };
  const box = { fx: 0, fy: 0, fw: 100, fh: 100, fr: 0 };

  it('draws nothing when the print area is the whole saved frame (no bleed)', () => {
    expect(buildBleedWrap({ fitMode: 'cover' }, box, box, photo, '#ffffff', 1)).toBeNull();
  });

  it('draws nothing for a print area with no size', () => {
    expect(buildBleedWrap({ fitMode: 'cover' }, box, { ...box, fx: 50, fy: 50, fw: 0, fh: 0 }, photo, '#ffffff', 1)).toBeNull();
  });
});
