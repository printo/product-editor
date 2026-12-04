import fs from 'fs';
import path from 'path';
import { frameCornerRadiiMm, frameRadiusMm } from '../frame-corner';
import { windowGuidesPx } from '../print-sheet';

// frontend/nextjs/src/lib/__tests__/ -> repo root is five levels up.
const FIXTURE = path.resolve(__dirname, '..', '..', '..', '..', '..', 'storage', 'parity-fixtures', 'frame-corner.json');
interface Case { name: string; cornerMm: number; bleedMm: number; areaWidthMm: number; areaHeightMm: number; outerMm: number; innerMm: number }
const cases = (JSON.parse(fs.readFileSync(FIXTURE, 'utf-8')) as { cases: Case[] }).cases;


describe('frameCornerRadiiMm', () => {
  it('no corner, no radius', () => {
    expect(frameCornerRadiiMm(0, 3, 50, 50)).toEqual({ outer: 0, inner: 0 });
  });
  it('the print area keeps its corner and the bleed edge sits one bleed outside it', () => {
    expect(frameCornerRadiiMm(6, 2, 50, 50)).toEqual({ outer: 8, inner: 6 });
  });
  it('without bleed both are the radius', () => {
    expect(frameCornerRadiiMm(6, 0, 50, 50)).toEqual({ outer: 6, inner: 6 });
  });
  it('a 48 mm circle with 2 mm bleed is a circle at both edges', () => {
    expect(frameCornerRadiiMm(24, 2, 48, 48)).toEqual({ outer: 26, inner: 24 });
  });
  it('a corner larger than half the box is held to it (a circle)', () => {
    expect(frameCornerRadiiMm(99, 2, 40, 40)).toEqual({ outer: 22, inner: 20 });
    expect(frameCornerRadiiMm(99, 0, 60, 40)).toEqual({ outer: 20, inner: 20 });
  });
});

describe('frameRadiusMm', () => {
  it('is the saved box radius: corner plus bleed, zero without a corner', () => {
    expect(frameRadiusMm({ borderRadiusMm: 24, bleedMm: 2 })).toBe(26);
    expect(frameRadiusMm({ borderRadiusMm: 0, bleedMm: 2 })).toBe(0);
    expect(frameRadiusMm({ borderRadiusMm: '6' })).toBe(6);
  });
});

describe('parity with the print engine (storage/parity-fixtures/frame-corner.json)', () => {
  it.each(cases.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const radii = frameCornerRadiiMm(c.cornerMm, c.bleedMm, c.areaWidthMm, c.areaHeightMm);
    expect(radii.outer).toBeCloseTo(c.outerMm, 6);
    expect(radii.inner).toBeCloseTo(c.innerMm, 6);

    // The editor clips the saved box with frameRadiusMm held to half the box.
    const bleed = Math.max(0, c.bleedMm);
    const boxW = c.areaWidthMm + 2 * bleed;
    const boxH = c.areaHeightMm + 2 * bleed;
    const clip = Math.min(boxW / 2, boxH / 2, frameRadiusMm({ borderRadiusMm: c.cornerMm, bleedMm: c.bleedMm }));
    expect(clip).toBeCloseTo(c.outerMm, 6);

    // And the guides take the same two radii from the stored fractions (10 px per mm).
    const canvas = { width: boxW * 10, height: boxH * 10 };
    const g = windowGuidesPx(
      { x: 0, y: 0, width: 1, height: 1, bleedMm: c.bleedMm, borderRadiusMm: c.cornerMm },
      canvas, 10,
    );
    expect(g.printRadius / 10).toBeCloseTo(c.outerMm, 6);
    if (bleed > 0 && c.cornerMm > 0) expect(g.visibleRadius / 10).toBeCloseTo(c.innerMm, 6);
  });
});
