import { act, renderHook, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';

import { RestoredPhotos } from '../restored-photos';
import type { CanvasItem, Overlay, SurfaceState } from '../types';
import { useColourLimit } from '../useColourLimit';

jest.mock('@/lib/icon-raster', () => ({
  ...jest.requireActual('@/lib/icon-raster'),
  rasterizeSvgUrl: jest.fn(async () => new File(['icon'], 'icon.png')),
}));

const text = (color: string) => ({ type: 'text', id: color, text: 'Hi', color }) as Overlay;
const picture = (file: File | undefined, over = {}) =>
  ({ type: 'image', id: 'p', source: 'local', src: 'blob:x', label: 'logo', width: 10, height: 10, opacity: 1, originalFile: file, ...over }) as Overlay;
const card = (...overlays: Overlay[]) => ({ id: 0, frames: [], overlays, bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: 'old' }) as unknown as CanvasItem;
const side = (key: string, cards: CanvasItem[], seeThrough = false) => ({
  key, files: [], canvases: cards, def: { key, canvas: { width: 100, height: 100 }, printSheet: seeThrough ? { mode: 'canvas', background: 'transparent' } : undefined },
}) as unknown as SurfaceState;

/** The server: what each named picture holds; a recolour answers with the changed colours. */
let holds: Record<string, string[] | null>;
let asked: FormData[];
beforeEach(() => {
  asked = [];
  global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
    const form = init?.body as FormData;
    asked.push(form);
    const changes = new Map(String(form.get('recolour') ?? '').split(',').map(p => p.split('>') as [string, string]));
    const inks = holds[(form.get('file') as File).name.replace('-line-art', '')];
    const now = inks && [...new Set(inks.map(i => `#${changes.get(i.slice(1)) ?? i.slice(1)}`))];
    return new Response(JSON.stringify({ inks: now && now.map((c, i) => [c, 100 - i]), art: btoa('png') }), { status: 200 });
  }) as never;
});

function run(limit: number | undefined, sides: SurfaceState[], ready = true, restored = new RestoredPhotos()) {
  const renderCanvas = jest.fn(async () => 'new');
  const { result } = renderHook(() => {
    const [colours, setLimit] = useState(limit);
    const [surfaceStates, setSurfaceStates] = useState(sides);
    const [canvases, setCanvases] = useState(sides[0].canvases);
    const surfaceStatesRef = useRef(surfaceStates);
    const canvasesRef = useRef(canvases);
    useEffect(() => { surfaceStatesRef.current = surfaceStates; canvasesRef.current = canvases; });
    return {
      canvases, surfaceStates, setCanvases, setLimit,
      ...useColourLimit({
        limit: colours, ready, layout: {}, surfaceStates, canvases, activeSurfaceKey: sides[0].key, surfaceStatesRef, canvasesRef,
        setSurfaceStates, setCanvases, renderCanvas, getFileUrl: () => 'blob:new', apiBase: '/api', getAuthHeaders, restoredPhotos: restored, onChanged,
      }),
    };
  });
  return { result, renderCanvas };
}
const getAuthHeaders = () => ({});
const onChanged = jest.fn();
const colours = (cards: CanvasItem[]) => cards.flatMap(c => c.overlays.map(o => (o.type === 'text' ? o.color : o.type)));

it('leaves a layout with no limit, and a design within it, alone', async () => {
  for (const limit of [undefined, 2]) {
    const { result, renderCanvas } = run(limit, [side('a', [card(text('#ff0000'), text('#0000ff'))])]);
    await act(async () => { expect(await result.current.matchNow()).toBe('same'); });
    expect(renderCanvas).not.toHaveBeenCalled();
    expect(result.current.colourNotice).toBeNull();
  }
});

it('prints everything in black where the order allows one colour, and says so', async () => {
  const { result } = run(1, [side('a', [card(text('#ff0000'), text('#ffffff'))])]);
  await waitFor(() => expect(colours(result.current.canvases)).toEqual(['#000000', '#ffffff']));   // white does not print
  expect(result.current.canvases[0].dataUrl).toBe('new');
  expect(result.current.colourNotice).toContain('black only');
});

