import React from 'react';
import { act, render } from '@testing-library/react';
import { FabricImage, type Canvas, type FabricObject } from 'fabric';
import { FabricEditor } from '../FabricEditor';
import type { CanvasItem, Overlay } from '../types';
import { centerCanvasViewport } from '@/lib/fabric-utils';

/**
 * The canvas editor itself under Jest: the real FabricEditor and the real
 * Fabric, on a canvas that draws nothing, with every press, move and release
 * sent as the DOM events Fabric listens for.
 *
 * What it pins (2026-12-05): the editor re-applies the saved design to the
 * canvas whenever its state changes, and that happens in the middle of a
 * gesture too (the first move switches the "being moved" look on; the preview
 * refresh follows every change by 80 ms). The saved place is the one from
 * before the gesture, so the object jumped back from under the pointer. A
 * hand that kept moving never saw it; a hand that moved and then held still
 * let go of an object that was back where it started, and the move was gone.
 */

jest.mock('@/lib/fabric-utils', () => {
  const actual = jest.requireActual('@/lib/fabric-utils');
  // The editor hands its Fabric canvas to this helper, which is how the test gets hold of it.
  return { ...actual, centerCanvasViewport: jest.fn(actual.centerCanvasViewport) };
});

// A 4x6 in print at 300 dpi and a 12 MP portrait photo, which covers it at 0.45.
const CANVAS = { width: 1200, height: 1800, widthMm: 101.6 };
const PHOTO = { width: 3000, height: 4000 };
const FULL_PAGE = { name: 'test_print', canvas: CANVAS, frames: [{ x: 0, y: 0, width: 1, height: 1 }] };
const WITH_BLEED = { name: 'test_bleed', canvas: CANVAS, frames: [{ x: 0.1, y: 0.1, width: 0.8, height: 0.8, bleedMm: 3 }] };

const photoFrame = (offset = { x: 0, y: 0 }) => ({
  id: 1, originalFile: null, url: 'blob:photo', offset, scale: 1, rotation: 0, fitMode: 'cover' as const,
});
const card = (overlays: Overlay[] = []): CanvasItem => ({
  id: 1, frames: [photoFrame()], overlays, bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
});
const RED_BOX: Overlay = {
  type: 'shape', id: 'box', shapeType: 'rect', x: 30, y: 30, width: 20, height: 10,
  rotation: 0, fill: '#ff0000', stroke: '#000000', strokeWidth: 0, opacity: 1,
};

const getFileUrl = () => 'blob:photo';
const noSelection = () => {};

/** Holds the card as CanvasEditorModal does: what the canvas reports becomes the saved design. */
let saveCard: React.Dispatch<React.SetStateAction<CanvasItem>> = () => {};
let reported: CanvasItem[] = [];
function Editor({ first, layout }: { first: CanvasItem; layout: unknown }) {
  const [current, setCurrent] = React.useState(first);
  React.useEffect(() => { saveCard = setCurrent; }, []);
  const onChange = React.useCallback((next: CanvasItem) => { reported.push(next); setCurrent(next); }, []);
  return (
    <FabricEditor editingCanvas={current} layout={layout} viewZoom={1} selectedLayer={null}
      onCanvasChange={onChange} onLayerSelect={noSelection} getFileUrl={getFileUrl} />
  );
}

const realContext = HTMLCanvasElement.prototype.getContext;
const realResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  // A 2D context that accepts every call and draws nothing.
  const blankContext = () => new Proxy({} as Record<string | symbol, unknown>, {
    get: (seen, key) => (key in seen ? seen[key] : key === 'measureText' ? () => ({ width: 0 }) : () => undefined),
    set: (seen, key, value) => { seen[key] = value; return true; },
  });
  HTMLCanvasElement.prototype.getContext = (() => blankContext()) as unknown as typeof realContext;
  // The editor builds nothing until it knows the size of the box it sits in.
  globalThis.ResizeObserver = class {
    constructor(private readonly report: (entries: unknown[]) => void) {}
    observe() { this.report([{ contentRect: { width: 800, height: 1000 } }]); }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  jest.spyOn(FabricImage, 'fromURL').mockImplementation(async () => {
    const el = document.createElement('img');
    el.width = PHOTO.width;
    el.height = PHOTO.height;
    return new FabricImage(el);
  });
  for (const quiet of ['log', 'group', 'groupCollapsed', 'groupEnd'] as const) {
    jest.spyOn(console, quiet).mockImplementation(() => {});
  }
});

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = realContext;
  globalThis.ResizeObserver = realResizeObserver;
  jest.restoreAllMocks();
});

