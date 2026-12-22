import {
  belowMinimum, collidingPairs, fitRing, minFontPx, minRadiusPx, ringStart, ringsCollide, type RingFootprint,
} from '../arc-text-fit';

describe('9 pt per layout', () => {
  it('is 37.5 px at 300 DPI when the layout has no millimetres', () => {
    expect(minFontPx({ width: 600, height: 600 })).toBeCloseTo(37.5, 6);
  });
  it('follows the millimetres when the layout has them (a higher DPI means more pixels)', () => {
    // 50.8 mm wide at 600 px is 300 DPI; the same 50.8 mm at 1200 px is 600 DPI.
    expect(minFontPx({ width: 600, height: 600, widthMm: 50.8 })).toBeCloseTo(37.5, 1);
    expect(minFontPx({ width: 1200, height: 1200, widthMm: 50.8 })).toBeCloseTo(75, 1);
  });
  it('warns below it and not at it', () => {
    expect(belowMinimum(30, 37.5)).toBe(true);
    expect(belowMinimum(37.5, 37.5)).toBe(false);
  });
});

describe('where a new ring starts', () => {
  const canvas = { width: 600, height: 300 };
  it('is fully inside a wide sheet, sized from the shorter side', () => {
    const top = ringStart('top', canvas);
    const px = (top.radius / 100) * canvas.width;
    expect(px + 0.73 * top.fontSize).toBeLessThan(150);   // inside the half height
    expect(top).toMatchObject({ centerAngle: 0, reading: 'cw' });
  });
  it('puts the bottom arc one capital height further out, so both lines share a band', () => {
    const top = ringStart('top', canvas);
    const bottom = ringStart('bottom', canvas);
    const gap = ((bottom.radius - top.radius) / 100) * canvas.width;
    expect(gap).toBeCloseTo(0.73 * top.fontSize, 0);
    expect(bottom).toMatchObject({ centerAngle: 180, reading: 'ccw' });
  });
  it('makes a full ring the same in the saved data as a top arc', () => {
    expect(ringStart('full', canvas)).toEqual(ringStart('top', canvas));
  });
});

describe('shrink to fit', () => {
  const base = { radiusPx: 100, minPx: 37.5 };   // a circle 628 px round
  it('keeps the chosen size while the text fits', () => {
    expect(fitRing({ ...base, chosen: 40, unitLength: 10 })).toEqual({ size: 40, fits: true });   // 400 px
  });
  it('shrinks to the largest whole size that fits, rounded down', () => {
    const fit = fitRing({ ...base, chosen: 60, unitLength: 12 });   // 60 would need 720 px; 628 / 12 = 52.3
    expect(fit).toEqual({ size: 52, fits: true });
    expect(52 * 12).toBeLessThan(2 * Math.PI * 100);
  });
  it('grows back up to the chosen size and no further when letters are deleted', () => {
    expect(fitRing({ ...base, chosen: 60, unitLength: 4 }).size).toBe(60);
  });
  it('never goes below 9 pt: past that the text does not fit', () => {
    expect(fitRing({ ...base, chosen: 60, unitLength: 20 })).toEqual({ size: 38, fits: false });   // 628 / 20 = 31 < 37.5
  });
  it('lets the customer choose under 9 pt and keeps it (the warning is R20)', () => {
    expect(fitRing({ ...base, chosen: 30, unitLength: 5 })).toEqual({ size: 30, fits: true });
  });
  it('finds the smallest radius a text still fits', () => {
    const r = minRadiusPx(12, 40);
    expect(fitRing({ chosen: 40, unitLength: 12, radiusPx: r + 1, minPx: 37.5 }).size).toBe(40);
    expect(fitRing({ chosen: 40, unitLength: 12, radiusPx: r - 5, minPx: 37.5 }).size).toBeLessThan(40);
  });
});

describe('two rings running into each other (R22)', () => {
  const ring = (over: Partial<RingFootprint>): RingFootprint => ({
    cx: 300, cy: 300, radiusPx: 200, centerAngle: 0, reading: 'cw', fontSize: 40, length: 400, ...over,
  });
  const short = 600;
  it('a long top line reaching round to a bottom line in the same band collides', () => {
    const top = ring({ length: 1000 });                                      // 286 degrees: -143..143
    const bottom = ring({ centerAngle: 180, reading: 'ccw', radiusPx: 229, length: 400 });   // 130..230, same band
    expect(ringsCollide(top, bottom, short)).toBe(true);
    expect(ringsCollide(ring({ length: 400 }), bottom, short)).toBe(false);  // a short top line leaves room
  });
  it('rings in different bands never collide, whatever their angles', () => {
    expect(ringsCollide(ring({}), ring({ radiusPx: 260 }), short)).toBe(false);
  });
  it('a top and a bottom line that only stop next to each other do not warn', () => {
    const top = ring({ length: 600 });                                       // 172 degrees: -86..86
    const bottom = ring({ centerAngle: 180, reading: 'ccw', radiusPx: 229, length: 600 });
    expect(ringsCollide(top, bottom, short)).toBe(false);
  });
  it('compares angles round the circle, so a ring crossing the top is judged rightly', () => {
    const a = ring({ centerAngle: 350, length: 300 });
    const b = ring({ centerAngle: 10, length: 300 });                        // overlap across 0 / 360
    expect(ringsCollide(a, b, short)).toBe(true);
    expect(ringsCollide(ring({ centerAngle: 350, length: 100 }), ring({ centerAngle: 100, length: 100 }), short)).toBe(false);
  });
  it('rings with different centres are not judged', () => {
    expect(ringsCollide(ring({}), ring({ cx: 400 }), short)).toBe(false);
  });
  it('lists the colliding pairs', () => {
    const rings = [ring({}), ring({ centerAngle: 20 }), ring({ cx: 10, cy: 10 })];
    expect(collidingPairs(rings, short)).toEqual([[0, 1]]);
  });
});
