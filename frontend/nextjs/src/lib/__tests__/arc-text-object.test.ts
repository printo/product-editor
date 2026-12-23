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
    expect(ring.width).toBeCloseTo(2 * (200 + 1.4 * 20), 6);
    expect(ring.width).toBe(ring.height);
  });

  it('is moved and nothing else: no handles, no scaling, no turning, a click only on a letter', () => {
    const ring = new ArcTextObject(drawing());
    expect([ring.hasControls, ring.hasBorders, ring.lockScalingX, ring.lockScalingY, ring.lockRotation, ring.perPixelTargetFind])
      .toEqual([false, true, true, true, true, true]);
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