beforeEach(() => {
  reported = [];
  (centerCanvasViewport as jest.Mock).mockClear();
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

async function openEditor(first: CanvasItem, layout: unknown = FULL_PAGE) {
  render(<Editor first={first} layout={layout} />);
  await settle();
  const fc = (centerCanvasViewport as jest.Mock).mock.calls[0]?.[0] as Canvas;
  const find = (kind: string) => fc.getObjects().find(o => o.__fabricEditor === kind) as FabricObject;
  /** Where a point of the print is on screen. */
  const onScreen = (x: number, y: number) => {
    const v = fc.viewportTransform;
    return { x: x * v[0] + v[4], y: y * v[3] + v[5] };
  };
  const mouse = (type: string, at: { x: number; y: number }, on: EventTarget) => act(async () => {
    on.dispatchEvent(new MouseEvent(type, { clientX: at.x, clientY: at.y, button: 0, bubbles: true, cancelable: true }));
  });
  /** One finger, as the touch events Fabric listens for. `still` says whether the finger is still down afterwards. */
  const finger = (type: string, at: { x: number; y: number }, on: EventTarget, still: boolean) => act(async () => {
    const point = { identifier: 7, clientX: at.x, clientY: at.y, pageX: at.x, pageY: at.y };
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { touches: { value: still ? [point] : [] }, changedTouches: { value: [point] } });
    on.dispatchEvent(event);
  });
  return {
    fc, find, onScreen, zoom: fc.getZoom(),
    press: (at: { x: number; y: number }) => mouse('mousedown', at, fc.upperCanvasEl),
    move: (at: { x: number; y: number }) => mouse('mousemove', at, document),
    release: (at: { x: number; y: number }) => mouse('mouseup', at, document),
    touch: (at: { x: number; y: number }) => finger('touchstart', at, fc.upperCanvasEl, true),
    slide: (at: { x: number; y: number }) => finger('touchmove', at, document, true),
    lift: (at: { x: number; y: number }) => finger('touchend', at, document, false),
    /** The phone takes the touch for itself: no touchend follows. */
    touchTaken: (at: { x: number; y: number }) => finger('touchcancel', at, fc.upperCanvasEl, false),
  };
}

const by = (at: { x: number; y: number }, dx: number, dy: number) => ({ x: at.x + dx, y: at.y + dy });

describe('an object moved and then held still keeps its move', () => {
  it('a photo: one quick move, a pause, the release', async () => {
    const { find, onScreen, zoom, press, move, release } = await openEditor(card());
    const photo = find('frame');
    expect([photo.left, photo.top]).toEqual([600, 900]);

    const start = onScreen(600, 900);
    await press(start);
    await move(by(start, 60, 40));
    // The editor has re-drawn for "being moved" by now. The photo is still under the pointer.
    expect(photo.left).toBeCloseTo(600 + 60 / zoom, 3);
    expect(photo.top).toBeCloseTo(900 + 40 / zoom, 3);

    await release(by(start, 60, 40));
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].offset.x).toBeCloseTo(60 / zoom, 3);
    expect(reported[0].frames[0].offset.y).toBeCloseTo(40 / zoom, 3);
    expect(photo.left).toBeCloseTo(600 + 60 / zoom, 3);

    // Let go of, it follows the saved design again (an undo, the sidebar).
    await act(async () => { saveCard(c => ({ ...c, frames: [photoFrame()] })); });
    expect([photo.left, photo.top]).toEqual([600, 900]);
  });

  it('a photo: the preview refresh that follows every change arrives while it is held', async () => {
    const { find, onScreen, zoom, press, move, release } = await openEditor(card());
    const photo = find('frame');
    const start = onScreen(600, 900);
    await press(start);
    await move(by(start, -80, 30));
    // CanvasEditorModal stores a new preview 80 ms after a change: a new card, the same design.
    await act(async () => { saveCard(c => ({ ...c, dataUrl: 'data:image/png;base64,AAAA' })); });
    expect(photo.left).toBeCloseTo(600 - 80 / zoom, 3);
    expect(photo.top).toBeCloseTo(900 + 30 / zoom, 3);

    await release(by(start, -80, 30));
    expect(reported.at(-1)!.frames[0].offset.x).toBeCloseTo(-80 / zoom, 3);
    expect(reported.at(-1)!.frames[0].offset.y).toBeCloseTo(30 / zoom, 3);
  });

  it('a photo made bigger by a corner handle', async () => {
    const { find, press, move, release } = await openEditor(card());
    const photo = find('frame');
    const corner = { x: photo.oCoords.br.x, y: photo.oCoords.br.y };
    await press(corner);
    await move(by(corner, 30, 40));
    const grown = photo.scaleX;
    expect(grown).toBeGreaterThan(0.45 * 1.02);

    await release(by(corner, 30, 40));
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].scale).toBeCloseTo(grown / 0.45, 3);
    expect(photo.scaleX).toBeCloseTo(grown, 3);
  });

  it('a photo turned by its handle', async () => {
    const { find, press, move, release } = await openEditor(card());
    const photo = find('frame');
    const handle = { x: photo.oCoords.mtr.x, y: photo.oCoords.mtr.y };
    await press(handle);
    await move(by(handle, 80, 0));
    const turned = photo.angle;
    expect(turned).toBeGreaterThan(3);

    await release(by(handle, 80, 0));
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].rotation).toBe(Math.round(turned));
    expect(photo.angle).toBeCloseTo(Math.round(turned), 6);
  });

  it('a photo moved with a finger: one step, a pause, lifted', async () => {
    const { find, onScreen, zoom, touch, slide, lift } = await openEditor(card());
    const photo = find('frame');
    const start = onScreen(600, 900);
    await touch(start);
    await slide(by(start, 60, 40));
    expect(photo.left).toBeCloseTo(600 + 60 / zoom, 3);
    expect(photo.top).toBeCloseTo(900 + 40 / zoom, 3);

    await lift(by(start, 60, 40));
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].offset.x).toBeCloseTo(60 / zoom, 3);
    expect(reported[0].frames[0].offset.y).toBeCloseTo(40 / zoom, 3);
  });

  it('a shape', async () => {
    const { find, onScreen, zoom, press, move, release } = await openEditor(card([RED_BOX]));
    const box = find('shape');
    expect([box.left, box.top]).toEqual([360, 540]);

    const start = onScreen(480, 630);
    await press(start);
    await move(by(start, 50, 30));
    expect(box.left).toBeCloseTo(360 + 50 / zoom, 3);
    expect(box.top).toBeCloseTo(540 + 30 / zoom, 3);

    await release(by(start, 50, 30));
    const saved = reported.at(-1)!.overlays[0];
    expect(saved.x).toBeCloseTo(((360 + 50 / zoom) / 1200) * 100, 1);
    expect(saved.y).toBeCloseTo(((540 + 30 / zoom) / 1800) * 100, 1);
  });
});

