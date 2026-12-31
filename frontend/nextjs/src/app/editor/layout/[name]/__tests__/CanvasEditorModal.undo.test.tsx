import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { ActiveSelection, FabricImage, type Canvas, type FabricObject, type Textbox } from 'fabric';
import { CanvasEditorModal, type CanvasEditorModalProps } from '../CanvasEditorModal';
import type { CanvasEditorSidebar } from '../CanvasEditorSidebar';
import type { CanvasItem, Overlay } from '../types';
import { centerCanvasViewport } from '@/lib/fabric-utils';

/**
 * Undo and Redo in the canvas editor, with the real CanvasEditorModal, the
 * real FabricEditor and the real Fabric on a canvas that draws nothing.
 *
 * What it pins (2026-12-05): an undo entry used to carry a Fabric snapshot of
 * the canvas beside the design, and Undo reloaded the canvas from it. Reloaded
 * objects come back without the editor's own marks, so after one Undo the
 * sidebar no longer moved the photo, a drag was not saved, the white paper and
 * the guides could be picked up and dragged, and Save changes made a card the
 * canvas had never shown. Undo and Redo now hand the editor the earlier or
 * later design and nothing else.
 */

jest.mock('@/lib/fabric-utils', () => {
  const actual = jest.requireActual('@/lib/fabric-utils');
  // The editor hands its Fabric canvas to this helper, which is how the test gets hold of it.
  return { ...actual, centerCanvasViewport: jest.fn(actual.centerCanvasViewport) };
});
// The modal loads the editor lazily; here it is the real one, at once.
jest.mock('next/dynamic', () => () => jest.requireActual('../FabricEditor').FabricEditor);
jest.mock('@/lib/use-is-phone', () => ({ useIsPhone: () => false }));
jest.mock('../fabric-renderer', () => ({
  renderCanvas: jest.fn(async () => 'data:image/png;base64,U0FWRUQ='),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));
// The sidebar's controls are stood in for by the handlers the modal gives it:
// every real control ends in one of these calls.
type SidebarProps = React.ComponentProps<typeof CanvasEditorSidebar>;
let sidebar: SidebarProps;
jest.mock('../CanvasEditorSidebar', () => ({
  CanvasEditorSidebar: (props: SidebarProps) => { sidebar = props; return null; },
}));

// A 4x6 in print at 300 dpi and a 12 MP portrait photo, which covers it at 0.45.
const CANVAS = { width: 1200, height: 1800, widthMm: 101.6 };
const PHOTO = { width: 3000, height: 4000 };
const LAYOUT = { name: 'test_print', canvas: CANVAS, frames: [{ x: 0, y: 0, width: 1, height: 1 }] };

const photoFrame = (over: Partial<CanvasItem['frames'][number]> = {}) => ({
  id: 1, originalFile: null, url: 'blob:photo', offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover' as const, ...over,
});
const card = (frame = photoFrame()): CanvasItem => ({
  id: 1, frames: [frame], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
});
const RED_BOX: Overlay = {
  type: 'shape', id: 'box', shapeType: 'rect', x: 30, y: 30, width: 20, height: 10,
  rotation: 0, fill: '#ff0000', stroke: '#000000', strokeWidth: 0, opacity: 1,
};

const GREETING: Overlay = {
  type: 'text', id: 'greeting', text: 'Hello', x: 50, y: 20, fontSize: 72,
  color: '#000000', fontFamily: 'Inter', textAlign: 'center', rotation: 0,
};

/** Holds the card being edited, as the editor page does. */
let design: CanvasItem;
const picked = jest.fn();
function Page({ first, layout, oneDesign }: { first: CanvasItem; layout: unknown; oneDesign?: boolean }) {
  const [current, setCurrent] = React.useState<CanvasItem | null>(first);
  React.useEffect(() => { if (current) design = current; }, [current]);
  if (!current) return null;
  const props: CanvasEditorModalProps = {
    activeCanvasIdx: 0,
    editingCanvas: current,
    canvases: oneDesign ? [first, first] : [first],
    layout,
    globalFitMode: 'cover',
    selectedFonts: [],
    apiBase: '/api',
    getAuthHeaders: () => ({}),
    setEditingCanvas: setCurrent,
    setCanvases: () => {},
    setFiles: () => {},
    setError: () => {},
    onClose: () => {},
    onOpenCanvas: () => {},
    getFileUrl: () => 'blob:photo',
    loadGoogleFont: () => {},
    skipNextGenerateRef: { current: false },
    expandPdfPages: async files => files,
    ...(oneDesign ? { placeMainPhoto: async () => photoFrame() } : {}),
  };
  return <CanvasEditorModal {...props} />;
}

const realContext = HTMLCanvasElement.prototype.getContext;
const realToDataURL = HTMLCanvasElement.prototype.toDataURL;
const realResizeObserver = globalThis.ResizeObserver;

beforeAll(() => {
  // A 2D context that accepts every call and draws nothing. It knows its own
  // canvas, which Fabric asks for when it draws text.
  const blankContext = (canvas: HTMLCanvasElement) => new Proxy({ canvas } as Record<string | symbol, unknown>, {
    get: (seen, key) => (key in seen ? seen[key] : key === 'measureText' ? () => ({ width: 0 }) : () => undefined),
    set: (seen, key, value) => { seen[key] = value; return true; },
  });
  HTMLCanvasElement.prototype.getContext = function getBlankContext(this: HTMLCanvasElement) {
    return blankContext(this);
  } as unknown as typeof realContext;
  HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,UFJFVklFVw==';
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
  HTMLCanvasElement.prototype.toDataURL = realToDataURL;
  globalThis.ResizeObserver = realResizeObserver;
  jest.restoreAllMocks();
});

beforeEach(() => {
  (centerCanvasViewport as jest.Mock).mockClear();
});

/** Long enough for the preview that follows every change by 80 ms and for a rebuild to finish. */
const settle = (ms = 150) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
/** Longer than the 300 ms within which changes are grouped into one undo step. */
const nextStep = () => settle(330);

const OWN = ['frame', 'text', 'shape', 'image'];

async function openEditor(first: CanvasItem = card(), layout: unknown = LAYOUT, oneDesign = false) {
  render(<Page first={first} layout={layout} oneDesign={oneDesign} />);
  await settle();
  const fc = (centerCanvasViewport as jest.Mock).mock.calls[0]?.[0] as Canvas;
  const all = (kind: string) => fc.getObjects().filter(o => o.__fabricEditor === kind) as FabricObject[];
  const onScreen = (x: number, y: number) => {
    const v = fc.viewportTransform;
    return { x: x * v[0] + v[4], y: y * v[3] + v[5] };
  };
  const mouse = (type: string, at: { x: number; y: number }, on: EventTarget, shiftKey = false) => act(async () => {
    on.dispatchEvent(new MouseEvent(type, { clientX: at.x, clientY: at.y, button: 0, bubbles: true, cancelable: true, shiftKey }));
  });
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const click = async (name: string) => { await act(async () => { button(name).click(); }); await settle(); };
  const keys = async (init: KeyboardEventInit) => {
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true, ...init })); });
    await settle();
  };
  return {
    fc, all, zoom: fc.getZoom(), button,
    photo: () => all('frame')[0],
    /** What a customer could pick up that is not theirs: the paper, a guide, the background. */
    strays: () => fc.getObjects().filter(o => o.selectable !== false && o.evented !== false && !OWN.includes(o.__fabricEditor ?? '')),
    undo: () => click('Undo'),
    redo: () => click('Redo'),
    keys,
    /** The sidebar's Rotate and Zoom controls. */
    turn: async (rotation: number) => { await act(async () => { sidebar.handleUpdateTransform(0, { rotation }); }); await settle(); },
    zoomTo: async (scale: number) => { await act(async () => { sidebar.handleUpdateTransform(0, { scale }); }); await settle(); },
    /** A sidebar control that changes the design outright (add, delete, a colour, Fit or Cover). */
    change: async (next: (current: CanvasItem) => CanvasItem) => {
      await act(async () => {
        const current = sidebar.editingCanvas as CanvasItem;
        sidebar.pushUndo(current, true);
        sidebar.debouncedRender(next(current));
      });
      await settle();
    },
    /** A click on a point of the print, with Shift held if asked. */
    clickAt: async (at: { x: number; y: number }, held: { shift?: boolean } = {}) => {
      const point = onScreen(at.x, at.y);
      await mouse('mousedown', point, fc.upperCanvasEl, held.shift);
      await mouse('mouseup', point, document, held.shift);
      await settle();
    },
    /** Press on a point of the print, move in two steps, let go. */
    drag: async (from: { x: number; y: number }, dx: number, dy: number) => {
      const start = onScreen(from.x, from.y);
      await mouse('mousedown', start, fc.upperCanvasEl);
      await mouse('mousemove', { x: start.x + dx / 2, y: start.y + dy / 2 }, document);
      await mouse('mousemove', { x: start.x + dx, y: start.y + dy }, document);
      await mouse('mouseup', { x: start.x + dx, y: start.y + dy }, document);
      await settle();
    },
  };
}