it('counts every side together and matches text to the logo on the other side', async () => {
  holds = { 'logo.png': ['#ff0000', '#0000ff'] };
  const { result } = run(2, [side('front', [card(picture(new File(['x'], 'logo.png')))]), side('back', [card(text('#000080'))])]);
  await waitFor(() => expect(colours(result.current.surfaceStates[1].canvases)).toEqual(['#0000ff']));
  expect(asked.some(f => f.has('recolour'))).toBe(false);          // the logo kept its colours
  await act(async () => { expect(await result.current.matchNow()).toBe('same'); });
});

it('merges the closest colours of two logos, and stays settled', async () => {
  holds = { 'a.png': ['#ff0000', '#0000ff'], 'b.png': ['#ee0000'] };
  const { result } = run(2, [side('a', [card(picture(new File(['x'], 'a.png')), picture(new File(['x'], 'b.png')))])]);
  await waitFor(() => expect(result.current.colourNotice).toContain('up to 2 colours'));
  expect(asked.filter(f => f.has('recolour'))).toHaveLength(1);
  const calls = asked.length;
  await act(async () => { expect(await result.current.matchNow()).toBe('same'); });
  expect(asked).toHaveLength(calls);
});

it('converts an icon and a faded picture instead of leaving them to be refused', async () => {
  holds = { 'icon.png': ['#ff0000'], 'pale.png': ['#ff0000'] };
  const { result } = run(2, [side('a', [card(
    picture(undefined, { source: 'icon', src: 'https://api.iconify.design/mdi/heart.svg' }), picture(new File(['x'], 'pale.png'), { opacity: 0.5 }))])]);
  await waitFor(() => expect(result.current.colourNotice).not.toBeNull());
  for (const o of result.current.canvases[0].overlays) expect(o).toMatchObject({ source: 'local', opacity: 1, originalFile: expect.any(File) });
});

it('counts white only on a side the product shows through', async () => {
  const design = () => [card(text('#ff0000'), text('#0000ff'), text('#ffffff'))];
  const paper = run(2, [side('a', design())]);
  await act(async () => { expect(await paper.result.current.matchNow()).toBe('same'); });
  const bag = run(2, [side('a', design(), true)]);
  await waitFor(() => expect(new Set(colours(bag.result.current.canvases)).size).toBe(2));
});

it('reports a picture that could not be made, and waits while a card is being edited', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  holds = { 'bad.png': null };
  const { result } = run(2, [side('a', [card(picture(new File(['x'], 'bad.png')))])], false);
  await act(async () => {});
  expect(asked).toHaveLength(0);
  await act(async () => { expect(await result.current.matchNow()).toBe('failed'); });
  errors.mockRestore();
});

it('converts each picture once, however many times it is used or the page changes meanwhile', async () => {
  holds = { 'logo.png': ['#ff0000'], 'icon.png': ['#ff0000'] };
  const logo = new File(['x'], 'logo.png');
  const icon = () => picture(undefined, { source: 'icon', src: 'https://api.iconify.design/mdi/heart.svg' });
  const { result } = run(2, [side('a', [card(picture(logo), picture(logo), icon(), icon())])]);
  // A restore's fresh thumbnails replace the cards while the first run is still converting.
  act(() => result.current.setCanvases(prev => prev.map(c => ({ ...c, dataUrl: 'fresh' }))));
  await waitFor(() => expect(result.current.canvases[0].overlays[2]).toMatchObject({ source: 'local' }));
  await act(async () => { await result.current.matchNow(); });
  expect(asked).toHaveLength(2);
});

it('converts the original the server holds, never the small preview of a restored picture', async () => {
  const preview = new File(['small'], 'logo.png');
  holds = { 'logo.png': ['#ff0000'] };
  const convert = global.fetch as jest.Mock;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => (url.includes('/photos/')
    ? new Response('original', { status: 200 }) : convert(url, init))) as never;
  const restored = new RestoredPhotos();
  jest.spyOn(restored, 'serverPhotoOf').mockImplementation(f => (f === preview ? { uploadId: 'up-1' } as never : undefined));
  const { result } = run(2, [side('a', [card(picture(preview))])], true, restored);
  await waitFor(() => expect(result.current.colourNotice).not.toBeNull());
  expect(global.fetch).toHaveBeenCalledWith('/api/photos/up-1/preview?size=full', expect.anything());
  expect(await (asked[0].get('file') as File).text()).toBe('original');
});