describe('what the saved design still decides', () => {
  it('a photo nobody is holding moves when the design changes (alignment, the zoom slider, undo)', async () => {
    const { find } = await openEditor(card());
    const photo = find('frame');
    await act(async () => { saveCard(c => ({ ...c, frames: [{ ...photoFrame({ x: 100, y: -50 }), scale: 1.5 }] })); });
    expect([photo.left, photo.top]).toEqual([700, 850]);
    expect(photo.scaleX).toBeCloseTo(0.45 * 1.5, 6);
  });

  it('a press that has not moved the photo yet does not hold it', async () => {
    const { find, onScreen, press, release } = await openEditor(card());
    const photo = find('frame');
    const start = onScreen(600, 900);
    await press(start);
    await act(async () => { saveCard(c => ({ ...c, frames: [photoFrame({ x: 100, y: 0 })] })); });
    expect(photo.left).toBe(700);
    await release(start);
    expect(reported).toHaveLength(0);
  });

  it('the photo that is not being moved, while a shape is', async () => {
    const { find, onScreen, press, move, release } = await openEditor(card([RED_BOX]));
    const photo = find('frame');
    const start = onScreen(480, 630);
    await press(start);
    await move(by(start, 50, 30));
    await act(async () => { saveCard(c => ({ ...c, frames: [photoFrame({ x: 100, y: 0 })] })); });
    expect(photo.left).toBe(700);
    await release(by(start, 50, 30));
  });
});

