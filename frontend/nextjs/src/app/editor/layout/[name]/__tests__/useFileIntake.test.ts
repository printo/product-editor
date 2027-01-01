import { act, renderHook, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { useFileIntake } from '../useFileIntake';
import { reconcilePageCount } from '../book-pages';
import { duplicateFingerprint } from '@/lib/submit-guards';
import { filesAreOnCards, markFilesOnCards } from '../files-on-cards';
import type { BookLayoutLike } from '@/lib/book-layout';
import type { NormalizedLayout } from '@/lib/layout-utils';
import type { CanvasItem, FitMode, FrameState, SurfaceState } from '../types';

// HEIC "converts" by name; an .svg can't print; "cmyk" in a name is a CMYK
// JPEG; "cut" in a name is an incomplete download.
jest.mock('@/lib/heic-convert', () => ({
  isHeicFile: (f: File) => /\.heic$/i.test(f.name),
  isHeicPhoto: async (f: File) => /\.heic$/i.test(f.name),
  convertHeicFileIfNeeded: jest.fn(async (f: File) => f),
  convertAndPartitionFiles: jest.fn(async (files: File[]) => ({
    accepted: files.filter(f => !/\.svg$/i.test(f.name)),
    warning: files.some(f => /\.svg$/i.test(f.name)) ? 'skipped logo.svg' : null,
  })),
}));
jest.mock('@/lib/image-utils', () => ({
  detectJpegColorSpace: jest.fn(async (f: File) => (/cmyk/.test(f.name) ? 'CMYK' : 'RGB')),
  isImageComplete: jest.fn(async (f: File) => !/cut/.test(f.name)),
}));

const LAYOUT = { canvas: { width: 1200, height: 1800 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] };
const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg', lastModified: 1 });
const names = (fs: File[]) => fs.map(f => f.name);
const pick = (...files: File[]) => ({ target: { files } }) as unknown as React.ChangeEvent<HTMLInputElement>;
const generateCanvasesForLayout = jest.fn(async (_l: unknown, files: File[]) => files.map((f, i) => ({ id: i, dataUrl: `data:${f.name}` }) as CanvasItem));
const expandPdfPages = jest.fn(async (files: File[]) => files);
// A photo placed fresh: the turn and the crop stand out so a test can tell them from a card's own.
const buildFrame = jest.fn(async (_l: unknown, file: File, slot: number, fitMode: FitMode): Promise<FrameState> => ({
  id: slot, originalFile: file, fileName: file.name, fileSize: file.size, offset: { x: 5, y: 6 }, scale: 1, rotation: 90, fitMode, fillStyle: 'blur',
}));
const renderCanvas = jest.fn(async () => 'data:redrawn');
/** The cards the page builds from `files`: each print area holding its photo, with an edit of the customer's. */
const cardsOf = (files: File[], perCard = 1): CanvasItem[] =>
  Array.from({ length: Math.ceil(files.length / perCard) }, (_, c) => ({
    id: c, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: 'data:old',
    frames: files.slice(c * perCard, (c + 1) * perCard).map((f, i): FrameState => ({
      id: i, originalFile: f, fileId: `id-${f.name}`, fileName: f.name, fileSize: f.size, offset: { x: 1, y: 2 }, scale: 1.5, rotation: 0, fitMode: 'cover',
    })),
  }));

const BOOK = {
  name: 'book', productType: 'book',
  book: {
    pageCount: { min: 4, max: 16, step: 4, default: 4 }, gutterMm: 10,
    cover: { canvas: { width: 1000, height: 800 }, frames: [{ id: 'c', x: 0, y: 0, width: 1, height: 1 }] },
    innerPage: { canvas: { width: 900, height: 700 }, frames: [{ id: 'p', x: 0, y: 0, width: 1, height: 1 }] },
  },
} as unknown as BookLayoutLike;

type Init = {
  files?: File[]; canvases?: CanvasItem[]; surfaceStates?: SurfaceState[]; activeSurfaceKey?: string; orderQty?: number | null;
  photoStatus?: ReadonlyMap<string, 'arriving' | 'failed'>; isCalendarProduct?: boolean; book?: boolean; layout?: unknown; qtyUnder?: { uploaded: number; needed: number } | null;
};

/** The page's state around the hook, held the way the page holds it. */
function setup(init: Init = {}) {
  const uploadInput = document.createElement('input');
  const uploadClick = jest.spyOn(uploadInput, 'click').mockImplementation(() => {});
  const replaceInput = document.createElement('input');
  const replaceClick = jest.spyOn(replaceInput, 'click').mockImplementation(() => {});
  const bookStart = reconcilePageCount(BOOK, undefined, [], {});
  const hook = renderHook(() => {
    const [files, setFiles] = useState<File[]>(init.files ?? []);
    const [canvases, setCanvases] = useState<CanvasItem[]>(init.canvases ?? []);
    const globalFitModeRef = useRef<FitMode>('contain');
    const [surfaceStates, setSurfaceStates] = useState<SurfaceState[]>(init.surfaceStates ?? (init.book ? bookStart.visible : []));
    const [bookPageCount, setBookPageCount] = useState(init.book ? bookStart.resolvedCount : 0);
    const [bookHiddenPages, setBookHiddenPages] = useState<Record<string, SurfaceState>>({});
    const [pendingBookOverflow, setPendingBookOverflow] = useState<{ files: File[]; currentCapacity: number; suggestedCount: number; roomAfter: number } | null>(null);
    const [qtyUnder, setQtyUnder] = useState(init.qtyUnder ?? null);
    const [isProcessing, setIsProcessing] = useState(false);
    const [heicConverting, setHeicConverting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [colorWarning, setColorWarning] = useState<string | null>(null);
    const [uploadWarning, setUploadWarning] = useState<string | null>(null);
    const [unsupportedWarning, setUnsupportedWarning] = useState<string | null>(null);
    const canvasesRef = useRef(canvases); canvasesRef.current = canvases;
    const surfaceStatesRef = useRef(surfaceStates); surfaceStatesRef.current = surfaceStates;
    const bookHiddenPagesRef = useRef(bookHiddenPages); bookHiddenPagesRef.current = bookHiddenPages;
    const bookOverflowDecidedRef = useRef(false);
    const intentionalDupesRef = useRef(new Set<string>());
    const createdObjectURLs = useRef(new Set<string>(['blob:old']));
    const fileUrlCache = useRef(new WeakMap<File, string>());
    const skipNextGenerateRef = useRef(false);
    const [renderProgress, setRenderProgress] = useState<{ current: number; total: number } | null>(null);
    const uploadInputRef = useRef<HTMLInputElement | null>(uploadInput);
    const intake = useFileIntake({
      layout: init.layout ?? LAYOUT, files, setFiles, setCanvases, canvasesRef, surfaceStates, setSurfaceStates, surfaceStatesRef,
      activeSurfaceKey: init.activeSurfaceKey ?? (init.book ? 'cover' : 'front'),
      normalizedLayoutState: (init.book ? { _raw: BOOK } : { _raw: { name: 'x' } }) as unknown as NormalizedLayout,
      isCalendarProduct: init.isCalendarProduct ?? false, isBookProduct: init.book ?? false, bookPageCount, setBookPageCount,
      bookHiddenPages, setBookHiddenPages, bookHiddenPagesRef, bookOverflowDecidedRef, pendingBookOverflow, setPendingBookOverflow,
      orderQty: init.orderQty ?? null, qtyUnder, setQtyUnder, intentionalDupesRef, uploadInputRef, createdObjectURLs, fileUrlCache,
      generateCanvasesForLayout, skipNextGenerateRef, expandPdfPages, serverHeicConvert: undefined, setHeicConverting, setIsProcessing,
      setError, setColorWarning, setUploadWarning, setUnsupportedWarning, buildFrame, renderCanvas, globalFitModeRef, setRenderProgress,
      restoredPhotoStatus: init.photoStatus,
    });
    intake.replacePhotoInputRef.current = replaceInput;
    return {
      ...intake, files, setFiles, canvases, setCanvases, surfaceStates, bookPageCount, bookHiddenPages, pendingBookOverflow, qtyUnder, isProcessing,
      heicConverting, error, colorWarning, uploadWarning, unsupportedWarning, intentionalDupesRef, createdObjectURLs, skipNextGenerateRef, renderProgress,
      bookOverflowDecidedRef,
    };
  });
  return { ...hook, uploadClick, replaceClick };
}
const run = async (fn: () => unknown) => { await act(async () => { await fn(); }); };

beforeEach(() => {
  jest.clearAllMocks();
  generateCanvasesForLayout.mockImplementation(async (_l: unknown, files: File[]) => files.map((f, i) => ({ id: i, dataUrl: `data:${f.name}` }) as CanvasItem));
});

describe('useFileIntake — Add Photos', () => {
  it('appends: a second pick adds to the photos already there, never replaces them', async () => {
    const { result } = setup({ files: [photo('a.jpg')] });
    await run(() => result.current.handleFileChange(pick(photo('b.jpg'), photo('c.jpg'))));
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  });

  it('leaves out an empty slot in the photo list instead of losing the pick (production, 2026-12-08)', async () => {
    const withGap = [photo('a.jpg')];
    withGap[2] = photo('c.jpg');                    // position 1 was never set
    const { result } = setup({ files: withGap });
    await run(() => result.current.handleFileChange(pick(photo('d.jpg'))));
    expect(names(result.current.files)).toEqual(['a.jpg', 'c.jpg', 'd.jpg']);
    expect(result.current.error).toBeNull();
  });

  it('starts every pick clean: previous preview URLs are revoked', async () => {
    const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const { result } = setup();
    await run(() => result.current.handleFileChange(pick(photo('a.jpg'))));
    expect(revoke).toHaveBeenCalledWith('blob:old');
    expect(result.current.createdObjectURLs.current.size).toBe(0);
    revoke.mockRestore();
  });

  it('keeps the address of a picture on top of a card, which stays on the card', async () => {
    const [a] = [photo('a.jpg')];
    const cards = [{ ...cardsOf([a])[0], overlays: [{ id: 'o', type: 'image', source: 'local', src: 'blob:on-top' } as never] }];
    const { result } = setup({ files: [a], canvases: cards });
    result.current.createdObjectURLs.current.add('blob:on-top');
    const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    await run(() => result.current.handleFileChange(pick(photo('b.jpg'))));
    expect(revoke.mock.calls).toEqual([['blob:old']]);
    revoke.mockRestore();
  });

  it('names files it can’t print, and keeps the rest', async () => {
    const { result } = setup();
    await run(() => result.current.handleFileChange(pick(photo('a.jpg'), new File(['x'], 'logo.svg'))));
    expect(result.current.unsupportedWarning).toBe('skipped logo.svg');
    expect(names(result.current.files)).toEqual(['a.jpg']);
  });

  it('a pick of nothing printable changes nothing', async () => {
    const { result } = setup({ files: [photo('a.jpg')] });
    await run(() => result.current.handleFileChange(pick(new File(['x'], 'logo.svg'))));
    expect(names(result.current.files)).toEqual(['a.jpg']);
  });

  it('flags a CMYK photo', async () => {
    const { result } = setup();
    await run(() => result.current.handleFileChange(pick(photo('cmyk-scan.jpg'))));
    expect(result.current.colorWarning).toMatch(/^"cmyk-scan.jpg" use CMYK colour/);
  });

  it('a calendar keeps at most 12 pages of photos, and says so', async () => {
    const { result } = setup({ isCalendarProduct: true });
    await run(() => result.current.handleFileChange(pick(...Array.from({ length: 14 }, (_, i) => photo(`p${i}.jpg`)))));
    expect(result.current.files).toHaveLength(12);
    expect(result.current.uploadWarning).toBe('Calendars hold 12 photos — only the first 12 were kept.');
  });

  it('a multi-surface product deals the pick across its sides, one per print area', async () => {
    const side = (key: string) => ({ key, label: key, def: { frames: [{}] }, files: [], canvases: [], globalFitMode: 'cover' }) as unknown as SurfaceState;
    const { result } = setup({ surfaceStates: [side('front'), side('back')], activeSurfaceKey: 'back' });
    await run(() => result.current.handleFileChange(pick(photo('f.jpg'), photo('b.jpg'), photo('extra.jpg'))));
    // More photos than sides: held for Keep first 2 / Choose again.
    expect(result.current.overRoom).toBe(2);
    expect(names(result.current.pendingOverFiles ?? [])).toEqual(['f.jpg', 'b.jpg', 'extra.jpg']);
    await run(async () => result.current.handleOverConfirm(true));
    await run(async () => {});
    expect(result.current.surfaceStates.map(s => names(s.files))).toEqual([['f.jpg'], ['b.jpg']]);
    expect(names(result.current.files)).toEqual(['b.jpg']);
    expect(result.current.canvases[0].dataUrl).toBe('data:b.jpg');
    expect(result.current.sidesNotice).toBeNull();
    expect(result.current.pendingOverFiles).toBeNull();
    expect(result.current.isProcessing).toBe(false);
  });
});

describe('useFileIntake — a photo of the design arrives while others are added', () => {
  const [ph, late] = [photo('a.jpg'), photo('late.jpg')];
  /** a, one card that lost its photo (with a text), and one whose photo is still coming. */
  const threeCards = (): CanvasItem[] => {
    const cards = cardsOf([ph, photo('lost.jpg'), late]);
    return cards.map((c, i) => (i === 0 ? c : {
      ...c, overlays: i === 1 ? [{ id: 'o', type: 'text', text: 'Hi' } as never] : [], frames: c.frames.map(f => ({ ...f, originalFile: null })),
    }));
  };
  const coming = new Map([['id-late.jpg', 'arriving' as const]]);
  type Page = ReturnType<typeof setup>['result'];
  /** What the restore does when a photo comes back: the card first, then the list read from the cards. */
  const arrive = (result: Page) => {
    const now = result.current.canvases.map(c => ({ ...c, frames: c.frames.map(f => (f.fileId === 'id-late.jpg' ? { ...f, originalFile: late } : f)) }));
    result.current.setCanvases(now);
    result.current.setFiles(markFilesOnCards(now.flatMap(c => c.frames.flatMap(f => f.originalFile ?? []))));
  };
  /** Adds n.jpg, and has the late photo arrive while the add is held at `mock`. */
  const arriveDuring = async (result: Page, mock: jest.Mock, value: unknown) => {
    let release = () => {};
    mock.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(value); }));
    let adding: Promise<void> | undefined;
    await run(() => { adding = result.current.handleFileChange(pick(photo('n.jpg'))); });
    await waitFor(() => expect(mock).toHaveBeenCalled());
    await run(() => arrive(result));
    await run(() => { release(); return adding; });
  };
  const onCards = (result: Page) => result.current.canvases.map(c => c.frames?.[0].originalFile?.name ?? null);

  it('while the new photo is drawn: the list has both', async () => {
    const { result } = setup({ files: [ph], canvases: threeCards(), photoStatus: coming });
    await arriveDuring(result, renderCanvas, 'data:redrawn');
    expect(onCards(result)).toEqual(['a.jpg', 'n.jpg', 'late.jpg']);
    expect(names(result.current.files)).toEqual(['a.jpg', 'n.jpg', 'late.jpg']);
    expect(filesAreOnCards(result.current.files)).toBe(true);
  });

  it('while the pick is checked: nothing that came is dropped', async () => {
    const { isImageComplete } = jest.requireMock('@/lib/image-utils') as { isImageComplete: jest.Mock };
    const { result } = setup({ files: [ph], canvases: [threeCards()[0], threeCards()[2]], photoStatus: coming });
    await arriveDuring(result, isImageComplete, true);
    expect(names(result.current.files)).toEqual(['a.jpg', 'late.jpg', 'n.jpg']);
    expect(result.current.pendingRepick).toBeNull();
  });

  it('while "Keep first N" is on screen: the photo, the waiting card and its text stay, within the order', async () => {
    const { result } = setup({ files: [ph], canvases: threeCards(), photoStatus: coming, orderQty: 3 });
    await run(() => result.current.handleFileChange(pick(photo('n1.jpg'), photo('n2.jpg'), photo('n3.jpg'))));
    expect(result.current.pendingOverFiles).toHaveLength(4);
    await run(() => arrive(result));
    await run(() => result.current.handleOverConfirm(true));
    expect(onCards(result)).toEqual(['a.jpg', 'n1.jpg', 'late.jpg']);
    expect(result.current.canvases[1].overlays).toHaveLength(1);
    expect(names(result.current.files)).toEqual(['a.jpg', 'n1.jpg', 'late.jpg']);
  });

  /** A pick of `name` whose check does not end until `release` is called. */
  const heldPick = async (result: Page, name: string) => {
    const { isImageComplete } = jest.requireMock('@/lib/image-utils') as { isImageComplete: jest.Mock };
    let settle: (complete: boolean) => void = () => {};
    isImageComplete.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    let adding: Promise<void> | undefined;
    await run(() => { adding = result.current.handleFileChange(pick(photo(name))); });
    return (complete = true) => run(() => { settle(complete); return adding; });
  };

  it('and a second pick is made while the first is still checked: both picks stay', async () => {
    const { result } = setup({ files: [ph], canvases: [threeCards()[0], threeCards()[2]], photoStatus: coming });
    const release = await heldPick(result, 'n.jpg');
    await run(() => arrive(result));
    await run(() => result.current.handleFileChange(pick(photo('m.jpg'))));
    await release();
    expect(names(result.current.files)).toEqual(['a.jpg', 'late.jpg', 'm.jpg', 'n.jpg']);
  });

  it('and the first pick stops at the incomplete-photo prompt after the second was made: Keep adds it', async () => {
    const { result } = setup({ files: [ph], canvases: [threeCards()[0], threeCards()[2]], photoStatus: coming });
    const release = await heldPick(result, 'n.jpg');
    await run(() => arrive(result));
    await run(() => result.current.handleFileChange(pick(photo('m.jpg'))));
    await release(false);
    await run(() => result.current.handleTruncatedDecision('keep'));
    expect(names(result.current.files)).toEqual(['a.jpg', 'late.jpg', 'm.jpg', 'n.jpg']);
  });

  // The photo had failed to load, so its area was free to fill; the customer
  // tapped "try again" while the pick was checked, and it came after all.
  const failed = new Map([['id-late.jpg', 'failed' as const]]);
  const arriveIntoFilledArea = async (result: Page) => {
    generateCanvasesForLayout.mockImplementation(async (_l: unknown, files: File[]) => cardsOf(files));
    let release = () => {};
    renderCanvas.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve('data:redrawn'); }));
    let adding: Promise<void> | undefined;
    await run(() => { adding = result.current.handleFileChange(pick(photo('n1.jpg'), photo('n2.jpg'))); });
    await waitFor(() => expect(renderCanvas).toHaveBeenCalled());
    await run(() => arrive(result));
    await run(() => { release(); return adding; });
  };

  it('in the very area a new photo was going to: the new photo gets a card of its own', async () => {
    const { result } = setup({ files: [ph], canvases: threeCards(), photoStatus: failed });
    await arriveIntoFilledArea(result);
    expect(onCards(result)).toEqual(['a.jpg', 'n1.jpg', 'late.jpg', 'n2.jpg']);
    expect(names(result.current.files)).toEqual(['a.jpg', 'n1.jpg', 'late.jpg', 'n2.jpg']);
    expect(result.current.sidesNotice).toBeNull();
    expect(result.current.isProcessing).toBe(false);
  });

  it('after "try again" was tapped while the pick was checked: its area is kept for it, and both photos stay', async () => {
    const init: Init = { files: [ph], canvases: [threeCards()[0], threeCards()[2]], photoStatus: failed };
    const { result, rerender } = setup(init);
    generateCanvasesForLayout.mockImplementation(async (_l: unknown, files: File[]) => cardsOf(files));
    const release = await heldPick(result, 'n.jpg');
    init.photoStatus = coming;
    rerender();
    await release();
    await run(() => arrive(result));
    expect(onCards(result)).toEqual(['a.jpg', 'late.jpg', 'n.jpg']);
  });

  it('and the order has no room for one more: the page says a photo was not added', async () => {
    const { result } = setup({ files: [ph], canvases: threeCards(), photoStatus: failed, orderQty: 3 });
    await arriveIntoFilledArea(result);
    expect(onCards(result)).toEqual(['a.jpg', 'n1.jpg', 'late.jpg']);
    expect(result.current.sidesNotice).toMatch(/^1 photo wasn't added/);
  });

  it('a second pick took the free area while the first was still drawn: the first gets a card of its own', async () => {
    const { result } = setup({ files: [ph], canvases: threeCards(), photoStatus: coming });
    generateCanvasesForLayout.mockImplementation(async (_l: unknown, files: File[]) => cardsOf(files));
    let release = () => {};
    renderCanvas.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve('data:redrawn'); }));
    let adding: Promise<void> | undefined;
    await run(() => { adding = result.current.handleFileChange(pick(photo('n.jpg'))); });
    await waitFor(() => expect(renderCanvas).toHaveBeenCalled());
    await run(() => result.current.handleFileChange(pick(photo('m.jpg'))));
    await run(() => { release(); return adding; });
    expect(onCards(result)).toEqual(['a.jpg', 'm.jpg', null, 'n.jpg']);
    expect(names(result.current.files)).toEqual(['a.jpg', 'm.jpg', 'n.jpg']);
  });
});

