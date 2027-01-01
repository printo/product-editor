import { act, renderHook, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { useCardActions } from '../useCardActions';
import { filesAreOnCards } from '../files-on-cards';
import { calculateSmartCropOffsets } from '../fabric-renderer';
import { convertAndPartitionFiles, isHeicPhoto } from '@/lib/heic-convert';
import type { LayoutTemplate } from '../layout-template';
import type { CanvasItem, FrameState, SurfaceState } from '../types';

jest.mock('../fabric-renderer', () => ({ calculateSmartCropOffsets: jest.fn(async () => ({ x: 7, y: -3 })) }));
jest.mock('@/lib/image-utils', () => ({ getImageMetadata: jest.fn(async () => ({ element: {}, width: 3000, height: 4000 })) }));
jest.mock('@/lib/heic-convert', () => ({
  isHeicPhoto: jest.fn(async (f: File) => /\.heic$/i.test(f.name)),
  convertAndPartitionFiles: jest.fn(async (files: File[]) => ({
    accepted: files.filter(f => !/\.svg$/i.test(f.name)),
    warning: files.some(f => /\.svg$/i.test(f.name)) ? 'skipped logo.svg' : null,
  })),
}));

const LAYOUT = { canvas: { width: 1200, height: 1800 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] };
const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const frame = (over: Partial<FrameState> = {}): FrameState =>
  ({ id: 0, originalFile: photo('a.jpg'), offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', ...over }) as FrameState;
const canvas = (over: Partial<CanvasItem> = {}, frames = [frame()]): CanvasItem =>
  ({ id: 0, frames, overlays: [], bgColor: '#fff', paperColor: '#fff', dataUrl: 'data:old', ...over });
const side = (key: string, files: File[], c: CanvasItem[] = [canvas()]): SurfaceState =>
  ({ key, label: key, def: { canvas: { width: 1000, height: 600 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] }, files, canvases: c, globalFitMode: 'cover' }) as unknown as SurfaceState;

type Init = { files?: File[]; canvases?: CanvasItem[]; surfaceStates?: SurfaceState[]; activeSurfaceKey?: string; orderQty?: number | null; isProcessing?: boolean; layout?: unknown; template?: LayoutTemplate | null; editorBackRef?: { current: (() => boolean) | null }; beforeOpenEditor?: () => Promise<void> };
/** The cards the page builds from `files`: one card per `perCard` photos, each print area holding its photo. */
const cardsOf = (files: File[], perCard = 1): CanvasItem[] =>
  Array.from({ length: Math.ceil(files.length / perCard) }, (_, c) =>
    canvas({ id: c }, files.slice(c * perCard, (c + 1) * perCard).map((f, i) => frame({ id: i, originalFile: f }))));
const onPhotoForCard = jest.fn(async () => {});
const renderCanvas = jest.fn(async () => 'data:new');
const generateCanvasesForLayout = jest.fn(async (_l: unknown, files: File[]) => files.map((f, i) => canvas({ id: i, dataUrl: `data:${f.name}` })));
const expandPdfPages = jest.fn(async (files: File[]) => files);
const setNotice = jest.fn();

/** The page's state, held the way the page holds it, around the hook. */
function setup(init: Init = {}) {
  return renderHook(() => {
    const [files, setFiles] = useState<File[]>(() => init.files ?? [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')]);
    const [canvases, setCanvases] = useState<CanvasItem[]>(() => init.canvases ?? cardsOf(files));
    const [surfaceStates, setSurfaceStates] = useState<SurfaceState[]>(init.surfaceStates ?? []);
    const [activeSurfaceKey, setActiveSurfaceKey] = useState(init.activeSurfaceKey ?? 'default');
    const [activeCanvasIdx, setActiveCanvasIdx] = useState<number | null>(null);
    const [editingCanvas, setEditingCanvas] = useState<CanvasItem | null>(null);
    const [swapSource, setSwapSource] = useState<{ idx: number; surfaceKey: string | null } | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState<{ idx: number; surfaceKey: string | null } | null>(null);
    const [qtyUnder, setQtyUnder] = useState<{ uploaded: number; needed: number } | null>(null);
    const [dragOverIdx, setDragOverIdx] = useState<{ idx: number; surfaceKey: string | null } | null>(null);
    const [heicConverting, setHeicConverting] = useState(false);
    const [unsupportedWarning, setUnsupportedWarning] = useState<string | null>(null);
    // The page's own latest-state refs (page.tsx), kept the same way.
    const surfaceStatesRef = useRef(surfaceStates);
    useEffect(() => { surfaceStatesRef.current = surfaceStates; }, [surfaceStates]);
    const activeSurfaceKeyRef = useRef(activeSurfaceKey);
    useEffect(() => { activeSurfaceKeyRef.current = activeSurfaceKey; }, [activeSurfaceKey]);
    const templateRef = useRef<LayoutTemplate | null>(init.template ?? null);
    const actions = useCardActions({
      layout: init.layout ?? LAYOUT, files, setFiles, canvases, setCanvases, surfaceStates, setSurfaceStates, activeSurfaceKey, setActiveSurfaceKey,
      normalizedLayoutState: { _raw: { name: 'x' } } as never, activeCanvasIdx, setActiveCanvasIdx, setEditingCanvas, renderCanvas,
      generateCanvasesForLayout: generateCanvasesForLayout as never, repositionMode: false, swapSource, setSwapSource,
      deleteConfirm, setDeleteConfirm, orderQty: init.orderQty ?? null, setQtyUnder, dragOverIdx, setDragOverIdx,
      isProcessing: init.isProcessing ?? false, heicConverting, setHeicConverting, expandPdfPages, serverHeicConvert: undefined,
      setUnsupportedWarning, onPhotoForCard, setNotice, surfaceStatesRef, activeSurfaceKeyRef, templateRef,
      editorBackRef: init.editorBackRef,
      beforeOpenEditor: init.beforeOpenEditor,
    });
    return { ...actions, files, canvases, surfaceStates, setSurfaceStates, activeSurfaceKey, activeCanvasIdx, editingCanvas, swapSource, setSwapSource, deleteConfirm, qtyUnder, dragOverIdx, heicConverting, unsupportedWarning };
  });
}
const names = (fs: File[]) => fs.map(f => f.name);
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const dragEvent = (data: Record<string, string> = {}, files: File[] = []) => {
  const store: Record<string, string> = { ...data };
  return {
    preventDefault: jest.fn(),
    dataTransfer: { files, getData: (k: string) => store[k] ?? '', setData: (k: string, v: string) => { store[k] = v; }, effectAllowed: '' },
    store,
  } as unknown as React.DragEvent & { store: Record<string, string> };
};

beforeEach(() => {
  jest.clearAllMocks();
  window.history.replaceState(null, '', '/editor/layout/x?order_id=PE-1');
});

describe('useCardActions — the editor', () => {
  it('opens a card in the editor with its own copy of the frames, and records it in the URL', async () => {
    const { result } = setup();
    await act(async () => { await result.current.openEditor(1); });
    expect(result.current.activeCanvasIdx).toBe(1);
    expect(result.current.editingCanvas).toEqual(result.current.canvases[1]);
    expect(result.current.editingCanvas!.frames[0].offset).not.toBe(result.current.canvases[1].frames[0].offset);
    expect(new URLSearchParams(window.location.search).get('canvas')).toBe('1');
    act(() => result.current.closeEditor());
    expect(result.current.activeCanvasIdx).toBeNull();
    expect(result.current.editingCanvas).toBeNull();
    expect(window.location.search).toBe('?order_id=PE-1');
  });

  it('a ?canvas= link opens that card once the cards exist', () => {
    window.history.replaceState(null, '', '/editor/layout/x?canvas=2');
    const { result } = setup();
    expect(result.current.activeCanvasIdx).toBe(2);
    expect(result.current.editingCanvas?.id).toBe(2);
  });

  it('dashboard: Back closes a card opened from a ?canvas= link, and Forward does not leave it to open by itself', async () => {
    const pushState = jest.spyOn(window.history, 'pushState');
    const pop = (address: string) => act(async () => {
      window.history.replaceState(null, '', address);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    window.history.replaceState(null, '', '/editor/layout/x?canvas=2');
    const { result } = setup({ editorBackRef: { current: null } });
    expect(result.current.activeCanvasIdx).toBe(2);
    expect(pushState).toHaveBeenCalledTimes(1);
    // The step behind the editor names no card.
    expect(String(pushState.mock.calls[0][2])).not.toContain('canvas=');
    expect(window.location.search).toBe('?canvas=2');
    await pop('/editor/layout/x');
    expect(result.current.activeCanvasIdx).toBeNull();
    await pop('/editor/layout/x?canvas=2');
    expect(window.location.search).toBe('');
    await act(async () => { result.current.handleQuickToggleBlur(0); });
    expect(result.current.activeCanvasIdx).toBeNull();
    pushState.mockRestore();
  });

  it('ignores a ?canvas= past the last card', () => {
    window.history.replaceState(null, '', '/editor/layout/x?canvas=3');
    expect(setup().result.current.activeCanvasIdx).toBeNull();
  });

  it('opening a card mid-toggle waits for the toggle, so the editor sees the new state', async () => {
    let finish!: () => void;
    renderCanvas.mockImplementationOnce(() => new Promise(r => { finish = () => r('data:new'); }));
    const { result } = setup();
    act(() => result.current.handleQuickToggleBlur(0));
    await waitFor(() => expect(renderCanvas).toHaveBeenCalled());
    let opened!: Promise<void>;
    act(() => { opened = result.current.openEditor(0); });
    expect(result.current.editingCanvas).toBeNull();
    await act(async () => { finish(); await opened; });
    expect(result.current.editingCanvas!.frames[0].fillStyle).toBe('blur');
  });
});

describe('useCardActions — quick actions', () => {
  it('rotate turns the photo 90° and re-crops an untouched cover photo', async () => {
    const { result } = setup();
    await act(async () => { result.current.handleQuickRotate(1); });
    await waitFor(() => expect(result.current.canvases[1].frames[0].rotation).toBe(90));
    expect(calculateSmartCropOffsets).toHaveBeenCalledWith({}, 1200, 1800, 90);
    expect(result.current.canvases[1].frames[0].offset).toEqual({ x: 7, y: -3 });
    expect(result.current.canvases[1].dataUrl).toBe('data:new');
    expect(renderCanvas).toHaveBeenCalledWith(expect.anything(), { thumbnail: true });
    expect(result.current.canvases[0].frames[0].rotation).toBe(0);
  });

  it('rotate keeps a photo the customer moved where they put it', async () => {
    const moved = canvas({}, [frame({ offset: { x: 30, y: 0 } })]);
    const { result } = setup({ canvases: [moved] });
    await act(async () => { result.current.handleQuickRotate(0); });
    await waitFor(() => expect(result.current.canvases[0].frames[0].rotation).toBe(90));
    expect(result.current.canvases[0].frames[0].offset).toEqual({ x: 30, y: 0 });
    expect(calculateSmartCropOffsets).not.toHaveBeenCalled();
  });

  it('fit/cover: cover re-crops, fit centres', async () => {
    const { result } = setup({ canvases: [canvas({}, [frame({ fitMode: 'contain' })]), canvas({}, [frame({ offset: { x: 5, y: 5 } })])] });
    await act(async () => { result.current.handleQuickToggleFit(0); result.current.handleQuickToggleFit(1); });
    await waitFor(() => expect(result.current.canvases[1].frames[0].fitMode).toBe('contain'));
    expect(result.current.canvases[0].frames[0]).toMatchObject({ fitMode: 'cover', offset: { x: 7, y: -3 } });
    expect(result.current.canvases[1].frames[0].offset).toEqual({ x: 0, y: 0 });
  });

  it('blur toggles on every frame of the card, and back off', async () => {
    const { result } = setup({ canvases: [canvas({}, [frame(), frame()])] });
    await act(async () => { result.current.handleQuickToggleBlur(0); });
    await waitFor(() => expect(result.current.canvases[0].frames.map(f => f.fillStyle)).toEqual(['blur', 'blur']));
    await act(async () => { result.current.handleQuickToggleBlur(0); });
    await waitFor(() => expect(result.current.canvases[0].frames.map(f => f.fillStyle)).toEqual([undefined, undefined]));
  });

  it('a card whose photo could not be recovered keeps its saved preview', async () => {
    const { result } = setup({ canvases: [canvas({ dataUrl: 'data:saved' }, [frame({ originalFile: null })])] });
    await act(async () => { result.current.handleQuickToggleBlur(0); });
    await waitFor(() => expect(result.current.canvases[0].frames[0].fillStyle).toBe('blur'));
    expect(renderCanvas).not.toHaveBeenCalled();
    expect(result.current.canvases[0].dataUrl).toBe('data:saved');
  });

  it('on a multi-surface product, acts on that side, and on the visible cards only when it is the active side', async () => {
    const sides = [side('front', [photo('f.jpg')]), side('back', [photo('b.jpg')])];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', canvases: sides[0].canvases });
    await act(async () => { result.current.handleQuickToggleBlur(0, 'back'); });
    await waitFor(() => expect(result.current.surfaceStates[1].canvases[0].frames[0].fillStyle).toBe('blur'));
    expect(result.current.canvases[0].frames[0].fillStyle).toBeUndefined();
    await act(async () => { result.current.handleQuickToggleBlur(0, 'front'); });
    await waitFor(() => expect(result.current.canvases[0].frames[0].fillStyle).toBe('blur'));
  });
});

describe('useCardActions — remove', () => {
  it('asks first, then removes that card and its photo, and re-checks the ordered quantity', () => {
    const { result } = setup({ orderQty: 3 });
    act(() => result.current.handleQuickDelete(1));
    expect(result.current.deleteConfirm).toEqual({ idx: 1, surfaceKey: null });
    expect(result.current.canvases).toHaveLength(3);
    act(() => result.current.confirmDelete());
    expect(result.current.canvases.map(c => c.id)).toEqual([0, 2]);
    expect(names(result.current.files)).toEqual(['a.jpg', 'c.jpg']);
    expect(result.current.qtyUnder).toEqual({ uploaded: 2, needed: 3 });
    expect(result.current.deleteConfirm).toBeNull();
  });

  it('on a collage, removes the card’s whole block of photos', () => {
    const files = ['1', '2', '3', '4', '5', '6'].map(n => photo(`${n}.jpg`));
    const layout = { ...LAYOUT, frames: [LAYOUT.frames[0], LAYOUT.frames[0]] };
    const { result } = setup({ files, layout, canvases: cardsOf(files, 2) });
    act(() => result.current.handleQuickDelete(1));
    act(() => result.current.confirmDelete());
    expect(names(result.current.files)).toEqual(['1.jpg', '2.jpg', '5.jpg', '6.jpg']);
  });

  it('on a multi-surface product, empties that side', () => {
    const sides = [side('front', [photo('f.jpg')]), side('back', [photo('b.jpg')])];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'back', files: [photo('b.jpg')], canvases: sides[1].canvases });
    act(() => result.current.handleQuickDelete(0, 'back'));
    act(() => result.current.confirmDelete());
    expect(result.current.surfaceStates[1]).toMatchObject({ files: [], canvases: [] });
    expect(result.current.surfaceStates[0].files).toHaveLength(1);
    expect(result.current.files).toEqual([]);
    expect(result.current.canvases).toEqual([]);
  });
});

describe('useCardActions — swap and drag', () => {
  it('tap-to-swap: the next card tapped swaps photos with the picked one', async () => {
    const { result } = setup();
    act(() => result.current.setSwapSource({ idx: 0, surfaceKey: null }));
    await act(async () => { result.current.handleCardClick(2); });
    expect(names(result.current.files)).toEqual(['c.jpg', 'b.jpg', 'a.jpg']);
    expect(result.current.swapSource).toBeNull();
    expect(result.current.activeCanvasIdx).toBeNull();
  });

  it('tapping the picked card again just puts it down', async () => {
    const { result } = setup();
    act(() => result.current.setSwapSource({ idx: 1, surfaceKey: null }));
    await act(async () => { result.current.handleCardClick(1); });
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(result.current.swapSource).toBeNull();
  });

  it('without a picked card, a tap opens the editor', async () => {
    const { result } = setup();
    await act(async () => { result.current.handleCardClick(2); });
    expect(result.current.activeCanvasIdx).toBe(2);
  });

  it('dragging a card carries its index (and side), and dropping it on another swaps them', async () => {
    const { result } = setup();
    const start = dragEvent();
    act(() => result.current.handleDragStart(start, 0));
    expect(start.store).toEqual({ canvasIdx: '0' });
    const over = dragEvent();
    act(() => result.current.handleDragOver(over, 2));
    expect(over.preventDefault).toHaveBeenCalled();
    expect(result.current.dragOverIdx).toEqual({ idx: 2, surfaceKey: null });
    await act(async () => { await result.current.handleDrop(dragEvent(start.store), 2); });
    expect(names(result.current.files)).toEqual(['c.jpg', 'b.jpg', 'a.jpg']);
    expect(result.current.dragOverIdx).toBeNull();
    const surfaceStart = dragEvent();
    act(() => result.current.handleDragStart(surfaceStart, 0, 'back'));
    expect(surfaceStart.store).toEqual({ canvasIdx: '0', surfaceKey: 'back' });
  });

  it('dropping photos from the desktop puts them on that card, skipping what cannot print', async () => {
    const { result } = setup();
    await act(async () => { await result.current.handleDrop(dragEvent({}, [photo('new.jpg'), new File(['x'], 'logo.svg')]), 1); });
    expect(names(result.current.files)).toEqual(['a.jpg', 'new.jpg', 'c.jpg']);
    expect(result.current.unsupportedWarning).toBe('skipped logo.svg');
  });

  it('several photos dropped on a one-design product fill its one card and add no more', async () => {
    const { result } = setup({ files: [photo('a.jpg')], layout: { ...LAYOUT, singleDesign: true } as never });
    await act(async () => { await result.current.handleDrop(dragEvent({}, [photo('x.jpg'), photo('y.jpg')]), 0); });
    expect(names(result.current.files)).toEqual(['x.jpg']);
    expect(setNotice).toHaveBeenCalledWith('This product takes one design per order, so only the first photo was used.');
  });

  it('an iPhone photo shows the converting card while it converts', async () => {
    let finish!: () => void;
    jest.mocked(convertAndPartitionFiles).mockImplementationOnce((files) => new Promise(r => { finish = () => r({ accepted: files, warning: null }); }));
    const { result } = setup();
    const heic = new File(['x'], 'IMG_1.HEIC');
    let dropped!: Promise<void>;
    act(() => { dropped = result.current.handleDrop(dragEvent({}, [heic]), 0); });
    await waitFor(() => expect(result.current.heicConverting).toBe(true));
    await act(async () => { finish(); await dropped; });
    expect(jest.mocked(isHeicPhoto).mock.calls[0][0]).toBe(heic);
    expect(result.current.heicConverting).toBe(false);
    expect(names(result.current.files)[0]).toBe('IMG_1.HEIC');
  });

  it('a drop onto one side of a multi-surface product fills that side, up to its frames', async () => {
    const sides = [side('front', []), side('back', [])];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'back', files: [], canvases: [] });
    await act(async () => { await result.current.handleDrop(dragEvent({}, [photo('x.jpg'), photo('y.jpg')]), 0, 'back'); });
    expect(expandPdfPages).toHaveBeenCalledWith(expect.any(Array), { maxSelectable: 1 });
    expect(names(result.current.surfaceStates[1].files)).toEqual(['x.jpg']);
    expect(result.current.surfaceStates[0].files).toEqual([]);
    expect(names(result.current.files)).toEqual(['x.jpg']);
    expect(result.current.canvases[0].dataUrl).toBe('data:x.jpg');
  });

  it('photos dropped on a side are matched against that side’s own cards, never the open side’s', async () => {
    const sides = [side('front', [photo('f.jpg')]), side('back', [photo('b.jpg')])];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: sides[0].files, canvases: sides[0].canvases });
    await act(async () => { await result.current.handleDrop(dragEvent({}, [photo('x.jpg')]), 0, 'back'); });
    expect((generateCanvasesForLayout.mock.lastCall as unknown[])[3]).toBe(sides[1].canvases);
  });

  it('swapping two sides of the same shape moves their cards whole and redraws both', async () => {
    const [f, b] = [photo('f.jpg'), photo('b.jpg')];
    const text = { id: 'o-1', type: 'text', text: 'Front words' } as never;
    // The lists are left empty on purpose: a swap reads the cards, not the lists
    // (a restore fills only the open side's list).
    const sides = [
      side('front', [], [canvas({ id: 0, overlays: [text], bgColor: '#ff0000' }, [frame({ originalFile: f })])]),
      side('back', [], [canvas({ id: 0 }, [frame({ originalFile: b })])]),
    ];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: [f], canvases: sides[0].canvases });
    await act(async () => { await result.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    const [front, back] = result.current.surfaceStates;
    expect(front.canvases[0].frames[0].originalFile).toBe(b);
    expect(back.canvases[0].frames[0].originalFile).toBe(f);
    // The card goes whole: the text and the colour travel with the photo.
    expect(back.canvases[0].overlays).toEqual([text]);
    expect(back.canvases[0].bgColor).toBe('#ff0000');
    expect([front, back].map(s => names(s.files))).toEqual([['b.jpg'], ['f.jpg']]);
    expect(names(result.current.files)).toEqual(['b.jpg']);
    expect(result.current.canvases[0]).toBe(front.canvases[0]);
    expect(generateCanvasesForLayout).not.toHaveBeenCalled();
    expect(renderCanvas).toHaveBeenCalledTimes(2);
  });

  it('swapping sides of different sizes lays each side\'s photos out again from its cards', async () => {
    const [f, b] = [photo('f.jpg'), photo('b.jpg')];
    const wide = { ...side('back', [], [canvas({ id: 0 }, [frame({ originalFile: b })])]), def: { canvas: { width: 1200, height: 900 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] } } as unknown as SurfaceState;
    const sides = [side('front', [], [canvas({ id: 0 }, [frame({ originalFile: f })])]), wide];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: [f], canvases: sides[0].canvases });
    await act(async () => { await result.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    // Each side is handed the photos of the other's cards (the back first, as the target).
    expect(jest.mocked(generateCanvasesForLayout).mock.calls.map(([, laidOut]) => names(laidOut))).toEqual([['f.jpg'], ['b.jpg']]);
    // Each card is drawn again with what it brought from its old side.
    expect(renderCanvas).toHaveBeenCalledTimes(2);
  });

  it('each side is handed no more photos than it has print areas', async () => {
    const [f1, f2, b] = [photo('f1.jpg'), photo('f2.jpg'), photo('b.jpg')];
    const spread = {
      ...side('front', [], [canvas({ id: 0 }, [frame({ id: 0, originalFile: f1 }), frame({ id: 1, originalFile: f2 })])]),
      def: { canvas: { width: 1200, height: 900 }, frames: [{ x: 0, y: 0, width: 0.5, height: 1 }, { x: 0.5, y: 0, width: 0.5, height: 1 }] },
    } as unknown as SurfaceState;
    const sides = [spread, side('back', [], [canvas({ id: 0 }, [frame({ originalFile: b })])])];
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: [f1, f2], canvases: sides[0].canvases });
    await act(async () => { await result.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    // The one-print-area back is handed one of the spread's two photos, and the
    // two-print-area front the back's one: a second photo on the back would
    // spill into a card that side has no page for.
    expect(jest.mocked(generateCanvasesForLayout).mock.calls.map(([, laidOut]) => names(laidOut))).toEqual([['f1.jpg'], ['b.jpg']]);
  });

  it('a photo that arrives while the swapped cards are being drawn is kept', async () => {
    const [f, arrived] = [photo('f.jpg'), photo('b.jpg')];
    // The back's photo is not on this device yet: its card waits (a restore is still bringing photos in).
    const waiting = canvas({ id: 0 }, [frame({ originalFile: null, fileId: 'b-1', fileName: 'b.jpg' } as Partial<FrameState>)]);
    const sides = [side('front', [], [canvas({ id: 0 }, [frame({ originalFile: f })])]), side('back', [], [waiting])];
    const held = deferred<string>();
    renderCanvas.mockImplementationOnce(() => held.promise);
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: [f], canvases: sides[0].canvases });
    let swap!: Promise<void>;
    await act(async () => { swap = result.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    // The waiting card now sits on the front. Its photo arrives while the other card is still being drawn.
    act(() => {
      result.current.setSurfaceStates(prev => prev.map(x => (x.key === 'front'
        ? { ...x, canvases: x.canvases.map(c => ({ ...c, frames: c.frames.map(fr => ({ ...fr, originalFile: arrived })) })) }
        : x)));
    });
    await act(async () => { held.resolve('data:late'); await swap; });
    const [front, back] = result.current.surfaceStates;
    expect(front.canvases[0].frames[0].originalFile).toBe(arrived);
    expect(back.canvases[0].frames[0].originalFile).toBe(f);
    // The picture drawn for the card that did not change went onto that card.
    expect(back.canvases[0].dataUrl).toBe('data:late');
  });

  it.each(['the same', 'different'])('swapping sides of %s size keeps each side\'s template decoration where it is, and moves what the customer added', async (size) => {
    const [f, b] = [photo('f.jpg'), photo('b.jpg')];
    const decor = (text: string) => ({ type: 'text', id: text, text, x: 50, y: 10, fontSize: 40, color: '#000000', fontFamily: 'Inter', textAlign: 'center', rotation: 0 });
    const template = {
      id: 'tpl-1', layoutName: 'x', displayName: 'T', thumbnailUrl: null,
      decoration: { surfaces: {
        front: { bgColor: '#ffe0e0', overlays: [decor('FRONT DECOR')] },
        back: { bgColor: '#e0e0ff', overlays: [decor('BACK DECOR')] },
      } },
    } as unknown as LayoutTemplate;
    const own = (text: string) => ({ ...decor(text), id: `own-${text}` }) as never;
    const tagged = (text: string) => ({ ...decor(text), templateId: 'tpl-1' }) as never;
    const sides = [
      side('front', [], [canvas({ id: 0, overlays: [tagged('FRONT DECOR'), own('Happy birthday')], bgColor: '#ffe0e0' }, [frame({ originalFile: f })])]),
      side('back', [], [canvas({ id: 0, overlays: [tagged('BACK DECOR'), own('Thank you')], bgColor: '#e0e0ff' }, [frame({ originalFile: b })])]),
    ];
    if (size === 'different') {
      sides[1] = { ...sides[1], def: { canvas: { width: 1200, height: 900 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] } } as unknown as SurfaceState;
      // Both sides are laid out again, so the stand-in builder must put the photos on its cards.
      generateCanvasesForLayout.mockImplementationOnce(async (_l, files) => cardsOf(files)).mockImplementationOnce(async (_l, files) => cardsOf(files));
    }
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: [f], canvases: sides[0].canvases, template });
    await act(async () => { await result.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    const [front, back] = result.current.surfaceStates;
    const words = (c: CanvasItem) => c.overlays.map(o => (o.type === 'text' ? o.text : o.id));
    // Photos and the customer's own text swapped; each side kept its own decoration and colours.
    expect(front.canvases[0].frames[0].originalFile).toBe(b);
    expect(words(front.canvases[0])).toEqual(['FRONT DECOR', 'Thank you']);
    expect(front.canvases[0].bgColor).toBe('#ffe0e0');
    expect(back.canvases[0].frames[0].originalFile).toBe(f);
    expect(words(back.canvases[0])).toEqual(['BACK DECOR', 'Happy birthday']);
    expect(back.canvases[0].bgColor).toBe('#e0e0ff');
  });

  it('swapping sides of different sizes does nothing, and says so, when a side changed while its photos were laid out again', async () => {
    const [f, b] = [photo('f.jpg'), photo('b.jpg')];
    const wide = { ...side('back', [], [canvas({ id: 0 }, [frame({ originalFile: b })])]), def: { canvas: { width: 1200, height: 900 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] } } as unknown as SurfaceState;
    const sides = [side('front', [], [canvas({ id: 0 }, [frame({ originalFile: f })])]), wide];
    const held = deferred<CanvasItem[]>();
    generateCanvasesForLayout.mockImplementationOnce(() => held.promise);
    const { result } = setup({ surfaceStates: sides, activeSurfaceKey: 'front', files: [f], canvases: sides[0].canvases });
    let swap!: Promise<void>;
    await act(async () => { swap = result.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    // The back's card changes while the photos are being laid out.
    const changed = [canvas({ id: 0, bgColor: '#123456' }, [frame({ originalFile: b })])];
    act(() => { result.current.setSurfaceStates(prev => prev.map(x => (x.key === 'back' ? { ...x, canvases: changed } : x))); });
    await act(async () => { held.resolve([canvas()]); await swap; });
    expect(result.current.surfaceStates[0].canvases).toBe(sides[0].canvases);
    expect(result.current.surfaceStates[1].canvases).toBe(changed);
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('try the swap again'));
  });

  it('ignores drops while photos are processing', async () => {
    const { result } = setup({ isProcessing: true });
    await act(async () => { await result.current.handleDrop(dragEvent({ canvasIdx: '0' }), 2); });
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  });
});


// A design that came back with a photo this device does not hold: its card is
// on screen, waiting, and the page's photo list has no entry for it, so the
// list's positions are not the cards' (card-photos.ts).
describe('useCardActions — a card waiting for its photo', () => {
  const a = photo('a.jpg');
  const c = photo('c.jpg');
  const waiting = frame({ originalFile: null, fileId: 'f-2', fileName: 'b.jpg' });
  const text = { id: 't', type: 'text', text: 'Hi' } as unknown as CanvasItem['overlays'][number];
  const cards = () => [
    canvas({ id: 0 }, [frame({ originalFile: a })]),
    canvas({ id: 1, overlays: [text] }, [waiting]),
    canvas({ id: 2, dataUrl: 'data:c' }, [frame({ originalFile: c, rotation: 90 })]),
  ];
  const shown = (cs: CanvasItem[]) => cs.map(card => card.frames[0].originalFile?.name ?? `waiting:${card.frames[0].fileName}`);

  it('removing the waiting card leaves the others and their photos', () => {
    const before = cards();
    const { result } = setup({ files: [a, c], canvases: before, orderQty: 3 });
    act(() => result.current.handleQuickDelete(1));
    act(() => result.current.confirmDelete());
    expect(shown(result.current.canvases)).toEqual(['a.jpg', 'c.jpg']);
    expect(result.current.canvases[1].frames[0].rotation).toBe(90);
    expect(names(result.current.files)).toEqual(['a.jpg', 'c.jpg']);
    // The cards are already right: the list is written back marked as on them, so nothing rebuilds them.
    expect(filesAreOnCards(result.current.files)).toBe(true);
    // The cards that are left are the very objects they were.
    expect(result.current.canvases[0]).toBe(before[0]);
    expect(result.current.canvases[1]).toBe(before[2]);
    expect(result.current.qtyUnder).toEqual({ uploaded: 2, needed: 3 });
  });

  it('removing another card leaves the waiting card waiting', () => {
    const { result } = setup({ files: [a, c], canvases: cards() });
    act(() => result.current.handleQuickDelete(2));
    act(() => result.current.confirmDelete());
    expect(shown(result.current.canvases)).toEqual(['a.jpg', 'waiting:b.jpg']);
    expect(result.current.canvases[1].overlays).toEqual([text]);
    expect(names(result.current.files)).toEqual(['a.jpg']);
  });

  it('swapping two cards moves each whole, and the waiting card stays where it is', async () => {
    const { result } = setup({ files: [a, c], canvases: cards() });
    act(() => result.current.setSwapSource({ idx: 0, surfaceKey: null }));
    await act(async () => { result.current.handleCardClick(2); });
    expect(shown(result.current.canvases)).toEqual(['c.jpg', 'waiting:b.jpg', 'a.jpg']);
    expect(result.current.canvases[0]).toMatchObject({ dataUrl: 'data:c', frames: [{ rotation: 90 }] });
    expect(result.current.canvases[1].overlays).toEqual([text]);
    expect(names(result.current.files)).toEqual(['c.jpg', 'a.jpg']);
    expect(filesAreOnCards(result.current.files)).toBe(true);
  });

  it('one photo dropped on the waiting card goes into that card', async () => {
    onPhotoForCard.mockClear();
    const { result } = setup({ files: [a, c], canvases: cards() });
    const dropped = photo('again.jpg');
    await act(async () => { await result.current.handleDrop(dragEvent({}, [dropped]), 1); });
    expect(onPhotoForCard).toHaveBeenCalledWith(1, 0, dropped);
    // Nothing is written by position: that would be another card's place in the list.
    expect(names(result.current.files)).toEqual(['a.jpg', 'c.jpg']);
  });

  it('where the list and the cards agree, a dropped photo is placed as before', async () => {
    onPhotoForCard.mockClear();
    const { result } = setup();
    await act(async () => { await result.current.handleDrop(dragEvent({}, [photo('new.jpg')]), 1); });
    expect(onPhotoForCard).not.toHaveBeenCalled();
    expect(names(result.current.files)).toEqual(['a.jpg', 'new.jpg', 'c.jpg']);
    expect(filesAreOnCards(result.current.files)).toBe(false);
  });
});


describe('a card still loading its full-size photos when the cards change', () => {
  const sides = () => [side('front', [photo('a.jpg')]), side('back', [photo('b.jpg')])];
  type Hook = ReturnType<typeof setup>['result'];
  it.each<[string, Init, string | undefined, (r: Hook) => Promise<void>]>([
    ['a card is removed', {}, undefined, async r => { act(() => r.current.removeCards(new Set([0]))); }],
    ['two cards are swapped', {}, undefined, async r => {
      await act(async () => { await r.current.handleDrop(dragEvent({ canvasIdx: '0' }), 1); });
    }],
    ['a side is emptied', { surfaceStates: sides(), activeSurfaceKey: 'front' }, 'back', async r => {
      act(() => r.current.handleQuickDelete(0, 'back'));
      act(() => r.current.confirmDelete());
    }],
    ['two sides are swapped', { surfaceStates: sides(), activeSurfaceKey: 'front' }, 'back', async r => {
      await act(async () => { await r.current.handleDrop(dragEvent({ canvasIdx: '0', surfaceKey: 'front' }), 0, 'back'); });
    }],
  ])('does not open by its old place once %s', async (_what, init, key, change) => {
    const loading = deferred<void>();
    const { result } = setup({ ...init, beforeOpenEditor: () => loading.promise });
    let opening!: Promise<void>;
    act(() => { opening = result.current.openEditor(0, key); });
    await change(result);
    await act(async () => { loading.resolve(); await opening; });
    expect(result.current.editingCanvas).toBeNull();
    expect(result.current.activeCanvasIdx).toBeNull();
  });
});