it('settles on a shape whose outline has no colour of its own', async () => {
  holds = { 'logo.png': ['#ff0000', '#0000ff'] };
  const shape = { type: 'shape', id: 's', fill: '#ff0000', stroke: null, strokeWidth: 3, opacity: 1 } as unknown as Overlay;
  const { result, renderCanvas } = run(2, [side('a', [card(picture(new File(['x'], 'logo.png')), shape)])]);
  await waitFor(() => expect(result.current.colourNotice).not.toBeNull());
  await act(async () => { expect(await result.current.matchNow()).toBe('same'); });
  expect(renderCanvas.mock.calls.length).toBeLessThan(4);
});

it('tells a submit made during a run that the design changed, one run at a time', async () => {
  const { result, renderCanvas } = run(1, [side('a', [card(text('#ff0000'))])], false);
  let drawing = 0;
  let most = 0;
  renderCanvas.mockImplementation(async () => {
    most = Math.max(most, ++drawing);
    await new Promise(resolve => setTimeout(resolve, 30));
    drawing--;
    return 'new';
  });
  // Outside act, so React puts the changed cards on the page as it does in a browser.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  const page = result.current.matchNow();
  await new Promise(resolve => setTimeout(resolve, 5));        // the run is under way
  expect(await Promise.all([page, result.current.matchNow()])).toEqual(['changed', 'changed']);
  env.IS_REACT_ACT_ENVIRONMENT = true;
  expect(most).toBe(1);
  expect(renderCanvas).toHaveBeenCalledTimes(1);
  await act(async () => { expect(await result.current.matchNow()).toBe('same'); });
});

it('leaves a picture that is already right, and asks again after a failure or for another number', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  const logo = new File(['x'], 'logo.png');
  let inks: string[][] | null = null;
  const answer = jest.fn(async () => new Response(JSON.stringify({ inks, art: null }), { status: 200 }));
  global.fetch = answer as never;
  const { result } = run(3, [side('a', [card(picture(logo))])], false);
  await act(async () => { expect(await result.current.matchNow()).toBe('failed'); });
  inks = [['#ff0000', 'x'], ['#0000ff', 'x'], ['#00ff00', 'x']];
  await act(async () => { expect(await result.current.matchNow()).toBe('same'); });
  expect(result.current.canvases[0].overlays[0]).toMatchObject({ originalFile: logo });
  expect(result.current.colourNotice).toBeNull();
  const calls = answer.mock.calls.length;
  act(() => result.current.setLimit(2));
  await act(async () => { await result.current.matchNow(); });
  expect(answer.mock.calls.length).toBeGreaterThan(calls);
  errors.mockRestore();
});

it('keeps one ink white where white shows and most of the design is white', async () => {
  holds = { 'logo.png': ['#ffffff'] };
  const { result } = run(1, [side('a', [card(picture(new File(['x'], 'logo.png')), text('#000000'))], true)]);
  await waitFor(() => expect(colours(result.current.canvases)).toEqual(['image', '#ffffff']));
  expect(result.current.colourNotice).toContain('in one colour');
});

it('gives the whole design the one colour the customer chose', async () => {
  holds = {};
  const { result } = run(1, [side('a', [card(text('#000000'), text('#000000'), text('#ff0000'))], true)]);
  await waitFor(() => expect(colours(result.current.canvases)).toEqual(['#ff0000', '#ff0000', '#ff0000']));
});

it('changes the whole design to the colour picked, and back to black', async () => {
  holds = {};
  const { result } = run(1, [side('a', [card(text('#ff0000'), text('#ff0000'))], true)]);
  expect(result.current.canPickColour).toBe(true);
  act(() => result.current.pickColour('#000000'));
  await waitFor(() => expect(colours(result.current.canvases)).toEqual(['#000000', '#000000']));
  act(() => result.current.pickColour('#00aa00'));
  await waitFor(() => expect(colours(result.current.canvases)).toEqual(['#00aa00', '#00aa00']));
  expect(result.current.colourNotice).toBeNull();
});

it('offers no design colour on white paper', () => {
  holds = {};
  const { result } = run(1, [side('a', [card(text('#000000'))])]);
  expect(result.current.canPickColour).toBe(false);
});

it('keeps a chosen colour when more of a new thing starts white', async () => {
  holds = {};
  const { result } = run(1, [side('a', [card(text('#ff0000'), text('#ffffff'), text('#ffffff'))], true)]);
  await waitFor(() => expect(colours(result.current.canvases)).toEqual(['#ff0000', '#ff0000', '#ff0000']));
});
