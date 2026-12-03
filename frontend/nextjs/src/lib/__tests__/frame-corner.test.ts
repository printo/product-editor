import { frameCornerRadiiMm } from '../frame-corner';

describe('frameCornerRadiiMm', () => {
  it('no corner, no radius', () => {
    expect(frameCornerRadiiMm(0, 3, 50, 50)).toEqual({ outer: 0, inner: 0 });
  });
  it('the bleed outline carries the radius, the print area inside it what is left', () => {
    expect(frameCornerRadiiMm(6, 2, 50, 50)).toEqual({ outer: 6, inner: 4 });
  });
  it('without bleed both are the radius', () => {
    expect(frameCornerRadiiMm(6, 0, 50, 50)).toEqual({ outer: 6, inner: 6 });
  });
  it('a corner larger than half the box is held to it, as the print does (a circle)', () => {
    expect(frameCornerRadiiMm(99, 2, 40, 40)).toEqual({ outer: 22, inner: 20 });
    expect(frameCornerRadiiMm(99, 0, 60, 40)).toEqual({ outer: 20, inner: 20 });
  });
  it('a bleed larger than the corner leaves a square print area', () => {
    expect(frameCornerRadiiMm(1, 3, 50, 50)).toEqual({ outer: 1, inner: 0 });
  });
});
