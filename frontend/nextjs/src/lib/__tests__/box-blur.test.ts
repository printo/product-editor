import { blurRgba, boxWidthsForSigma } from '../box-blur';

const image = (w: number, h: number, fill: [number, number, number, number]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(fill, i * 4);
  return data;
};
const at = (data: Uint8ClampedArray, w: number, x: number, y: number) => Array.from(data.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

describe('boxWidthsForSigma: three boxes that blur like a Gaussian', () => {
  // From 2 px up: below that whole-pixel boxes are too coarse to hit the strength, and the caller works at 4.
  it.each([2, 4, 8, 15, 30])('matches the strength asked for: sigma %d', (sigma) => {
    const widths = boxWidthsForSigma(sigma);
    expect(widths).toHaveLength(3);
    widths.forEach(w => expect(w % 2).toBe(1));
    // The variance of a box of width w is (w^2 - 1) / 12, and variances add.
    const got = Math.sqrt(widths.reduce((sum, w) => sum + (w * w - 1) / 12, 0));
    expect(Math.abs(got - sigma) / sigma).toBeLessThan(0.12);
  });

  it('is empty when there is nothing to blur', () => {
    expect(boxWidthsForSigma(0)).toEqual([]);
    expect(boxWidthsForSigma(-3)).toEqual([]);
    expect(boxWidthsForSigma(NaN)).toEqual([]);
  });
});

describe('blurRgba', () => {
  it('leaves a flat colour as it is, edges included', () => {
    const data = image(40, 30, [200, 120, 40, 255]);
    blurRgba(data, 40, 30, 4);
    for (const [x, y] of [[0, 0], [39, 29], [20, 15], [0, 15]]) expect(at(data, 40, x, y)).toEqual([200, 120, 40, 255]);
  });

  it('changes nothing for a strength of zero', () => {
    const data = image(8, 8, [10, 20, 30, 255]);
    data.set([255, 255, 255, 255], (3 * 8 + 3) * 4);
    const before = Array.from(data);
    blurRgba(data, 8, 8, 0);
    expect(Array.from(data)).toEqual(before);
  });

  it('spreads a hard edge about as far as the strength says, evenly on both sides', () => {
    const w = 120, h = 9, sigma = 6;
    const data = image(w, h, [0, 0, 0, 255]);
    for (let y = 0; y < h; y++) for (let x = w / 2; x < w; x++) data.set([255, 255, 255, 255], (y * w + x) * 4);
    blurRgba(data, w, h, sigma);
    const row = Array.from({ length: w }, (_, x) => at(data, w, x, 4)[0]);
    expect(row[0]).toBe(0);
    expect(row[w - 1]).toBe(255);
    // The middle of the ramp sits on the edge, and the ramp is symmetric.
    expect(Math.abs((row[w / 2 - 1] + row[w / 2]) / 2 - 127.5)).toBeLessThan(6);
    // A Gaussian edge goes from 16% to 84% across two sigma.
    const at16 = row.findIndex(v => v >= 255 * 0.16);
    const at84 = row.findIndex(v => v >= 255 * 0.84);
    expect(Math.abs((at84 - at16) - 2 * sigma)).toBeLessThanOrEqual(2);
  });

  it('does not darken a colour beside see-through pixels', () => {
    const w = 60, h = 5;
    const data = image(w, h, [0, 0, 0, 0]);
    for (let y = 0; y < h; y++) for (let x = 0; x < w / 2; x++) data.set([230, 20, 20, 255], (y * w + x) * 4);
    blurRgba(data, w, h, 4);
    const edge = at(data, w, w / 2 + 2, 2);      // just past the edge: half see-through now
    expect(edge[3]).toBeGreaterThan(20);
    expect(edge[3]).toBeLessThan(200);
    expect(Math.abs(edge[0] - 230)).toBeLessThanOrEqual(3);   // still the same red, not a dark red
    expect(Math.abs(edge[1] - 20)).toBeLessThanOrEqual(3);
    expect(at(data, w, w - 1, 2)).toEqual([0, 0, 0, 0]);       // far away stays empty
  });

  it('ignores a buffer too short for the size given', () => {
    const data = new Uint8ClampedArray(16);
    expect(() => blurRgba(data, 10, 10, 3)).not.toThrow();
  });
});