describe('after an undo the canvas still follows the design', () => {
  it('the photo is the same object, back where it was, and the sidebar still moves it', async () => {
    const { photo, all, turn, zoomTo, undo } = await openEditor();
    const first = photo();
    expect([first.angle, first.scaleX]).toEqual([0, 0.45]);

    await turn(90);
    expect(photo().angle).toBe(90);

    await undo();
    expect(design.frames[0].rotation).toBe(0);
    expect(all('frame')).toHaveLength(1);
    expect(photo()).toBe(first);
    expect(photo().angle).toBe(0);
    expect(photo().scaleX).toBeCloseTo(0.45, 6);

    await zoomTo(1.2);
    expect(design.frames[0].scale).toBe(1.2);
    expect(photo().scaleX).toBeCloseTo(0.45 * 1.2, 6);
  });

  it('a drag is saved', async () => {
    const { photo, zoom, zoomTo, undo, drag } = await openEditor();
    await zoomTo(1.5);
    await undo();
    expect(photo().scaleX).toBeCloseTo(0.45, 6);

    await drag({ x: 600, y: 900 }, 60, 40);
    expect(design.frames[0].offset.x).toBeCloseTo(60 / zoom, 3);
    expect(design.frames[0].offset.y).toBeCloseTo(40 / zoom, 3);
    expect(photo().left).toBeCloseTo(600 + 60 / zoom, 3);
  });

  it('the paper, the guides and the background still cannot be picked up', async () => {
    const { strays, turn, undo, redo } = await openEditor();
    expect(strays()).toHaveLength(0);
    await turn(90);
    await undo();
    expect(strays()).toHaveLength(0);
    await redo();
    expect(strays()).toHaveLength(0);
  });

  it('redo puts the change back, and the canvas follows that too', async () => {
    const { photo, turn, undo, redo, zoomTo } = await openEditor();
    await turn(90);
    await undo();
    await redo();
    expect(design.frames[0].rotation).toBe(90);
    expect(photo().angle).toBe(90);

    await zoomTo(2);
    // Turned a quarter turn the photo is 4000 x 3000 and covers the print at 0.6.
    expect(photo().scaleX).toBeCloseTo(0.6 * 2, 6);
  });
});