// Fabric ends a gesture only on mouseup or touchend. One the browser takes away
// sends neither, and the object would stay held: deaf to the sidebar, and saved
// in its stale place, over whatever was changed meanwhile, at the next release anywhere.
describe('a gesture the browser takes away counts as the release', () => {
  const zoomedFromTheSidebar = () => act(async () => {
    saveCard(c => ({ ...c, frames: [{ ...c.frames[0], scale: 1.5 }] }));
  });

  it('a touch the phone takes for itself (a call, the app switcher)', async () => {
    const { find, onScreen, zoom, touch, slide, touchTaken, lift } = await openEditor(card());
    const photo = find('frame');
    const start = onScreen(600, 900);
    await touch(start);
    await slide(by(start, 60, 40));

    await touchTaken(by(start, 60, 40));
    // The move so far is saved,
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].offset.x).toBeCloseTo(60 / zoom, 3);
    // and the photo is let go of: the sidebar reaches it again.
    await zoomedFromTheSidebar();
    expect(photo.scaleX).toBeCloseTo(0.45 * 1.5, 6);

    // The next tap anywhere ends in a touchend, which Fabric still listens for: it saves nothing over that.
    await lift({ x: 5, y: 5 });
    expect(reported).toHaveLength(1);
    expect(photo.scaleX).toBeCloseTo(0.45 * 1.5, 6);
  });

  it('another window coming to the front while the mouse is down', async () => {
    const { fc, find, onScreen, zoom, press, move, release } = await openEditor(card(), WITH_BLEED);
    const strip = fc.getObjects().find(o => o.__bleedLayer && o.__bleedStrip)!;
    const photo = find('frame');
    const start = onScreen(photo.left, photo.top);
    await press(start);
    await move(by(start, 40, 40));
    expect(strip.opacity).toBe(0.8);

    await act(async () => { window.dispatchEvent(new Event('blur')); });
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].offset.x).toBeCloseTo(40 / zoom, 3);
    expect(strip.opacity).toBe(0.3);
    await zoomedFromTheSidebar();
    const zoomed = photo.scaleX;
    expect(zoomed).toBeGreaterThan(0);

    // The button comes up later, back in this window.
    await release(by(start, 40, 40));
    expect(reported).toHaveLength(1);
    expect(photo.scaleX).toBe(zoomed);
  });

  it('a pointer the browser cancels', async () => {
    const { fc, find, onScreen, zoom, press, move } = await openEditor(card());
    const photo = find('frame');
    const start = onScreen(600, 900);
    await press(start);
    await move(by(start, -50, 20));

    await act(async () => { fc.upperCanvasEl.dispatchEvent(new Event('pointercancel', { bubbles: true })); });
    expect(reported).toHaveLength(1);
    expect(reported[0].frames[0].offset.x).toBeCloseTo(-50 / zoom, 3);
    await zoomedFromTheSidebar();
    expect(photo.scaleX).toBeCloseTo(0.45 * 1.5, 6);
  });

  it('with nothing held, it changes nothing', async () => {
    const { find } = await openEditor(card());
    const photo = find('frame');
    await act(async () => { window.dispatchEvent(new Event('blur')); });
    expect(reported).toHaveLength(0);
    expect([photo.left, photo.top]).toEqual([600, 900]);
  });
});

describe('the bleed strip while a photo is moved', () => {
  it('turns rose with its dashed line, and fades again at the release', async () => {
    const { fc, find, onScreen, press, move, release } = await openEditor(card(), WITH_BLEED);
    const strip = fc.getObjects().find(o => o.__bleedLayer && o.__bleedStrip)!;
    const line = fc.getObjects().find(o => o.__bleedLayer && !o.__bleedStrip)!;
    expect([strip.opacity, strip.fill, line.visible]).toEqual([0.3, '#ffffff', false]);

    const photo = find('frame');
    const start = onScreen(photo.left, photo.top);
    await press(start);
    await move(by(start, 40, 40));
    expect([strip.opacity, strip.fill, line.visible]).toEqual([0.8, 'rgba(244, 63, 94, 0.45)', true]);

    await release(by(start, 40, 40));
    expect([strip.opacity, strip.fill, line.visible]).toEqual([0.3, '#ffffff', false]);
  });
});
