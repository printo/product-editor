import React from 'react';
import { act, render } from '@testing-library/react';
import { ActiveSelection, FabricImage, type Canvas, type FabricObject } from 'fabric';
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

const BLUE_BOX: Overlay = { ...RED_BOX, id: 'box2', x: 60, y: 60, fill: '#0000ff' };
// A template's full-page artwork: an image over the whole page, under the customer's own items.
const ARTWORK: Overlay = {
  type: 'image', id: 'art', source: 'clipart', src: '/api/templates/assets/sticker_abc.png', label: 'Artwork',
  x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1,
};

const getFileUrl = () => 'blob:photo';
const noSelection = () => {};

/** Holds the card as CanvasEditorModal does: what the canvas reports becomes the saved design. */
let saveCard: React.Dispatch<React.SetStateAction<CanvasItem>> = () => {};
let reported: CanvasItem[] = [];
/** The design as the editor's parent holds it now. */
let design: CanvasItem;
/** Which items the canvas said are selected together, each time it said so, and what it refused. */
let groups: Array<Array<string | number>> = [];
let refusals: string[] = [];
/** The sidebar lets go of the group (a Layers row picked, an item added). */
let letGoOfGroup: () => void = () => {};
function Editor({ first, layout }: { first: CanvasItem; layout: unknown }) {
  const [current, setCurrent] = React.useState(first);
  // Held as CanvasEditorModal holds it: by id, and handed back to the canvas.
  const [groupIds, setGroupIds] = React.useState<Array<string | number>>([]);
  React.useEffect(() => { saveCard = setCurrent; letGoOfGroup = () => setGroupIds([]); }, []);
  const onGroup = React.useCallback((ids: Array<string | number>) => {
    groups.push(ids);
    setGroupIds(prev => (prev.join('|') === ids.join('|') ? prev : ids));
  }, []);
  const onRefused = React.useCallback((what: string) => { refusals.push(what); }, []);
  const onChange = React.useCallback((next: CanvasItem) => { reported.push(next); setCurrent(next); }, []);
  // A pinch goes into the design the way the Zoom slider does (CanvasEditorModal's handleUpdateTransform).
  const onPinch = React.useCallback((idx: number, to: { scale: number; x: number; y: number }) => {
    setCurrent(c => ({ ...c, frames: c.frames.map((f, i) => (i === idx ? { ...f, scale: to.scale, offset: { x: to.x, y: to.y } } : f)) }));
  }, []);
  React.useEffect(() => { design = current; });
  return (
    <FabricEditor editingCanvas={current} layout={layout} viewZoom={1} selectedLayer={null}
      onCanvasChange={onChange} onLayerSelect={noSelection} getFileUrl={getFileUrl} onPinchTransform={onPinch}
      selectedGroup={groupIds} onGroupSelect={onGroup} onGroupRefused={onRefused} />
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
  groups = [];
  refusals = [];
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
  const mouse = (type: string, at: { x: number; y: number }, on: EventTarget, shiftKey = false) => act(async () => {
    on.dispatchEvent(new MouseEvent(type, { clientX: at.x, clientY: at.y, button: 0, bubbles: true, cancelable: true, shiftKey }));
  });
  /** One finger, as the touch events Fabric listens for. `still` says whether the finger is still down afterwards. */
  const finger = (type: string, at: { x: number; y: number }, on: EventTarget, still: boolean) => act(async () => {
    const point = { identifier: 7, clientX: at.x, clientY: at.y, pageX: at.x, pageY: at.y };
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { touches: { value: still ? [point] : [] }, changedTouches: { value: [point] } });
    on.dispatchEvent(event);
  });
  type At = { x: number; y: number };
  /** One finger of two, as the pointer event the editor's own pinch handling listens for. */
  const sendPointer = (type: string, id: number, at: At) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerId: { value: id }, clientX: { value: at.x }, clientY: { value: at.y } });
    fc.upperCanvasEl.dispatchEvent(event);
  };
  /** The touch event the same fingers send to Fabric: `down` are the fingers on the glass, `changed` the ones this event is about. */
  const sendFingers = (type: string, down: Array<At & { id: number }>, changed: Array<At & { id: number }>, on: EventTarget) => {
    const point = (f: At & { id: number }) => ({ identifier: f.id, clientX: f.x, clientY: f.y, pageX: f.x, pageY: f.y });
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { touches: { value: down.map(point) }, changedTouches: { value: changed.map(point) } });
    on.dispatchEvent(event);
  };
  const pointer = (type: string, id: number, at: At) => act(async () => { sendPointer(type, id, at); });
  const fingers = (type: string, down: Array<At & { id: number }>, changed: Array<At & { id: number }>, on: EventTarget) =>
    act(async () => { sendFingers(type, down, changed, on); });
  /** Several events with no frame drawn and nothing rendered between them, as a busy phone delivers them. */
  const burst = (send: (pointer: typeof sendPointer, fingers: typeof sendFingers) => void) =>
    act(async () => { send(sendPointer, sendFingers); });
  return {
    fc, find, onScreen, zoom: fc.getZoom(), pointer, fingers, burst,
    press: (at: { x: number; y: number }, held: { shift?: boolean } = {}) => mouse('mousedown', at, fc.upperCanvasEl, held.shift),
    move: (at: { x: number; y: number }, held: { shift?: boolean } = {}) => mouse('mousemove', at, document, held.shift),
    release: (at: { x: number; y: number }, held: { shift?: boolean } = {}) => mouse('mouseup', at, document, held.shift),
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

// Fabric follows one finger only, so a pinch is the editor's own: two pointers change the
// design, as the Zoom slider does, and the canvas follows the design. Two fingers that land
// in the same instant reach Fabric as one touch as well, which starts a drag of its own; the
// photo is then "in the hand" by Fabric's account while the pinch is what the customer is doing.
// That drag is ended as soon as the pinch is on: left running it pulled the photo towards one
// finger, and its place was saved over the pinch's when the fingers lifted (seen on a real
// iPhone, 2026-12-05: the photo jumped by a seventh of its height at the end of a pinch).
describe('a two-finger pinch still sizes the photo', () => {
  const A = 1, B = 2;

  it('when both fingers land at the same instant', async () => {
    const { fc, find, onScreen, pointer, fingers } = await openEditor(card());
    const photo = find('frame');
    const mid = onScreen(600, 900);
    const a0 = { id: A, ...by(mid, -30, 0) }, b0 = { id: B, ...by(mid, 30, 0) };
    // A browser sends each finger's pointer event before the touch event that carries them both.
    await pointer('pointerdown', A, a0);
    await pointer('pointerdown', B, b0);
    await fingers('touchstart', [a0, b0], [a0, b0], fc.upperCanvasEl);
    // Fabric took the touch for a drag with the first finger. The pinch owns the photo: no drag runs beside it.
    expect(fc._currentTransform).toBeFalsy();

    for (const step of [10, 20, 30]) {
      const a = { id: A, ...by(mid, -30 - step, 0) }, b = { id: B, ...by(mid, 30 + step, 0) };
      await pointer('pointermove', A, a);
      await pointer('pointermove', B, b);
      await fingers('touchmove', [a, b], [a, b], document);
      // The fingers move apart evenly, so the photo grows where it stands and is not pulled towards one of them.
      expect([photo.left, photo.top]).toEqual([600, 900]);
      await settle();
    }
    // The fingers are twice as far apart: the photo is twice the size, on the canvas and in the design.
    expect(design.frames[0].scale).toBeCloseTo(2, 3);
    expect(photo.scaleX).toBeCloseTo(0.45 * 2, 3);

    const a1 = { id: A, ...by(mid, -60, 0) }, b1 = { id: B, ...by(mid, 60, 0) };
    await pointer('pointerup', A, a1);
    await pointer('pointerup', B, b1);
    await fingers('touchend', [], [a1, b1], document);
    await settle();
    expect(design.frames[0].scale).toBeCloseTo(2, 3);
    expect(photo.scaleX).toBeCloseTo(0.45 * 2, 3);
    // Nothing but the pinch placed it: no drag was saved over the pinch at the lift, and it did not jump.
    expect(reported).toHaveLength(0);
    expect(design.frames[0].offset).toEqual({ x: 0, y: 0 });
    expect([photo.left, photo.top]).toEqual([600, 900]);
  });

  it('when the fingers lift before the page has drawn a frame', async () => {
    const { fc, find, onScreen, burst } = await openEditor(card());
    const photo = find('frame');
    const mid = onScreen(600, 900);
    const a0 = { id: A, ...by(mid, -30, 0) }, b0 = { id: B, ...by(mid, 30, 0) };
    const a1 = { id: A, ...by(mid, -60, 0) }, b1 = { id: B, ...by(mid, 60, 0) };
    // A quick pinch on a busy phone: every event arrives before one frame is drawn.
    await burst((pointer, fingers) => {
      pointer('pointerdown', A, a0);
      pointer('pointerdown', B, b0);
      fingers('touchstart', [a0, b0], [a0, b0], fc.upperCanvasEl);
      pointer('pointermove', A, a1);
      pointer('pointermove', B, b1);
      fingers('touchmove', [a1, b1], [a1, b1], document);
      pointer('pointerup', A, a1);
      pointer('pointerup', B, b1);
      fingers('touchend', [], [a1, b1], document);
    });
    await settle();
    expect(design.frames[0].scale).toBeCloseTo(2, 3);
    expect(design.frames[0].offset).toEqual({ x: 0, y: 0 });
    expect(photo.scaleX).toBeCloseTo(0.45 * 2, 3);
    expect([photo.left, photo.top]).toEqual([600, 900]);
    expect(reported).toHaveLength(0);
  });

  it('the finger that stays down after a pinch does not drag the photo', async () => {
    const { fc, find, onScreen, pointer, fingers } = await openEditor(card());
    const photo = find('frame');
    const mid = onScreen(600, 900);
    const a0 = { id: A, ...by(mid, -30, 0) }, b0 = { id: B, ...by(mid, 30, 0) };
    await pointer('pointerdown', A, a0);
    await pointer('pointerdown', B, b0);
    await fingers('touchstart', [a0, b0], [a0, b0], fc.upperCanvasEl);
    const a1 = { id: A, ...by(mid, -60, 0) }, b1 = { id: B, ...by(mid, 60, 0) };
    await pointer('pointermove', A, a1);
    await pointer('pointermove', B, b1);
    await fingers('touchmove', [a1, b1], [a1, b1], document);
    await settle();
    expect(photo.scaleX).toBeCloseTo(0.45 * 2, 3);

    // The second finger lifts; the first lingers and slides before it lifts too.
    await pointer('pointerup', B, b1);
    await fingers('touchend', [a1], [b1], document);
    const a2 = { id: A, ...by(mid, -20, 40) };
    await pointer('pointermove', A, a2);
    await fingers('touchmove', [a2], [a2], document);
    await settle();
    expect([photo.left, photo.top]).toEqual([600, 900]);

    await pointer('pointerup', A, a2);
    await fingers('touchend', [], [a2], document);
    await settle();
    expect(reported).toHaveLength(0);
    expect(design.frames[0].scale).toBeCloseTo(2, 3);
    expect(design.frames[0].offset).toEqual({ x: 0, y: 0 });
    expect([photo.left, photo.top]).toEqual([600, 900]);
  });

  it('when one finger lands, moves the photo a little, and the second joins', async () => {
    const { fc, find, onScreen, pointer, fingers } = await openEditor(card());
    const photo = find('frame');
    const mid = onScreen(600, 900);
    const a0 = { id: A, ...by(mid, -30, 0) }, b0 = { id: B, ...by(mid, 30, 0) };
    await pointer('pointerdown', A, a0);
    await fingers('touchstart', [a0], [a0], fc.upperCanvasEl);
    const a1 = { id: A, ...by(mid, -40, 0) };
    await pointer('pointermove', A, a1);
    await fingers('touchmove', [a1], [a1], document);
    await pointer('pointerdown', B, b0);
    await fingers('touchstart', [a1, b0], [b0], fc.upperCanvasEl);
    await settle();
    const before = design.frames[0].scale;

    for (const step of [10, 20, 30]) {
      const a = { id: A, ...by(mid, -40 - step, 0) }, b = { id: B, ...by(mid, 30 + step, 0) };
      await pointer('pointermove', A, a);
      await pointer('pointermove', B, b);
      await fingers('touchmove', [a, b], [a, b], document);
      await settle();
    }
    const grown = design.frames[0].scale;
    expect(grown).toBeGreaterThan(before * 1.5);
    expect(photo.scaleX).toBeCloseTo(0.45 * grown, 3);

    const a2 = { id: A, ...by(mid, -70, 0) }, b2 = { id: B, ...by(mid, 60, 0) };
    await pointer('pointerup', A, a2);
    await pointer('pointerup', B, b2);
    await fingers('touchend', [], [a2, b2], document);
    await settle();
    expect(design.frames[0].scale).toBeCloseTo(grown, 3);
    expect(photo.scaleX).toBeCloseTo(0.45 * grown, 3);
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

// Several items selected together (Shift + click, Shift + drag a box) are moved,
// lined up and deleted as one, never resized or turned (group-selection.ts).
// Until 2026-12-05 the canvas let a customer select them and then knew nothing
// about it: at the first move the items jumped off the page, and the release
// saved nothing.
describe('several items selected together', () => {
  const RED_MIDDLE = { x: 480, y: 630 };
  const BLUE_MIDDLE = { x: 840, y: 1170 };
  /** Where an item is on the page, whether or not a group holds it. */
  const placeOf = (o: FabricObject) => {
    const { left, top } = o.getBoundingRect();
    return { left, top };
  };

  async function withTwoSelected(overlays: Overlay[] = [RED_BOX, BLUE_BOX]) {
    const editor = await openEditor(card(overlays));
    const { fc, onScreen, press, release } = editor;
    const boxes = fc.getObjects().filter(o => o.__fabricEditor === 'shape');
    const red = boxes.find(o => o.fill === '#ff0000')!;
    const blue = boxes.find(o => o.fill === '#0000ff')!;
    await press(onScreen(RED_MIDDLE.x, RED_MIDDLE.y));
    await release(onScreen(RED_MIDDLE.x, RED_MIDDLE.y));
    await press(onScreen(BLUE_MIDDLE.x, BLUE_MIDDLE.y), { shift: true });
    await release(onScreen(BLUE_MIDDLE.x, BLUE_MIDDLE.y), { shift: true });
    return { ...editor, red, blue };
  }
  const selectedTogether = (fc: Canvas) => {
    const active = fc.getActiveObject();
    return active instanceof ActiveSelection ? active.getObjects().map(o => o.fill) : null;
  };

  it('Shift + click selects two items together, with no handle to resize or turn them by', async () => {
    const { fc } = await withTwoSelected();
    expect(selectedTogether(fc)).toEqual(['#ff0000', '#0000ff']);
    const group = fc.getActiveObject()!;
    expect(group.hasControls).toBe(false);
    expect([group.lockRotation, group.lockScalingX, group.lockScalingY]).toEqual([true, true, true]);
    expect(groups.at(-1)).toEqual(['box', 'box2']);
  });

  it('the pair is moved, held still and let go: both keep the move and their arrangement', async () => {
    const { fc, red, blue, onScreen, zoom, press, move, release } = await withTwoSelected();
    const start = onScreen(RED_MIDDLE.x, RED_MIDDLE.y);
    await press(start);
    await move(by(start, 60, 40));
    // The editor has re-drawn for "being moved" by now. Both are still under the pointer.
    expect(placeOf(red).left).toBeCloseTo(360 + 60 / zoom, 3);
    expect(placeOf(red).top).toBeCloseTo(540 + 40 / zoom, 3);
    expect(placeOf(blue).left).toBeCloseTo(720 + 60 / zoom, 3);
    expect(placeOf(blue).top).toBeCloseTo(1080 + 40 / zoom, 3);
    // The preview refresh that follows every change by 80 ms arrives while they are held.
    await act(async () => { saveCard(c => ({ ...c, dataUrl: 'data:image/png;base64,AAAA' })); });
    expect(placeOf(red).left).toBeCloseTo(360 + 60 / zoom, 3);
    expect(placeOf(blue).top).toBeCloseTo(1080 + 40 / zoom, 3);

    await release(by(start, 60, 40));
    expect(reported).toHaveLength(1);
    const [savedRed, savedBlue] = reported[0].overlays;
    // The distance moved, in percent of the page, to a hundredth.
    const dx = Math.round(((60 / zoom) / 1200) * 10000) / 100;
    const dy = Math.round(((40 / zoom) / 1800) * 10000) / 100;
    expect(savedRed.x).toBeCloseTo(30 + dx, 6);
    expect(savedRed.y).toBeCloseTo(30 + dy, 6);
    expect(savedBlue.x - savedRed.x).toBeCloseTo(30, 10);
    expect(savedBlue.y - savedRed.y).toBeCloseTo(30, 10);
    // Nothing else about either item changed.
    expect(savedRed).toEqual({ ...RED_BOX, x: savedRed.x, y: savedRed.y });
    expect(savedBlue).toEqual({ ...BLUE_BOX, x: savedBlue.x, y: savedBlue.y });
    // They are still selected together, and stand where the saved design has them.
    expect(selectedTogether(fc)).toEqual(['#ff0000', '#0000ff']);
    expect(placeOf(red).left).toBeCloseTo((savedRed.x / 100) * 1200, 6);
    expect(placeOf(blue).top).toBeCloseTo((savedBlue.y / 100) * 1800, 6);
  });

  it('a Position button or an undo moves the items of a group nobody holds, and they stay selected together', async () => {
    const { fc, red, blue } = await withTwoSelected();
    await act(async () => {
      saveCard(c => ({ ...c, overlays: [{ ...c.overlays[0], x: 0, y: 30 }, { ...c.overlays[1], x: 30, y: 60 }] }));
    });
    expect(placeOf(red)).toEqual({ left: 0, top: 540 });
    expect(placeOf(blue)).toEqual({ left: 360, top: 1080 });
    expect(selectedTogether(fc)).toEqual(['#ff0000', '#0000ff']);
    expect(fc.getActiveObject()!.hasControls).toBe(false);
    // The next drag starts from there.
  });

  it('a second move right after the first starts from where the first ended', async () => {
    const { red, onScreen, zoom, press, move, release } = await withTwoSelected();
    const start = onScreen(RED_MIDDLE.x, RED_MIDDLE.y);
    await press(start);
    await move(by(start, 60, 0));
    await release(by(start, 60, 0));
    const after = by(start, 60, 0);
    await press(after);
    await move(by(after, 0, 50));
    await release(by(after, 0, 50));
    const saved = reported.at(-1)!.overlays[0];
    expect(saved.x).toBeCloseTo(30 + ((60 / zoom) / 1200) * 100, 0);
    expect(saved.y).toBeCloseTo(30 + ((50 / zoom) / 1800) * 100, 0);
    expect(placeOf(red).left).toBeCloseTo((saved.x / 100) * 1200, 6);
  });

  it('Shift + click on the main photo leaves it out, keeps what was selected, and says so', async () => {
    const { fc, onScreen, press, release } = await openEditor(card([RED_BOX]));
    await press(onScreen(RED_MIDDLE.x, RED_MIDDLE.y));
    await release(onScreen(RED_MIDDLE.x, RED_MIDDLE.y));
    const onPhoto = onScreen(600, 1500);
    await press(onPhoto, { shift: true });
    await release(onPhoto, { shift: true });
    expect(fc.getActiveObject()?.__fabricEditor).toBe('shape');
    expect(refusals).toEqual(['mainPhoto']);
  });

  it('Shift + click on the main photo leaves a group of two as it is', async () => {
    const { fc, onScreen, press, release } = await withTwoSelected();
    const onPhoto = onScreen(1100, 300);
    await press(onPhoto, { shift: true });
    await release(onPhoto, { shift: true });
    expect(selectedTogether(fc)).toEqual(['#ff0000', '#0000ff']);
    expect(refusals).toEqual(['mainPhoto']);
  });

  it('Shift + click on an item while the main photo is the selected one selects the item, without a word', async () => {
    const { fc, onScreen, press, release } = await openEditor(card([RED_BOX]));
    const onPhoto = onScreen(600, 1500);
    await press(onPhoto);
    await release(onPhoto);
    expect(fc.getActiveObject()?.__fabricEditor).toBe('frame');
    await press(onScreen(RED_MIDDLE.x, RED_MIDDLE.y), { shift: true });
    await release(onScreen(RED_MIDDLE.x, RED_MIDDLE.y), { shift: true });
    expect(fc.getActiveObject()?.__fabricEditor).toBe('shape');
    expect(refusals).toEqual([]);
  });

  it('a drag box takes the items and leaves out the main photo and a template’s artwork, without a word', async () => {
    const { fc, onScreen, press, move, release } = await openEditor(card([ARTWORK, RED_BOX, BLUE_BOX]));
    const from = by(onScreen(0, 0), -8, -8);
    const to = by(onScreen(1200, 1800), 8, 8);
    expect(from.x).toBeGreaterThan(0);
    await press(from, { shift: true });
    await move(to, { shift: true });
    await release(to, { shift: true });
    expect(selectedTogether(fc)?.sort()).toEqual(['#0000ff', '#ff0000']);
    expect(refusals).toEqual([]);
    expect(groups.at(-1)).toEqual(['box', 'box2']);
  });

  it('the sidebar lets go of the group: the canvas does too', async () => {
    const { fc } = await withTwoSelected();
    await act(async () => { letGoOfGroup(); });
    expect(fc.getActiveObject()).toBeUndefined();
  });

  it('an item added while two are selected together rebuilds the canvas and keeps them together', async () => {
    const { fc } = await withTwoSelected();
    await act(async () => {
      saveCard(c => ({ ...c, overlays: [...c.overlays, { ...RED_BOX, id: 'box3', x: 5, y: 80, fill: '#00ff00' }] }));
    });
    await settle();
    expect(selectedTogether(fc)).toEqual(['#ff0000', '#0000ff']);
    expect(fc.getActiveObject()!.hasControls).toBe(false);
  });

  it('one of the two deleted leaves nothing selected together', async () => {
    const { fc } = await withTwoSelected();
    await act(async () => { saveCard(c => ({ ...c, overlays: [c.overlays[0]] })); });
    await settle();
    expect(selectedTogether(fc)).toBeNull();
    expect(groups.at(-1)).toEqual([]);
  });
});

describe('a ring (curved text)', () => {
  const RING: Overlay = {
    type: 'arcText', id: 'ring', text: 'ACME STAMP', x: 50, y: 50, radius: 30, centerAngle: 0, reading: 'cw',
    letterSpacing: 0, fontSize: 40, fontFamily: 'Inter', color: '#000000',
  };

  // The test's canvas draws nothing, so Fabric's per-pixel hit test never finds a letter: switch it
  // off here to press on the ring. (The hit test itself is checked in a real browser.)
  const openWithRing = async (extra: Overlay[] = []) => {
    const opened = await openEditor(card([RING, ...extra]));
    const ring = opened.find('arcText') as FabricObject;
    ring.perPixelTargetFind = false;
    return { ...opened, ring };
  };

  it('is built as one object centred on its circle, with no handles', async () => {
    const { ring } = await openWithRing();
    expect([ring.left, ring.top]).toEqual([600, 900]);
    expect(ring.__overlayIdx).toBe(0);
    expect([ring.hasControls, ring.lockScalingX, ring.lockRotation]).toEqual([false, true, true]);
  });

  it('is moved, held still and let go: only x and y are saved, nothing else about it changes', async () => {
    const { ring, onScreen, zoom, press, move, release } = await openWithRing();
    const start = onScreen(600, 900);
    await press(start);
    await move(by(start, 60, 40));
    await release(by(start, 60, 40));
    const saved = reported.at(-1)!.overlays[0] as Extract<Overlay, { type: 'arcText' }>;
    expect(saved.x).toBeCloseTo(((600 + 60 / zoom) / 1200) * 100, 1);
    expect(saved.y).toBeCloseTo(((900 + 40 / zoom) / 1800) * 100, 1);
    expect({ ...saved, x: RING.x, y: RING.y }).toEqual(RING);
    expect(ring.left).toBeCloseTo((saved.x / 100) * 1200, 3);   // it sits where it was saved
  });

  it('a changed radius or text in the design is laid out again without a rebuild', async () => {
    const { ring, find } = await openWithRing();
    const before = (ring as unknown as { ringLayout: { radiusPx: number } }).ringLayout.radiusPx;
    await act(async () => { saveCard(c => ({ ...c, overlays: [{ ...RING, radius: 15, text: 'HI' } as Overlay] })); });
    await settle();
    expect(find('arcText')).toBe(ring);   // the same object: updated in place, not rebuilt
    expect((ring as unknown as { ringLayout: { radiusPx: number; letters: unknown[] } }).ringLayout.radiusPx).toBe(before / 2);
    expect((ring as unknown as { ringLayout: { letters: unknown[] } }).ringLayout.letters).toHaveLength(2);
  });

  it('moves with the rest of a group, by the same distance (R4)', async () => {
    const { onScreen, press, move, release, fc } = await openWithRing([BLUE_BOX]);
    const box = fc.getObjects().find(o => o.__fabricEditor === 'shape') as FabricObject;
    const ringAt = onScreen(600, 900);
    await press(ringAt);
    await release(ringAt);
    const boxAt = onScreen(box.left + 120, box.top + 90);
    await press(boxAt, { shift: true });
    await release(boxAt, { shift: true });
    expect(groups.at(-1)).toEqual(['ring', 'box2']);
    const dragFrom = onScreen(600, 900);
    await press(dragFrom);
    await move(by(dragFrom, 40, 20));
    await release(by(dragFrom, 40, 20));
    const [movedRing, movedBox] = reported.at(-1)!.overlays;
    expect(movedRing.x - RING.x).toBeCloseTo(movedBox.x - BLUE_BOX.x, 1);
    expect(movedRing.y - RING.y).toBeCloseTo(movedBox.y - BLUE_BOX.y, 1);
    expect(movedRing.x).not.toBe(RING.x);   // and it did move
  });
});