describe('undo of a change that adds or removes something', () => {
  it('takes an added object off the canvas, redo puts it back, and both are the editor’s own', async () => {
    const { all, photo, strays, change, undo, redo, drag, zoom } = await openEditor();
    await change(c => ({ ...c, overlays: [RED_BOX] }));
    expect(all('shape')).toHaveLength(1);

    await undo();
    expect(design.overlays).toHaveLength(0);
    expect(all('shape')).toHaveLength(0);
    expect(all('frame')).toHaveLength(1);
    expect(strays()).toHaveLength(0);

    await redo();
    expect(design.overlays).toHaveLength(1);
    expect(all('shape')).toHaveLength(1);
    expect(all('frame')).toHaveLength(1);
    expect(strays()).toHaveLength(0);
    expect([all('shape')[0].left, all('shape')[0].top]).toEqual([360, 540]);

    // The box that came back can be moved, and the move is saved.
    await drag({ x: 480, y: 630 }, 50, 30);
    expect(design.overlays[0].x).toBeCloseTo(((360 + 50 / zoom) / 1200) * 100, 1);
    expect(photo().angle).toBe(0);
  });

  it('a switch from Cover to Fit and back', async () => {
    const { photo, change, undo, redo } = await openEditor();
    await change(c => ({ ...c, frames: [{ ...c.frames[0], fitMode: 'contain' }] }));
    // The whole 3000 x 4000 photo inside 1200 x 1800.
    expect(photo().scaleX).toBeCloseTo(0.4, 6);

    await undo();
    expect(design.frames[0].fitMode).toBe('cover');
    expect(photo().scaleX).toBeCloseTo(0.45, 6);

    await redo();
    expect(photo().scaleX).toBeCloseTo(0.4, 6);
  });

  it('a photo put into an empty print area appears, and undo takes it out again', async () => {
    // A card whose photo was not on this device: the area is there, the photo is not.
    const { all, photo, change, undo, redo, zoomTo } = await openEditor(card(photoFrame({ url: undefined } as Partial<CanvasItem['frames'][number]>)));
    expect(all('frame')).toHaveLength(0);

    await change(c => ({ ...c, frames: [photoFrame()] }));
    expect(all('frame')).toHaveLength(1);

    await undo();
    expect(all('frame')).toHaveLength(0);

    await redo();
    expect(all('frame')).toHaveLength(1);
    await zoomTo(1.2);
    expect(photo().scaleX).toBeCloseTo(0.45 * 1.2, 6);
  });

  it('a background colour', async () => {
    const { fc, change, undo, redo } = await openEditor();
    const background = () => fc.getObjects().find(o => o.__bgLayer)!.fill;
    await change(c => ({ ...c, bgColor: '#ff0000' }));
    expect(background()).toBe('#ff0000');
    await undo();
    expect(background()).toBe('#ffffff');
    await redo();
    expect(background()).toBe('#ff0000');
  });
});

