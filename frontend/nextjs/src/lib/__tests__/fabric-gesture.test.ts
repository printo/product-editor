import { ActiveSelection, Canvas, Rect } from 'fabric';
import { quietDiscard, quietSelect, transformTarget } from '../fabric-gesture';

// The helpers stand for Fabric calls its source marks @private
// (_setActiveObject, _discardActiveObject, _currentTransform). These cases
// pin what the editor relies on, so a Fabric upgrade that changes them fails here.
describe('Fabric\'s quiet selection calls', () => {
  const realGetContext = HTMLCanvasElement.prototype.getContext;
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, {
      get: (_t, k) => (k === 'measureText' ? () => ({ width: 0 }) : () => undefined),
    })) as unknown as typeof realGetContext;
  });
  afterAll(() => { HTMLCanvasElement.prototype.getContext = realGetContext; });

  const setup = () => {
    const fc = new Canvas(document.createElement('canvas'));
    const a = new Rect({ left: 10, top: 10, width: 20, height: 20 });
    const b = new Rect({ left: 100, top: 100, width: 20, height: 20 });
    fc.add(a, b);
    const events: string[] = [];
    for (const name of ['selection:created', 'selection:updated', 'selection:cleared'] as const) {
      fc.on(name, () => events.push(name));
    }
    return { fc, a, b, events };
  };

  it('selects and lets go without firing a selection event', () => {
    const { fc, a, events } = setup();
    quietSelect(fc, a);
    expect(fc.getActiveObject()).toBe(a);
    quietDiscard(fc);
    expect(fc.getActiveObject()).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('a group let go of puts its members back where they stand on the page', () => {
    const { fc, a, b } = setup();
    const [aBefore, bBefore] = [a.getBoundingRect().left, b.getBoundingRect().left];
    const group = new ActiveSelection([a, b], { canvas: fc });
    quietSelect(fc, group);
    group.set({ left: group.left + 30 });
    quietDiscard(fc);
    expect(a.group).toBeUndefined();
    expect(a.getBoundingRect().left).toBeCloseTo(aBefore + 30, 6);
    expect(b.getBoundingRect().left).toBeCloseTo(bBefore + 30, 6);
  });

  it('says nothing is held when no gesture is in progress', () => {
    const { fc } = setup();
    expect(transformTarget(fc)).toBeNull();
  });

  it('names the object a press has taken hold of, until it is let go', () => {
    const { fc, a } = setup();
    const mouse = (type: string, x: number, y: number, on: EventTarget) =>
      on.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }));
    mouse('mousedown', 10, 10, fc.upperCanvasEl);
    expect(transformTarget(fc)).toBe(a);
    mouse('mousemove', 30, 10, document);
    expect(transformTarget(fc)).toBe(a);
    mouse('mouseup', 30, 10, document);
    expect(transformTarget(fc)).toBeNull();
  });
});

// ArcTextObject draws a solid hit band when Fabric asks what is under a click, found by comparing the
// context it is given with the canvas's `pixelFindContext`. If a Fabric upgrade renames or stops using it,
// a ring goes back to selecting only on the few pixels of its letters.
describe('Fabric\'s pixel check for a click', () => {
  it('renders the object onto the canvas\'s own pixelFindContext', () => {
    const realGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, {
      get: (_t, k) => {
        if (k === 'measureText') return () => ({ width: 0 });
        if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4096) });
        return () => undefined;
      },
    })) as unknown as typeof realGetContext;
    try {
      const canvas = new Canvas(document.createElement('canvas'), { width: 100, height: 100 });
      const rect = new Rect({ width: 10, height: 10, perPixelTargetFind: true });
      canvas.add(rect);
      const seen: unknown[] = [];
      rect.render = ((ctx: unknown) => { seen.push(ctx); }) as typeof rect.render;
      canvas.isTargetTransparent(rect, 5, 5);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe((canvas as unknown as { pixelFindContext: unknown }).pixelFindContext);
      canvas.dispose();
    } finally {
      HTMLCanvasElement.prototype.getContext = realGetContext;
    }
  });
});
