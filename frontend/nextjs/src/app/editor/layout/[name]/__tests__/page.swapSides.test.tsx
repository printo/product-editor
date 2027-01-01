/**
 * The whole editor page on a product of separate sides (a front and a back, a
 * set of magnets) after a saved design has come back, and the customer swaps
 * two sides. Only the side that was open when the design was saved is loaded
 * into the page's working state on a restore; every other side's own photo
 * list used to stay empty, so a swap handed a side the other's empty list and
 * rebuilt it blank: one photo was gone (2026-12-05). FakeBackend plays our
 * server; the device's photo store is stubbed to hold whichever photos a case
 * says it kept. Same stubs as the lost-photo suite; timers are real.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderCanvas } from '@/app/editor/layout/[name]/fabric-renderer';
import { FakeBackend, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';

jest.setTimeout(30000);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() };
const mockParams = { name: LAYOUT_NAME };
jest.mock('next/navigation', () => ({
  useParams: () => mockParams,
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
jest.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated' }),
  signOut: jest.fn(),
  SessionProvider: ({ children }: { children: unknown }) => children,
}));
jest.mock('@/app/editor/layout/[name]/fabric-renderer', () => ({
  renderCanvas: jest.fn(async () => 'data:image/png;base64,UFJFVklFVw=='),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));
jest.mock('@/app/editor/layout/[name]/CanvasEditorModal', () => ({ CanvasEditorModal: () => null }));
jest.mock('@/components/GoogleFontLinks', () => ({
  ...jest.requireActual('@/components/GoogleFontLinks'),
  GoogleFontLinks: () => null,
}));
jest.mock('@/lib/image-utils', () => ({
  getImageMetadata: jest.fn(async () => ({
    width: 1200, height: 1200, orientation: 1,
    element: { naturalWidth: 1200, naturalHeight: 1200, width: 1200, height: 1200 },
  })),
  getImageSize: jest.fn(async () => ({ width: 1200, height: 1200 })),
  rememberImageSize: jest.fn(),
  detectJpegColorSpace: jest.fn(async () => null),
  isImageComplete: jest.fn(async () => true),
}));
jest.mock('@/lib/ml-orientation', () => ({ detectFileOrientation: jest.fn(async () => 'no-rotate') }));
jest.mock('@/lib/heic-convert', () => ({
  convertHeicFileIfNeeded: jest.fn(async (f: File) => f),
  convertAndPartitionFiles: jest.fn(async (files: File[]) => ({ accepted: files, warning: null })),
  isHeicFile: () => false,
  isHeicPhoto: async () => false,
  createServerHeicConverter: () => async (f: File) => f,
}));
jest.mock('@/lib/pdf-import', () => ({ pdfDerivedFiles: new WeakSet<File>() }));
jest.mock('@/components/use-pdf-page-import', () => ({
  usePdfPageImport: () => ({ expandPdfPages: async (files: File[]) => files, pdfPickerElement: null }),
}));
jest.mock('@/lib/zip-utils', () => ({
  createZipFromDataUrls: jest.fn(async () => new Blob(['zip'])),
  downloadBlob: jest.fn(),
}));
jest.mock('@/lib/runtime-config', () => ({ getRuntimeConfig: jest.fn(async () => ({})) }));
// A page that keeps no copies on our server: the photo is on this device or nowhere.
jest.mock('@/lib/server-copy', () => ({
  ...jest.requireActual('@/lib/server-copy'),
  wantsServerCopies: () => false,
}));
// What this device still holds of the order's photos, by the id the design names them by.
let mockKept = new Map<string, File>();
jest.mock('@/lib/file-store', () => ({
  ...jest.requireActual('@/lib/file-store'),
  getPersistenceMode: () => 'durable',
  getFilesForOrder: jest.fn(async () => new Map(mockKept)),
}));

const ORDER_ID = 'SIDES-ORDER-1';
const square = { width: 1500, height: 1500, widthMm: 127, heightMm: 127, dpi: 300 };
const wide = { width: 1200, height: 900, widthMm: 101.6, heightMm: 76.2, dpi: 300 };
const side = (key: string, label: string, canvas = square) => ({
  key, label, canvas, frames: [{ id: `f-${key}`, x: 0, y: 0, width: 1, height: 1 }],
});
const sidesLayout = (...sides: Array<[string, string] | [string, string, typeof square]>) => ({
  name: LAYOUT_NAME, displayName: 'Sides', type: 'product', surfaces: sides.map(([k, l, c]) => side(k, l, c)),
});

type SavedFrame = { fileId?: string; fileName?: string };
type SavedSide = { key: string; canvases: Array<{ frames: SavedFrame[]; overlays: Array<{ text?: string }>; bgColor?: string }> };

let backend: FakeBackend;
const puts = () => backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').map(c => (c.body as { editor_state: { surfaces: SavedSide[] } }).editor_state);
/** Which photo is on each side, and how many cards it has, as the autosave last wrote it. */
const savedSides = (): Record<string, Array<string | null>> => Object.fromEntries(
  (puts().at(-1)?.surfaces ?? []).map(s => [s.key, s.canvases.flatMap(c => c.frames.map(f => f.fileName ?? null))]),
);