describe('undo in Fit, where a fill sits behind the photo', () => {
  it.each(['blur', 'border'] as const)('a %s fill: the photo and its fill come back after an undo rebuilds the canvas', async fillStyle => {
    const { photo, all, strays, change, undo, zoomTo } = await openEditor(card(photoFrame({ fitMode: 'contain', fillStyle })));
    expect(all('frameFill')).toHaveLength(1);

    await change(c => ({ ...c, frames: [{ ...c.frames[0], fitMode: 'cover' }] }));
    expect(all('frameFill')).toHaveLength(0);

    await undo();
    expect(design.frames[0].fitMode).toBe('contain');
    expect(all('frameFill')).toHaveLength(1);
    expect(all('frame')).toHaveLength(1);
    expect(strays()).toHaveLength(0);

    await zoomTo(0.5);
    expect(photo().scaleX).toBeCloseTo(0.4 * 0.5, 6);
  });
});

describe('the undo buttons and keys', () => {
  it('Ctrl+Z undoes and Ctrl+Shift+Z redoes, as the buttons do', async () => {
    const { photo, turn, keys, zoomTo } = await openEditor();
    await turn(90);
    await keys({ ctrlKey: true });
    expect(design.frames[0].rotation).toBe(0);
    expect(photo().angle).toBe(0);

    await keys({ ctrlKey: true, shiftKey: true });
    expect(design.frames[0].rotation).toBe(90);
    expect(photo().angle).toBe(90);

    await keys({ metaKey: true });
    await zoomTo(1.2);
    expect(photo().scaleX).toBeCloseTo(0.45 * 1.2, 6);
  });

  it('Ctrl+Z typed into a text box on the canvas is left to the text box', async () => {
    const { photo, turn } = await openEditor();
    await turn(90);
    // Fabric types into a hidden textarea of its own while a text box is edited.
    const typing = document.createElement('textarea');
    typing.setAttribute('data-fabric', 'textarea');
    document.body.appendChild(typing);
    const key = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => { typing.dispatchEvent(key); });
    await settle();
    typing.remove();

    expect(key.defaultPrevented).toBe(false);
    expect(design.frames[0].rotation).toBe(90);
    expect(photo().angle).toBe(90);
  });

  it('the Undo button pressed while a text box on the canvas is being typed in takes back the typing', async () => {
    const { fc, all, turn, undo, redo } = await openEditor({ ...card(), overlays: [GREETING] });
    await turn(90);
    await nextStep();
    // The canvas ignores every change to the design while a text box is typed in.
    const box = all('text')[0] as Textbox;
    await act(async () => {
      fc.setActiveObject(box);
      box.enterEditing();
      box.set({ text: 'Happy Birthday' });
    });
    expect(box.isEditing).toBe(true);

    await undo();
    expect(box.isEditing).toBe(false);
    expect(design.overlays[0]).toMatchObject({ text: 'Hello' });
    expect((all('text')[0] as Textbox).text).toBe('Hello');
    // The step before the typing is still there.
    expect(design.frames[0].rotation).toBe(90);

    await redo();
    expect(design.overlays[0]).toMatchObject({ text: 'Happy Birthday' });
    expect((all('text')[0] as Textbox).text).toBe('Happy Birthday');
  });

  it('changes made within 300 ms of each other are one step; a later one is its own', async () => {
    const { photo, button, zoomTo, undo } = await openEditor();
    expect(button('Undo').disabled).toBe(true);

    // A slider being pulled: many changes, close together.
    await act(async () => {
      for (const scale of [1.1, 1.2, 1.3]) sidebar.handleUpdateTransform(0, { scale });
    });
    await settle(50);
    await act(async () => { sidebar.handleUpdateTransform(0, { scale: 1.4 }); });
    await nextStep();
    await zoomTo(2);
    expect(photo().scaleX).toBeCloseTo(0.45 * 2, 6);

    await undo();
    expect(design.frames[0].scale).toBe(1.4);
    expect(photo().scaleX).toBeCloseTo(0.45 * 1.4, 6);

    await undo();
    expect(design.frames[0].scale).toBe(1);
    expect(photo().scaleX).toBeCloseTo(0.45, 6);
    expect(button('Undo').disabled).toBe(true);
    expect(button('Redo').disabled).toBe(false);
  });

  it('a new change after an undo empties redo', async () => {
    const { button, turn, zoomTo, undo } = await openEditor();
    await turn(90);
    await undo();
    expect(button('Redo').disabled).toBe(false);
    await zoomTo(1.2);
    expect(button('Redo').disabled).toBe(true);
  });
});