describe('useFileIntake — the ordered quantity', () => {
  it('under the order: warns with the counts, and still takes the photos', async () => {
    const { result } = setup({ orderQty: 5 });
    await run(() => result.current.handleFileChange(pick(photo('a.jpg'), photo('b.jpg'))));
    expect(result.current.qtyUnder).toEqual({ uploaded: 2, needed: 5 });
    expect(result.current.files).toHaveLength(2);
  });

  it('over the order: a hard cap — the pick is held, and "Keep first N" keeps exactly N', async () => {
    const { result } = setup({ orderQty: 2, files: [photo('a.jpg')] });
    await run(() => result.current.handleFileChange(pick(photo('b.jpg'), photo('c.jpg'))));
    expect(names(result.current.pendingOverFiles!)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(names(result.current.files)).toEqual(['a.jpg']);
    act(() => result.current.handleOverConfirm(true));
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg']);
    expect(result.current.pendingOverFiles).toBeNull();
  });

  it('"Choose again" drops the pick and reopens the picker', async () => {
    const { result, uploadClick } = setup({ orderQty: 2, files: [photo('a.jpg'), photo('b.jpg')] });
    await run(() => result.current.handleFileChange(pick(photo('c.jpg'))));
    act(() => result.current.handleOverConfirm(false));
    expect(uploadClick).toHaveBeenCalledTimes(1);
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg']);
    expect(result.current.pendingOverFiles).toBeNull();
  });

  it('filling an order with repeats: the picked photos first, then cycling, all marked deliberate', async () => {
    const files = [photo('a.jpg'), photo('b.jpg')];
    const { result } = setup({ files, qtyUnder: { uploaded: 2, needed: 5 } });
    act(() => { result.current.setPickerSelected(new Set([1])); result.current.setShowAutoFillPicker(true); });
    act(() => result.current.handleFillWithPicked());
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg', 'b.jpg', 'a.jpg', 'b.jpg']);
    expect(result.current.intentionalDupesRef.current).toEqual(new Set(files.map(duplicateFingerprint)));
    expect(result.current.qtyUnder).toBeNull();
    expect(result.current.showAutoFillPicker).toBe(false);
    expect(result.current.pickerSelected.size).toBe(0);
  });
});

describe('useFileIntake — prompts that hold a pick', () => {
  it('an incomplete photo holds the pick; Remove drops it, Keep keeps it', async () => {
    const { result } = setup({ files: [photo('a.jpg')] });
    await run(() => result.current.handleFileChange(pick(photo('cut.jpg'), photo('b.jpg'))));
    expect(names(result.current.pendingTruncated!.bad)).toEqual(['cut.jpg']);
    expect(names(result.current.files)).toEqual(['a.jpg']);
    await run(() => result.current.handleTruncatedDecision('remove'));
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg']);
    await run(() => result.current.handleFileChange(pick(photo('cut2.jpg'))));
    await run(() => result.current.handleTruncatedDecision('keep'));
    expect(names(result.current.files)).toEqual(['a.jpg', 'b.jpg', 'cut2.jpg']);
  });

  it('removing every photo of a pick as incomplete says so', async () => {
    const { result } = setup();
    await run(() => result.current.handleFileChange(pick(photo('cut.jpg'))));
    await run(() => result.current.handleTruncatedDecision('remove'));
    expect(result.current.unsupportedWarning).toBe('All selected image was incomplete and removed — please re-upload.');
    expect(result.current.files).toEqual([]);
  });

  it('a pick that would drop edited pages asks first; Replace proceeds, Keep leaves everything', async () => {
    const edited = { id: 0, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
      frames: [{ id: 0, originalFile: photo('old.jpg'), offset: { x: 30, y: 0 }, scale: 1, rotation: 0 } as FrameState] } as CanvasItem;
    const { result } = setup({ canvases: [edited] });
    await run(() => result.current.handleFileChange(pick(photo('new.jpg'))));
    expect(result.current.pendingRepick).toMatchObject({ losingCount: 1 });
    expect(result.current.files).toEqual([]);
    await run(() => result.current.handleRepickConfirm(false));
    expect(result.current.files).toEqual([]);
    await run(() => result.current.handleFileChange(pick(photo('new.jpg'))));
    await run(() => result.current.handleRepickConfirm(true));
    expect(names(result.current.files)).toEqual(['new.jpg']);
  });

  it('a book with more photos than pages offers to extend; Extend adds the pages', async () => {
    const { result } = setup({ book: true });
    const many = Array.from({ length: 9 }, (_, i) => photo(`p${i}.jpg`));
    await run(() => result.current.handleFileChange(pick(...many)));
    expect(result.current.pendingBookOverflow).toMatchObject({ currentCapacity: 6, suggestedCount: 8 });
    await run(() => result.current.handleBookOverflowDecision('extend'));
    expect(result.current.bookPageCount).toBe(8);
    expect(result.current.surfaceStates.flatMap(s => names(s.files))).toEqual(names(many));
    expect(result.current.bookOverflowDecidedRef.current).toBe(false);
  });

  it('Keep-as-is uses the pages there are, and says how many photos fit', async () => {
    const { result } = setup({ book: true });
    await run(() => result.current.handleFileChange(pick(...Array.from({ length: 9 }, (_, i) => photo(`p${i}.jpg`)))));
    await run(() => result.current.handleBookOverflowDecision('keep'));
    expect(result.current.bookPageCount).toBe(4);
    expect(result.current.surfaceStates.flatMap(s => s.files)).toHaveLength(6);
    expect(result.current.sidesNotice).toBe("We used the first 6 photos you picked. 3 photos didn't fit.");
  });
});

describe('useFileIntake — Replace photo', () => {
  it('asks for one photo and puts it in exactly that slot', async () => {
    const files = [photo('a.jpg'), photo('b.jpg')];
    const { result, replaceClick } = setup({ files, canvases: cardsOf(files) });
    act(() => result.current.requestReplacePhoto(1, 0));
    expect(replaceClick).toHaveBeenCalledTimes(1);
    await run(() => result.current.handleReplaceFileSelected(photo('new.jpg')));
    expect(expandPdfPages).toHaveBeenCalledWith([expect.any(File)], { maxSelectable: 1 });
    expect(names(result.current.files)).toEqual(['a.jpg', 'new.jpg']);
  });

  it('on a collage, replaces that frame of that card', async () => {
    const collage = { ...LAYOUT, frames: [LAYOUT.frames[0], LAYOUT.frames[0]] };
    const files = ['1', '2', '3', '4'].map(n => photo(`${n}.jpg`));
    const { result } = setup({ layout: collage, files, canvases: cardsOf(files, 2) });
    act(() => result.current.requestReplacePhoto(1, 1));
    await run(() => result.current.handleReplaceFileSelected(photo('new.jpg')));
    expect(names(result.current.files)).toEqual(['1.jpg', '2.jpg', '3.jpg', 'new.jpg']);
  });

  it('refuses a file it can’t print, and an incomplete one', async () => {
    const { result } = setup({ files: [photo('a.jpg')] });
    act(() => result.current.requestReplacePhoto(0, 0));
    await run(() => result.current.handleReplaceFileSelected(new File(['x'], 'logo.svg')));
    expect(result.current.unsupportedWarning).toMatch(/logo\.svg/);
    act(() => result.current.requestReplacePhoto(0, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('cut.jpg')));
    expect(result.current.error).toBe('That image appears incomplete — please re-export it and try again.');
    expect(names(result.current.files)).toEqual(['a.jpg']);
  });

  it('does nothing without a requested slot', async () => {
    const { result } = setup({ files: [photo('a.jpg')] });
    await run(() => result.current.handleReplaceFileSelected(photo('new.jpg')));
    expect(names(result.current.files)).toEqual(['a.jpg']);
  });

  it('on a side of a multi-surface product, rebuilds that side and skips the page’s own rebuild', async () => {
    const back = { key: 'back', label: 'Back', def: { frames: [{}] }, files: [photo('b.jpg')], canvases: [], globalFitMode: 'cover' } as unknown as SurfaceState;
    const { result } = setup({ surfaceStates: [back], activeSurfaceKey: 'back', files: [photo('b.jpg')] });
    act(() => result.current.requestReplacePhoto(0, 0, 'back'));
    await run(() => result.current.handleReplaceFileSelected(photo('new.jpg')));
    expect(names(result.current.surfaceStates[0].files)).toEqual(['new.jpg']);
    expect(names(result.current.files)).toEqual(['new.jpg']);
    expect(result.current.skipNextGenerateRef.current).toBe(true);
  });

  // The photo goes into its own card. Everything else about that card, and
  // every other card, is the customer's and stays (card-photos.ts).
  const text = { id: 't', type: 'text', text: 'Happy Birthday' } as unknown as CanvasItem['overlays'][number];
  const waitingFor = (id: string, name: string, over: Partial<FrameState> = {}): FrameState => ({
    id: 0, originalFile: null, fileId: id, fileName: name, fileSize: 9, offset: { x: 1, y: 2 }, scale: 1.5, rotation: 0, fitMode: 'cover', ...over,
  });
  const shown = (cards: CanvasItem[]) => cards.map(c => c.frames.map(f => f.originalFile?.name ?? `waiting:${f.fileName}`));

  it('keeps the card’s text, colours, Fit or Cover and blur; the turn and crop are the new photo’s', async () => {
    const files = [photo('a.jpg'), photo('b.jpg')];
    const cards = cardsOf(files);
    cards[1] = { ...cards[1], overlays: [text], bgColor: '#112233', paperColor: '#445566', frames: [{ ...cards[1].frames[0], fitMode: 'cover', fillStyle: 'border' }] };
    const { result } = setup({ files, canvases: cards });
    act(() => result.current.requestReplacePhoto(1, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('new.jpg')));

    const card = result.current.canvases[1];
    expect(card).toMatchObject({ id: 1, overlays: [text], bgColor: '#112233', paperColor: '#445566', dataUrl: 'data:redrawn' });
    expect(card.frames).toHaveLength(1);
    expect(card.frames[0]).toMatchObject({
      id: 0, fileName: 'new.jpg', fitMode: 'cover', fillStyle: 'border', offset: { x: 5, y: 6 }, scale: 1, rotation: 90,
    });
    // The stored id named the photo that was there; the new one gets its own.
    expect(card.frames[0].fileId).toBeUndefined();
    // Placed with the card's own Fit or Cover, not the page's.
    expect(buildFrame).toHaveBeenLastCalledWith(expect.anything(), expect.any(File), 0, 'cover');
    // The other card is the very object it was, and the list written back is marked as on the cards.
    expect(result.current.canvases[0]).toBe(cards[0]);
    expect(filesAreOnCards(result.current.files)).toBe(true);
    expect(result.current.isProcessing).toBe(false);
    expect(result.current.renderProgress).toBeNull();
  });

  it('a card waiting for its photo takes the pick, and the cards after it keep their photos', async () => {
    const a = photo('a.jpg');
    const c = photo('c.jpg');
    const cards = cardsOf([a, photo('b.jpg'), c]);
    cards[1] = { ...cards[1], overlays: [text], frames: [waitingFor('f-2', 'b.jpg')] };
    // What a restore leaves: the list holds the photos that came back, and no entry for the one that did not.
    const { result } = setup({ files: [a, c], canvases: cards });
    act(() => result.current.requestReplacePhoto(1, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('again.jpg')));

    expect(shown(result.current.canvases)).toEqual([['a.jpg'], ['again.jpg'], ['c.jpg']]);
    expect(result.current.canvases[1].overlays).toEqual([text]);
    expect(result.current.canvases[0]).toBe(cards[0]);
    expect(result.current.canvases[2]).toBe(cards[2]);
    expect(names(result.current.files)).toEqual(['a.jpg', 'again.jpg', 'c.jpg']);
    expect(filesAreOnCards(result.current.files)).toBe(true);
  });

  it('with every photo missing, only the tapped card is filled and the others go on waiting', async () => {
    const cards = cardsOf([photo('a.jpg'), photo('b.jpg'), photo('c.jpg')])
      .map((card, i) => ({ ...card, frames: [waitingFor(`f-${i}`, `${'abc'[i]}.jpg`)] }));
    const { result } = setup({ files: [], canvases: cards });
    act(() => result.current.requestReplacePhoto(1, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('again.jpg')));

    expect(shown(result.current.canvases)).toEqual([['waiting:a.jpg'], ['again.jpg'], ['waiting:c.jpg']]);
    expect(names(result.current.files)).toEqual(['again.jpg']);
  });

  it('a sheet that repeats one photo gets the pick in every copy, and only that photo’s', async () => {
    const sheet = { ...LAYOUT, frames: [LAYOUT.frames[0], LAYOUT.frames[0], LAYOUT.frames[0]] };
    const other = photo('other.jpg');
    const card: CanvasItem = {
      id: 0, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
      frames: [
        waitingFor('f-1', 'a.jpg', { id: 0 }),
        { ...waitingFor('', 'other.jpg', { id: 1 }), originalFile: other, fileId: 'f-9' },
        waitingFor('f-1', 'a.jpg', { id: 2 }),
      ],
    };
    const { result } = setup({ layout: sheet, files: [other], canvases: [card] });
    act(() => result.current.requestReplacePhoto(0, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('again.jpg')));

    expect(shown(result.current.canvases)).toEqual([['again.jpg', 'other.jpg', 'again.jpg']]);
    expect(result.current.canvases[0].frames.map(f => f.id)).toEqual([0, 1, 2]);
    expect(result.current.canvases[0].frames[1].fileId).toBe('f-9');
  });

  it('a card left with no print area filled gets the photo in its first', async () => {
    const blank: CanvasItem = { id: 0, frames: [], overlays: [text], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null };
    const { result } = setup({ files: [], canvases: [blank] });
    act(() => result.current.requestReplacePhoto(0, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('new.jpg')));

    expect(shown(result.current.canvases)).toEqual([['new.jpg']]);
    expect(result.current.canvases[0].frames[0]).toMatchObject({ id: 0, fitMode: 'contain' });
    expect(result.current.canvases[0].overlays).toEqual([text]);
  });

  it('a photo that cannot be read leaves the cards as they were and says so', async () => {
    const files = [photo('a.jpg')];
    const cards = cardsOf(files);
    buildFrame.mockRejectedValueOnce(new Error('decode failed'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = setup({ files, canvases: cards });
    act(() => result.current.requestReplacePhoto(0, 0));
    await run(() => result.current.handleReplaceFileSelected(photo('bad.jpg')));
    quiet.mockRestore();

    expect(result.current.canvases[0]).toBe(cards[0]);
    expect(names(result.current.files)).toEqual(['a.jpg']);
    expect(result.current.error).toBe('Failed to process images');
    expect(result.current.isProcessing).toBe(false);
  });

  it('on a side whose photo is not on this device, fills that print area and keeps the side’s other photo and text', async () => {
    const left = photo('left.jpg');
    const sideCard: CanvasItem = {
      id: 0, overlays: [text], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
      frames: [
        { id: 0, originalFile: left, fileId: 'f-l', fileName: 'left.jpg', offset: { x: 1, y: 2 }, scale: 1.5, rotation: 0, fitMode: 'cover' },
        waitingFor('f-r', 'right.jpg', { id: 1, fitMode: 'contain' }),
      ],
    };
    // A restored side: its card is back, its own photo list was never filled in.
    const spread = { key: 'spread', label: 'Spread', def: { frames: [{}, {}] }, files: [], canvases: [sideCard], globalFitMode: 'cover' } as unknown as SurfaceState;
    const { result } = setup({ surfaceStates: [spread], activeSurfaceKey: 'spread', files: [left], canvases: [sideCard] });
    generateCanvasesForLayout.mockClear();
    act(() => result.current.requestReplacePhoto(0, 1, 'spread'));
    await run(() => result.current.handleReplaceFileSelected(photo('again.jpg')));

    const side = result.current.surfaceStates[0];
    expect(shown(side.canvases)).toEqual([['left.jpg', 'again.jpg']]);
    expect(side.canvases[0].frames[0]).toBe(sideCard.frames[0]);
    expect(side.canvases[0].frames[1]).toMatchObject({ id: 1, fitMode: 'contain', rotation: 90 });
    expect(side.canvases[0].overlays).toEqual([text]);
    expect(names(side.files)).toEqual(['left.jpg', 'again.jpg']);
    expect(generateCanvasesForLayout).not.toHaveBeenCalled();
    expect(renderCanvas).toHaveBeenLastCalledWith(expect.anything(), { thumbnail: true, layoutOverride: spread.def });
    // The page's own copy of its side follows, without a rebuild.
    expect(shown(result.current.canvases)).toEqual([['left.jpg', 'again.jpg']]);
    expect(names(result.current.files)).toEqual(['left.jpg', 'again.jpg']);
    expect(filesAreOnCards(result.current.files)).toBe(true);
    expect(filesAreOnCards(side.files)).toBe(true);
  });

  // The photo takes a moment to read and draw; the cards can change meanwhile.
  it('shows the progress card while the photo is read and drawn, and takes it down after', async () => {
    const files = [photo('a.jpg')];
    let finish!: () => void;
    buildFrame.mockImplementationOnce((_l, f, slot, fitMode) => new Promise(r => {
      finish = () => r({ id: slot, originalFile: f, fileName: f.name, fileSize: f.size, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode });
    }));
    const { result } = setup({ files, canvases: cardsOf(files) });
    act(() => result.current.requestReplacePhoto(0, 0));
    let done!: Promise<void>;
    act(() => { done = result.current.handleReplaceFileSelected(photo('new.jpg')); });
    await waitFor(() => expect(result.current.renderProgress).toEqual({ current: 0, total: 1 }));
    expect(result.current.isProcessing).toBe(true);
    await act(async () => { finish(); await done; });
    expect(result.current.renderProgress).toBeNull();
    expect(result.current.isProcessing).toBe(false);
  });

  it('finds its card again after the wait: another card removed meanwhile does not send the photo to a neighbour', async () => {
    const a = photo('a.jpg');
    const c = photo('c.jpg');
    const cards = cardsOf([a, photo('b.jpg'), c]);
    cards[1] = { ...cards[1], frames: [waitingFor('f-2', 'b.jpg')] };
    let finish!: () => void;
    buildFrame.mockImplementationOnce((_l, f, slot, fitMode) => new Promise(r => {
      finish = () => r({ id: slot, originalFile: f, fileName: f.name, fileSize: f.size, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode });
    }));
    const { result } = setup({ files: [a, c], canvases: cards });
    act(() => result.current.requestReplacePhoto(1, 0));
    let done!: Promise<void>;
    act(() => { done = result.current.handleReplaceFileSelected(photo('again.jpg')); });
    await waitFor(() => expect(buildFrame).toHaveBeenCalled());
    // The first card is removed while the photo is still being read: the waiting card is now card 0.
    act(() => result.current.setCanvases(prev => prev.filter((_, i) => i !== 0)));
    await act(async () => { finish(); await done; });

    expect(shown(result.current.canvases)).toEqual([['again.jpg'], ['c.jpg']]);
    expect(result.current.canvases[1]).toBe(cards[2]);
    expect(names(result.current.files)).toEqual(['again.jpg', 'c.jpg']);
  });

  it('writes nothing when the card is gone by the time the photo is ready', async () => {
    const cards = cardsOf([photo('a.jpg'), photo('b.jpg')]);
    cards[1] = { ...cards[1], frames: [waitingFor('f-2', 'b.jpg')] };
    let finish!: () => void;
    buildFrame.mockImplementationOnce((_l, f, slot, fitMode) => new Promise(r => {
      finish = () => r({ id: slot, originalFile: f, fileName: f.name, fileSize: f.size, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode });
    }));
    const { result } = setup({ files: [cards[0].frames[0].originalFile!], canvases: cards });
    act(() => result.current.requestReplacePhoto(1, 0));
    let done!: Promise<void>;
    act(() => { done = result.current.handleReplaceFileSelected(photo('again.jpg')); });
    await waitFor(() => expect(buildFrame).toHaveBeenCalled());
    act(() => result.current.setCanvases(prev => prev.filter((_, i) => i !== 1)));
    await act(async () => { finish(); await done; });

    expect(shown(result.current.canvases)).toEqual([['a.jpg']]);
    expect(names(result.current.files)).toEqual(['a.jpg']);
    expect(result.current.isProcessing).toBe(false);
    expect(result.current.renderProgress).toBeNull();
  });
});