const frame = (fileId: string, fileName: string) => ({
  id: 0, originalFile: null, fileId, fileName, fileSize: 4_000_000,
  offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur',
});
const card = (fileId: string, fileName: string, overlays: unknown[] = [], bgColor = '#ffffff') => ({
  id: 0, frames: [frame(fileId, fileName)], overlays, bgColor, paperColor: '#ffffff', dataUrl: null,
});
const sideDesign = (key: string, canvases: unknown[]) => ({ key, globalFitMode: 'cover', canvases });
const design = (activeSurfaceKey: string, surfaces: unknown[]) => ({
  layoutName: LAYOUT_NAME, activeSurfaceKey, template: null, surfaces,
});
const text = (id: string, words: string) => ({ id, type: 'text', text: words, x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' });

const sideCard = (label: string) => screen.getByRole('button', { name: new RegExp(`^(Edit|Add a photo to) ${label}$`) }).parentElement!;
const sideColumn = (label: string) => sideCard(label).closest('div.shrink-0') as HTMLElement;
const badges = () => screen.queryAllByRole('button', { name: /Photo not on this device/ });
/** The side holds a card (a photo, or a card waiting for one), not the empty "Add a photo" card. */
const hasCard = (label: string) => screen.queryByRole('button', { name: `Edit ${label}` }) !== null;
/** The side's card shows a preview picture. */
const showsPreview = (label: string) => within(sideCard(label)).queryByRole('img') !== null;

/** Tap Swap Photo on one side, then tap the other side's card. */
async function tapSwap(from: string, to: string) {
  const user = userEvent.setup();
  await user.click(within(sideColumn(from)).getByTitle('Swap Photo'));
  await user.click(sideCard(to));
}

/** Drag one side's card onto another, the way a mouse does it. */
function dragOnto(from: string, to: string) {
  const store: Record<string, string> = {};
  const dataTransfer = {
    setData: (k: string, v: string) => { store[k] = v; },
    getData: (k: string) => store[k] ?? '',
    files: [] as unknown as FileList, effectAllowed: '',
  };
  fireEvent.dragStart(sideColumn(from), { dataTransfer });
  fireEvent.drop(sideColumn(to), { dataTransfer });
}

async function restored(labelsOnScreen: string[]) {
  renderEditor();
  await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
  await waitFor(() => labelsOnScreen.forEach(l => expect(sideCard(l)).toBeInTheDocument()));
}

beforeEach(() => {
  backend = new FakeBackend();
  backend.editorInit = { order_id: ORDER_ID };
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  mockKept = new Map();
  localStorage.clear();
  setEditorUrl('embed', ORDER_ID);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('editor page — swapping the sides of a restored front and back product', () => {
  beforeEach(() => {
    backend.layout = sidesLayout(['front', 'Front'], ['back', 'Back']) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
  });

  it('Swap exchanges the two photos and loses neither', async () => {
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front') && hasCard('Back')).toBe(true));

    await tapSwap('Front', 'Back');

    await waitFor(() => expect(savedSides()).toEqual({ front: ['b.jpg'], back: ['a.jpg'] }), { timeout: 8000 });
    // Both sides keep a card, and each shows its picture.
    expect(hasCard('Front') && hasCard('Back')).toBe(true);
    await waitFor(() => expect(showsPreview('Front') && showsPreview('Back')).toBe(true));
  });

  it('dragging one side onto the other exchanges them as well', async () => {
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front') && hasCard('Back')).toBe(true));

    dragOnto('Back', 'Front');

    await waitFor(() => expect(savedSides()).toEqual({ front: ['b.jpg'], back: ['a.jpg'] }), { timeout: 8000 });
  });

  it('works from the other side too (the back was the open side)', async () => {
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front') && hasCard('Back')).toBe(true));

    await tapSwap('Back', 'Front');

    await waitFor(() => expect(savedSides()).toEqual({ front: ['b.jpg'], back: ['a.jpg'] }), { timeout: 8000 });
  });

  it('each side keeps its own text and colour: the card goes whole', async () => {
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg', [text('o-1', 'Front words')], '#ff0000')]),
      sideDesign('back', [card('f-b', 'b.jpg', [text('o-2', 'Back words')], '#0000ff')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front') && hasCard('Back')).toBe(true));

    await tapSwap('Front', 'Back');

    await waitFor(() => expect(savedSides()).toEqual({ front: ['b.jpg'], back: ['a.jpg'] }), { timeout: 8000 });
    const [front, back] = ['front', 'back'].map(k => puts().at(-1)!.surfaces.find(s => s.key === k)!.canvases[0]);
    expect([front.overlays.map(o => o.text), front.bgColor]).toEqual([['Back words'], '#0000ff']);
    expect([back.overlays.map(o => o.text), back.bgColor]).toEqual([['Front words'], '#ff0000']);
  });

  it('a side whose photo is not on this device moves with its waiting card, and nothing is lost', async () => {
    mockKept = new Map([['f-a', makePhoto('a.jpg')]]);
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(badges()).toHaveLength(1));
    expect(within(sideColumn('Back')).getByRole('button', { name: /Photo not on this device/ })).toBeInTheDocument();

    await tapSwap('Front', 'Back');

    // The waiting card is now the front's, the photo on this device the back's.
    await waitFor(() => expect(savedSides()).toEqual({ front: ['b.jpg'], back: ['a.jpg'] }), { timeout: 8000 });
    expect(badges()).toHaveLength(1);
    expect(within(sideColumn('Front')).getByRole('button', { name: /Photo not on this device/ })).toBeInTheDocument();
    expect(hasCard('Back')).toBe(true);
  });

  it('swapping twice puts them back where they were', async () => {
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front') && hasCard('Back')).toBe(true));

    await tapSwap('Front', 'Back');
    await waitFor(() => expect(savedSides()).toEqual({ front: ['b.jpg'], back: ['a.jpg'] }), { timeout: 8000 });
    await tapSwap('Back', 'Front');

    await waitFor(() => expect(savedSides()).toEqual({ front: ['a.jpg'], back: ['b.jpg'] }), { timeout: 8000 });
  });
});

describe('editor page — swapping with a side that holds only text', () => {
  it.each([['the same size', square], ['another size', wide]])('the text and the photo change places, both drawn (%s)', async (_what, backSize) => {
    backend.layout = sidesLayout(['front', 'Front', square], ['back', 'Back', backSize]) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')]]);
    const words = { ...card('', '', [text('o-1', 'Only words')]), frames: [{ id: 0, originalFile: null, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover' }] };
    backend.savedEditorState = design('front', [sideDesign('front', [card('f-a', 'a.jpg')]), sideDesign('back', [words])]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front') && hasCard('Back')).toBe(true));

    await tapSwap('Front', 'Back');

    await waitFor(() => expect(savedSides()).toEqual({ front: [null], back: ['a.jpg'] }), { timeout: 8000 });
    expect(puts().at(-1)!.surfaces[0].canvases[0].overlays.map(o => o.text)).toEqual(['Only words']);
    await waitFor(() => expect(showsPreview('Front') && showsPreview('Back')).toBe(true));
  });
});

describe('editor page — a set of sides, neither of the swapped two being the open one', () => {
  it('swaps two sides that were never loaded into the page', async () => {
    backend.layout = sidesLayout(['one', 'One'], ['two', 'Two'], ['three', 'Three']) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-1', makePhoto('1.jpg')], ['f-2', makePhoto('2.jpg')], ['f-3', makePhoto('3.jpg')]]);
    backend.savedEditorState = design('one', [
      sideDesign('one', [card('f-1', '1.jpg')]),
      sideDesign('two', [card('f-2', '2.jpg')]),
      sideDesign('three', [card('f-3', '3.jpg')]),
    ]);
    await restored(['One', 'Two', 'Three']);
    await waitFor(() => expect(hasCard('One') && hasCard('Two') && hasCard('Three')).toBe(true));

    await tapSwap('Two', 'Three');

    await waitFor(() => expect(savedSides()).toEqual({ one: ['1.jpg'], two: ['3.jpg'], three: ['2.jpg'] }), { timeout: 8000 });
  });
});

describe('editor page — swapping two sides of different sizes', () => {
  beforeEach(() => {
    backend.layout = sidesLayout(['square', 'Square', square], ['wide', 'Wide', wide]) as unknown as Record<string, unknown>;
  });

  it('lays each photo out again for the side it goes to, and loses neither', async () => {
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    backend.savedEditorState = design('square', [
      sideDesign('square', [card('f-a', 'a.jpg')]),
      sideDesign('wide', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Square', 'Wide']);
    await waitFor(() => expect(hasCard('Square') && hasCard('Wide')).toBe(true));

    await tapSwap('Square', 'Wide');

    await waitFor(() => expect(savedSides()).toEqual({ square: ['b.jpg'], wide: ['a.jpg'] }), { timeout: 8000 });
    expect(hasCard('Square') && hasCard('Wide')).toBe(true);
  });

  // The open side's cards are the only ones the card builder looks at by
  // itself, so the other side's own text is the one that used to go.
  it.each(['square', 'wide'])('keeps each card\'s own text and colour (%s was the open side)', async (open) => {
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    backend.savedEditorState = design(open, [
      sideDesign('square', [card('f-a', 'a.jpg', [text('o-1', 'Square words')], '#ff0000')]),
      sideDesign('wide', [card('f-b', 'b.jpg', [text('o-2', 'Wide words')], '#0000ff')]),
    ]);
    await restored(['Square', 'Wide']);
    await waitFor(() => expect(hasCard('Square') && hasCard('Wide')).toBe(true));

    await tapSwap('Square', 'Wide');

    await waitFor(() => expect(savedSides()).toEqual({ square: ['b.jpg'], wide: ['a.jpg'] }), { timeout: 8000 });
    const [onSquare, onWide] = ['square', 'wide'].map(k => puts().at(-1)!.surfaces.find(s => s.key === k)!.canvases[0]);
    expect([onSquare.overlays.map(o => o.text), onSquare.bgColor]).toEqual([['Wide words'], '#0000ff']);
    expect([onWide.overlays.map(o => o.text), onWide.bgColor]).toEqual([['Square words'], '#ff0000']);
  });

  // The crop and the zoom are measured against the print area the card leaves,
  // so those start fresh; what the customer chose travels with the photo.
  it.each(['square', 'wide'])('keeps each photo\'s turn, Fit and blur-off (%s was the open side)', async (open) => {
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    const adjusted = (fileId: string, fileName: string, rotation: number) => ({
      ...card(fileId, fileName),
      frames: [{ ...frame(fileId, fileName), rotation, fitMode: 'contain', fillStyle: undefined, scale: 1.5, offset: { x: 40, y: 0 } }],
    });
    backend.savedEditorState = design(open, [
      sideDesign('square', [adjusted('f-a', 'a.jpg', 180)]),
      sideDesign('wide', [adjusted('f-b', 'b.jpg', 270)]),
    ]);
    await restored(['Square', 'Wide']);
    await waitFor(() => expect(hasCard('Square') && hasCard('Wide')).toBe(true));

    await tapSwap('Square', 'Wide');

    await waitFor(() => expect(savedSides()).toEqual({ square: ['b.jpg'], wide: ['a.jpg'] }), { timeout: 8000 });
    const framesOn = (k: string) => (puts().at(-1)!.surfaces.find(s => s.key === k)!.canvases[0].frames as Array<Record<string, unknown>>)
      .map(({ rotation, fitMode, fillStyle, scale, offset }) => ({ rotation, fitMode, fillStyle, scale, offset }));
    const fresh = { fitMode: 'contain', fillStyle: undefined, scale: 1, offset: { x: 0, y: 0 } };
    expect(framesOn('square')).toEqual([{ ...fresh, rotation: 270 }]);
    expect(framesOn('wide')).toEqual([{ ...fresh, rotation: 180 }]);
  });

  it('with a photo that is not on this device it changes nothing and says why', async () => {
    mockKept = new Map([['f-a', makePhoto('a.jpg')]]);
    backend.savedEditorState = design('square', [
      sideDesign('square', [card('f-a', 'a.jpg')]),
      sideDesign('wide', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Square', 'Wide']);
    await waitFor(() => expect(badges()).toHaveLength(1));

    await tapSwap('Square', 'Wide');

    expect(await screen.findByText('These two cards are different sizes. Add the missing photo first, then swap.')).toBeInTheDocument();
    // Both cards are where they were, the waiting one still waiting.
    expect(within(sideColumn('Wide')).getByRole('button', { name: /Photo not on this device/ })).toBeInTheDocument();
    expect(hasCard('Square')).toBe(true);
    // Whatever the autosave writes next still has each photo on its own side.
    await new Promise(r => setTimeout(r, 2500));
    if (puts().length) expect(savedSides()).toEqual({ square: ['a.jpg'], wide: ['b.jpg'] });
  });
});

// A vector layout (rubber stamp) has no photos at all: what the customer made
// is the text and pictures on each card, and a swap has to move those.
describe('editor page — swapping two sides of different sizes on a vector layout', () => {
  const blank = (overlays: unknown[], areaCount = 1) => ({
    ...card('', '', overlays),
    frames: Array.from({ length: areaCount }, (_, id) => ({ id, originalFile: null, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover' })),
  });

  it.each(['square', 'wide'])('keeps what was typed on both sides (%s was the open side)', async (open) => {
    // The wide side has two print areas, so a card that kept the other side's would show.
    const twoAreas = { ...side('wide', 'Wide', wide), frames: [{ id: 'l', x: 0, y: 0, width: 0.5, height: 1 }, { id: 'r', x: 0.5, y: 0, width: 0.5, height: 1 }] };
    backend.layout = { ...sidesLayout(), surfaces: [side('square', 'Square', square), twoAreas], vectorOutput: true } as unknown as Record<string, unknown>;
    backend.savedEditorState = design(open, [
      sideDesign('square', [blank([text('o-1', 'Square words')])]),
      sideDesign('wide', [blank([text('o-2', 'Wide words')], 2)]),
    ]);
    await restored(['Square', 'Wide']);
    await waitFor(() => expect(hasCard('Square') && hasCard('Wide')).toBe(true));

    dragOnto('Square', 'Wide');

    const words = () => Object.fromEntries((puts().at(-1)?.surfaces ?? []).map(s => [s.key, s.canvases.flatMap(c => c.overlays.map(o => o.text))]));
    await waitFor(() => expect(words()).toEqual({ square: ['Wide words'], wide: ['Square words'] }), { timeout: 8000 });
    const areas = (k: string) => puts().at(-1)!.surfaces.find(s => s.key === k)!.canvases[0].frames.length;
    expect([areas('square'), areas('wide')]).toEqual([1, 2]);
    // Each moved card is drawn again on the canvas of the side it is now on.
    const drawnOn = (words: string) => jest.mocked(renderCanvas).mock.calls
      .filter(([c]) => c.overlays.some(o => o.type === 'text' && o.text === words))
      .map(([, layoutDef, , options]) => ((options?.layoutOverride || layoutDef) as { canvas: unknown }).canvas);
    await waitFor(() => expect(drawnOn('Square words').at(-1)).toEqual(wide));
    expect(drawnOn('Wide words').at(-1)).toEqual(square);
  });
});

describe('editor page — a restored product whose open side is the empty one', () => {
  it('still counts the photos on the other side: Save and continue is available', async () => {
    backend.layout = sidesLayout(['front', 'Front'], ['back', 'Back']) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')]]);
    // The back was open when its photo was removed and the design saved.
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', []),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(hasCard('Front')).toBe(true));

    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeEnabled();
  });
});

describe('editor page — opening a side that was not open when the design came back', () => {
  // Each side has two print areas. The back's first photo is not on this device
  // (its card waits), its second is. The page loads a side's photo list when
  // that side is opened; a list that is not marked as already on the cards is
  // built into cards all over again, and the waiting print area is dropped
  // (the present photo would be shown twice).
  it('keeps a card that waits for its photo as it is', async () => {
    const twoPrintAreas = (key: string) => ({
      key, label: key === 'front' ? 'Front' : 'Back', canvas: square,
      frames: [{ id: `l-${key}`, x: 0, y: 0, width: 0.5, height: 1 }, { id: `r-${key}`, x: 0.5, y: 0, width: 0.5, height: 1 }],
    });
    backend.layout = { name: LAYOUT_NAME, displayName: 'Sides', type: 'product', surfaces: [twoPrintAreas('front'), twoPrintAreas('back')] } as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-a2', makePhoto('a2.jpg')], ['f-b2', makePhoto('b2.jpg')]]);
    const twoPhotos = (first: [string, string], second: [string, string]) => ({
      ...card(first[0], first[1]), frames: [frame(first[0], first[1]), { ...frame(second[0], second[1]), id: 1 }],
    });
    backend.savedEditorState = design('front', [
      sideDesign('front', [twoPhotos(['f-a', 'a.jpg'], ['f-a2', 'a2.jpg'])]),
      sideDesign('back', [twoPhotos(['f-lost', 'lost.jpg'], ['f-b2', 'b2.jpg'])]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(badges()).toHaveLength(1));

    // Open the back: it becomes the side the page works on.
    await userEvent.setup().click(sideCard('Back'));
    await waitFor(() => expect(puts().at(-1)).toMatchObject({ activeSurfaceKey: 'back' }), { timeout: 8000 });

    expect(savedSides().back).toEqual(['lost.jpg', 'b2.jpg']);
    expect(badges()).toHaveLength(1);
  });
});