// Several items selected together (Shift + click) are one thing to the
// sidebar: a short panel that lines them up as a block or deletes them. Each
// of those, and a drag of the group, is one step that Undo takes back.
describe('several items selected together', () => {
  const BLUE_BOX: Overlay = { ...RED_BOX, id: 'box2', x: 60, y: 60, fill: '#0000ff' };
  const RED_MIDDLE = { x: 480, y: 630 };
  const BLUE_MIDDLE = { x: 840, y: 1170 };
  const places = () => design.overlays.map(o => [o.x, o.y]);
  const together = (fc: Canvas) => {
    const active = fc.getActiveObject();
    return active instanceof ActiveSelection ? active.size() : 0;
  };

  async function withTwoSelected() {
    const editor = await openEditor({ ...card(), overlays: [RED_BOX, BLUE_BOX] });
    await editor.clickAt(RED_MIDDLE);
    await editor.clickAt(BLUE_MIDDLE, { shift: true });
    return editor;
  }

  it('the sidebar is given the group in place of one selected item', async () => {
    const { fc } = await withTwoSelected();
    expect(together(fc)).toBe(2);
    expect(sidebar.selectedGroupIds).toEqual(['box', 'box2']);
    expect(sidebar.selectedLayer).toEqual({ type: 'canvas', index: -1 });
  });

  it('a Position button moves the group as one block, and Undo takes that back in one step', async () => {
    const { fc, undo } = await withTwoSelected();
    await act(async () => { sidebar.onGroupAlign?.('left'); });
    await nextStep();
    // The box round both went to the page's left edge; they are still 30% apart.
    expect(places()).toEqual([[0, 30], [30, 60]]);
    await act(async () => { sidebar.onGroupAlign?.('bottom'); });
    await nextStep();
    expect(places()).toEqual([[0, 60], [30, 90]]);
    expect(together(fc)).toBe(2);

    await undo();
    expect(places()).toEqual([[0, 30], [30, 60]]);
    await undo();
    expect(places()).toEqual([[30, 30], [60, 60]]);
    expect(together(fc)).toBe(2);
    expect(sidebar.selectedGroupIds).toEqual(['box', 'box2']);
  });

  it('a drag of the group is saved for both, and is one step to undo', async () => {
    const { fc, zoom, drag, undo } = await withTwoSelected();
    await drag(RED_MIDDLE, 60, 40);
    const dx = Math.round(((60 / zoom) / 1200) * 10000) / 100;
    const dy = Math.round(((40 / zoom) / 1800) * 10000) / 100;
    const [red, blue] = places();
    expect(red[0]).toBeCloseTo(30 + dx, 6);
    expect(red[1]).toBeCloseTo(30 + dy, 6);
    expect([blue[0] - red[0], blue[1] - red[1]].map(v => Math.round(v * 1e6) / 1e6)).toEqual([30, 30]);
    expect(together(fc)).toBe(2);

    await undo();
    expect(places()).toEqual([[30, 30], [60, 60]]);
    const [redBox, blueBox] = fc.getObjects().filter(o => o.__fabricEditor === 'shape');
    expect(redBox.getBoundingRect().left).toBeCloseTo(360, 6);
    expect(blueBox.getBoundingRect().top).toBeCloseTo(1080, 6);
  });

  it('Delete removes every item of the group, and Undo brings them all back', async () => {
    const { all, undo } = await withTwoSelected();
    await act(async () => { sidebar.onGroupDelete?.(); });
    await settle();
    expect(design.overlays).toHaveLength(0);
    expect(all('shape')).toHaveLength(0);
    expect(sidebar.selectedGroupIds).toBeUndefined();
    expect(sidebar.selectedLayer).toEqual({ type: 'canvas', index: -1 });

    await undo();
    expect(design.overlays.map(o => o.id)).toEqual(['box', 'box2']);
    expect(all('shape')).toHaveLength(2);
  });

  it('a Layers row picked in the sidebar lets go of the group, on the canvas too', async () => {
    const { fc } = await withTwoSelected();
    await act(async () => { sidebar.setSelectedLayer({ type: 'shape', index: 0 }); });
    await settle();
    expect(sidebar.selectedGroupIds).toBeUndefined();
    expect(sidebar.selectedLayer).toEqual({ type: 'shape', index: 0 });
    expect(together(fc)).toBe(0);
  });

  it('Shift + click on the main photo says it cannot join, and what can', async () => {
    const { fc, clickAt } = await withTwoSelected();
    expect(screen.queryByText(/Select the main photo on its own/)).toBeNull();
    await clickAt({ x: 1100, y: 300 }, { shift: true });
    expect(screen.getByText('Select the main photo on its own. Text, extra images and icons can be selected together.')).toBeInTheDocument();
    expect(together(fc)).toBe(2);
  });
});

