import { ArcTextObject, type ArcDrawing } from '../arc-text-object';

const drawing = (over: Partial<ArcDrawing> = {}): ArcDrawing => ({
  text: 'ABC', x: 50, y: 50, radius: 40, centerAngle: 0, reading: 'cw', letterSpacing: 0, fontSize: 20,
  color: '#112233', fontStack: '"Inter"', canvasW: 500, canvasH: 400, ...over,
});

function fakeContext() {
  const calls: Array<[string, ...unknown[]]> = [];
  const ctx = new Proxy({ measureText: (t: string) => ({ width: t.length * 10 }) } as Record<string, unknown>, {
    get: (target, key: string) => key in target ? target[key] : (...args: unknown[]) => { calls.push([key, ...args]); },
    set: (target, key: string, value) => { target[key] = value; calls.push([`set ${key}`, value]); return true; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('ArcTextObject', () => {
  it('is one object centred on the circle, its box the whole circle plus the letters\' reach', () => {
    const ring = new ArcTextObject(drawing());
    expect(ring.originX).toBe('center');
    expect([ring.left, ring.top]).toEqual([250, 200]);
    expect(ring.width).toBeCloseTo(2 * (200 + 4 * 20), 6);
    expect(ring.width).toBe(ring.height);
  });

  it('is moved and nothing else: no handles, no scaling, no turning, a pixel check for a click', () => {
    const ring = new ArcTextObject(drawing());
    expect([ring.hasControls, ring.hasBorders, ring.lockScalingX, ring.lockScalingY, ring.lockRotation, ring.perPixelTargetFind])
      .toEqual([false, true, true, true, true, true]);
  });

  describe('what a click selects', () => {
    // drawing(): a ring of radius 200 and letters 20 px high, centred at (250, 200) in canvas px.
    it('is judged on a pixel check, with the ring not cached so the check sees the band', () => {
      const ring = new ArcTextObject(drawing());
      expect([ring.perPixelTargetFind, ring.objectCaching]).toEqual([true, false]);
    });
    it('draws a solid band wider than the letters, along the middle of them, when asked what is under a click', () => {
      const ring = new ArcTextObject(drawing());
      const { ctx, calls } = fakeContext();
      (ring as unknown as { canvas: unknown }).canvas = { pixelFindContext: ctx, getZoom: () => 1 };
      ring._render(ctx);
      expect(calls.some(([name]) => name === 'fillText')).toBe(false);
      const band = ring.hitBand(1);
      expect(band.radius).toBeCloseTo(200 + 0.5 * 0.73 * 20, 6);
      expect(band.width).toBeGreaterThan(0.73 * 20 + 2 * 20);                    // the letters' height plus a margin each side
      expect(calls.some(([name]) => name === 'arc')).toBe(true);
      expect(calls.some(([name]) => name === 'stroke')).toBe(true);
    });
    it('draws the letters, not the band, when drawing for the screen', () => {
      const ring = new ArcTextObject(drawing());
      const { ctx, calls } = fakeContext();
      ring._render(ctx);
      expect(calls.filter(([name]) => name === 'fillText')).toHaveLength(3);
      expect(calls.some(([name]) => name === 'stroke')).toBe(false);
    });
    it('reaches past both ends of the text and keeps a margin of at least 30 screen px at any zoom', () => {
      const ring = new ArcTextObject(drawing());
      const first = ring.ringLayout.letters[0];
      const last = ring.ringLayout.letters[2];
      const a = (l: { x: number; y: number }) => Math.atan2(l.y - 200, l.x - 250);
      const band = ring.hitBand(1);
      expect(band.start).toBeLessThan(a(first));
      expect(band.end).toBeGreaterThan(a(last));
      expect(band.full).toBe(false);
      expect(ring.hitBand(0.25).width).toBeGreaterThan(band.width);          // zoomed out: a wider margin in canvas px
    });
    it('never reaches past the object\'s own box, where Fabric does not look, however far out the screen is zoomed', () => {
      for (const fontSize of [20, 60, 120]) {
        const ring = new ArcTextObject(drawing({ fontSize }));
        for (const zoom of [0.05, 0.25, 1, 3]) {
          const band = ring.hitBand(zoom);
          expect(band.radius + band.width / 2).toBeLessThanOrEqual(ring.ringLayout.radiusPx + 4 * fontSize);
        }
      }
    });
    it('closes the band when the letters go all the way round, and runs it the other way for a bottom ring', () => {
      expect(new ArcTextObject(drawing({ text: 'ABCDEFGHIJ', radius: 4 })).hitBand(1).full).toBe(true);
      expect(new ArcTextObject(drawing({ reading: 'ccw', centerAngle: 180 })).hitBand(1)).toMatchObject({ anticlockwise: true, full: false });
    });
  });

  it('draws its selection as a dashed arc along the letters with a dot at each end', () => {
    const ring = new ArcTextObject(drawing());
    const calls: string[] = [];
    const ctx = new Proxy({}, { get: (_t, key) => () => { calls.push(String(key)); }, set: () => true }) as unknown as CanvasRenderingContext2D;
    ring.drawBorders(ctx, { scaleX: 2, scaleY: 2 } as never, {} as never);
    expect(calls.filter(c => c === 'arc')).toHaveLength(3);   // the line, then a dot at each end
    expect(calls).toContain('setLineDash');
  });

  it('draws each letter on its own, turned about its place on the circle', () => {
    const ring = new ArcTextObject(drawing({ text: 'A B' }));
    const { ctx, calls } = fakeContext();
    ring._render(ctx);
    const drawn = calls.filter(c => c[0] === 'fillText').map(c => c[1]);
    expect(drawn).toEqual(['A', 'B']);                       // the space is spaced, never drawn
    expect(calls.filter(c => c[0] === 'rotate')).toHaveLength(2);
    const [first, last] = ring.ringLayout.letters.filter(l => l.cluster.trim());
    expect(first.theta).toBeLessThan(0);                    // a top arc starts left of the top
    expect(last.theta).toBeGreaterThan(0);
  });

  it('lays itself out again for a changed spec', () => {
    const ring = new ArcTextObject(drawing());
    const before = ring.ringLayout.radiusPx;
    ring.setDrawing(drawing({ radius: 20 }));
    expect(ring.ringLayout.radiusPx).toBe(before / 2);
    expect(ring.dirty).toBe(true);
  });
});
