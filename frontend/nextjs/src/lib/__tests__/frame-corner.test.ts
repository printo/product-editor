import { frameCornerRadiiMm, frameRadiusMm } from '../frame-corner';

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