describe('a group that holds a text', () => {
  it('offers Center and Middle only, and ignores an edge', async () => {
    const editor = await openEditor({ ...card(), overlays: [GREETING, RED_BOX] });
    // GREETING sits at 50%, 20%; RED_BOX's middle at 40%, 32.5%.
    await editor.clickAt({ x: 600, y: 360 });
    await editor.clickAt({ x: 480, y: 630 }, { shift: true });
    expect(sidebar.selectedGroupIds).toEqual(['greeting', 'box']);
    expect(sidebar.groupAlignments).toEqual(['center', 'middle']);
    const before = design.overlays.map(o => [o.x, o.y]);
    await act(async () => { sidebar.onGroupAlign?.('left'); });
    await settle();
    expect(design.overlays.map(o => [o.x, o.y])).toEqual(before);
  });
});

// The editor opens on the photo (one print area, nothing else on the card), and
// picks the photo again after a rebuild when nothing is chosen. When the page
// itself was chosen (a click on the empty page, a group deleted), a later
// rebuild leaves it chosen.
describe('what is selected after a rebuild', () => {
  it('opens on the photo', async () => {
    const { fc, photo } = await openEditor();
    expect(fc.getActiveObject()).toBe(photo());
    expect(sidebar.selectedLayer).toEqual({ type: 'frame', index: 0 });
  });

  it('the page chosen stays chosen when the canvas is rebuilt', async () => {
    const { fc, change, clickAt } = await openEditor({ ...card(), overlays: [RED_BOX] });
    // A click on the empty workspace beside the page.
    await clickAt({ x: -100, y: 900 });
    expect(sidebar.selectedLayer).toEqual({ type: 'canvas', index: -1 });
    expect(fc.getActiveObject()).toBeUndefined();
    // The box removed: a full rebuild, after which the card holds the photo alone,
    // which is when the editor used to pick the photo by itself.
    await change(c => ({ ...c, overlays: [] }));
    expect(fc.getObjects().some(o => o.__fabricEditor === 'shape')).toBe(false);
    expect(sidebar.selectedLayer).toEqual({ type: 'canvas', index: -1 });
    expect(fc.getActiveObject()).toBeUndefined();
  });
});

describe('the empty print area of a one-design product', () => {
  const empty = () => card({ ...photoFrame(), url: undefined } as never);
  const prompts = (fc: Canvas) => fc.getObjects().filter(o => o.__promptIdx !== undefined);

  it('shows the prompt, a click on it opens the picker, and a photo takes it away', async () => {
    const { fc, clickAt, change, all } = await openEditor(empty(), LAYOUT, true);
    expect(prompts(fc)).toHaveLength(4);
    sidebar.mainPhotoInputRef!.current = { click: picked } as unknown as HTMLInputElement;
    await clickAt({ x: 600, y: 900 });
    expect(picked).toHaveBeenCalledTimes(1);
    await change(c => ({ ...c, frames: [photoFrame({ originalFile: new File(['x'], 'logo.png') })] }));
    expect(prompts(fc)).toHaveLength(0);
    expect(all('frame')).toHaveLength(1);
  });

  it('an empty round area has no cut-away tint behind the prompt; a filled one has it', async () => {
    const round = { ...LAYOUT, frames: [{ ...LAYOUT.frames[0], borderRadiusMm: 254 }] } as unknown as typeof LAYOUT;
    const { fc, change } = await openEditor(empty(), round, true);
    const shades = () => fc.getObjects().filter(o => o.__outlineLayer && o.type === 'path');
    expect(shades()).toHaveLength(0);
    await change(c => ({ ...c, frames: [photoFrame({ originalFile: new File(['x'], 'logo.png') })] }));
    expect(shades()).toHaveLength(1);
  });

  it('has no dashed guide round an empty area, after a change too; a filled one has it', async () => {
    const { fc, change } = await openEditor(empty(), LAYOUT, true);
    const guides = () => fc.getObjects().filter(o => o.__safeLayer && o.visible);
    expect(guides()).toHaveLength(0);
    await change(c => ({ ...c, bgColor: '#eeeeee' }));
    expect(guides()).toHaveLength(0);
    await change(c => ({ ...c, frames: [photoFrame({ originalFile: new File(['x'], 'logo.png') })] }));
    expect(guides()).toHaveLength(1);
  });

  it('on a vector layout goes once the customer adds something, not for template decoration', async () => {
    const vector = { ...LAYOUT, singleDesign: true, vectorOutput: true } as typeof LAYOUT;
    const { fc, change } = await openEditor(empty(), vector, false);
    expect(prompts(fc)).toHaveLength(4);
    const art = { ...GREETING, id: 'art', templateId: 't1' };
    await change(c => ({ ...c, overlays: [art] }));
    expect(prompts(fc)).toHaveLength(4);
    await change(c => ({ ...c, overlays: [art, GREETING] }));
    expect(prompts(fc)).toHaveLength(0);
  });

  it('stays under a text the customer adds', async () => {
    const { fc, change, all } = await openEditor(empty(), LAYOUT, true);
    await change(c => ({ ...c, overlays: [GREETING] }));
    expect(prompts(fc)).toHaveLength(4);
    const order = fc.getObjects();
    expect(order.indexOf(all('text')[0])).toBeGreaterThan(Math.max(...prompts(fc).map(o => order.indexOf(o))));
  });

  it('is absent on every other product', async () => {
    const { fc } = await openEditor(empty());
    expect(prompts(fc)).toHaveLength(0);
  });

  it('text still being typed on the canvas counts as unsaved when moving to another design', async () => {
    const { fc, all, button } = await openEditor({ ...card(), overlays: [GREETING] }, LAYOUT, true);
    const box = all('text')[0] as Textbox;
    await act(async () => { fc.setActiveObject(box); box.enterEditing(); box.set({ text: 'Typed' }); });
    await act(async () => { button('Next design').click(); });
    expect(screen.getByRole('alertdialog', { name: 'Your changes are not saved' })).toBeInTheDocument();
  });
});
