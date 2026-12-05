/**
 * The whole editor page when a saved design comes back and this device does
 * not hold its photos ("Photo not on this device — tap to add"), and the
 * customer taps the badge and picks the photo again. FakeBackend plays our
 * server; the device's photo store is stubbed to hold whichever photos a case
 * says it kept. Same stubs as the characterization suite; timers are real.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FakeBackend, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';

jest.setTimeout(30000);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() };
let mockParams = { name: 'test_4x6' };
jest.mock('next/navigation', () => ({
  useParams: () => mockParams,
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
let mockSession: { data: unknown; status: string } = { data: null, status: 'unauthenticated' };
jest.mock('next-auth/react', () => ({
  useSession: () => mockSession,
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
    width: 1200, height: 1800, orientation: 1,
    element: { naturalWidth: 1200, naturalHeight: 1800, width: 1200, height: 1800 },
  })),
  getImageSize: jest.fn(async () => ({ width: 1200, height: 1800 })),
  rememberImageSize: jest.fn(),
  detectJpegColorSpace: jest.fn(async () => null),
  isImageComplete: jest.fn(async () => true),
}));
jest.mock('@/lib/ml-orientation', () => ({ detectFileOrientation: jest.fn(async () => 'no-rotate') }));
jest.mock('@/lib/heic-convert', () => ({
  convertHeicFileIfNeeded: jest.fn(async (f: File) => f),
  convertAndPartitionFiles: jest.fn(async (files: File[]) => ({ accepted: files, warning: null })),
  isHeicFile: () => false,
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

const ORDER_ID = 'LOST-ORDER-1';

type SavedFrame = { fileId?: string; fileName?: string };
type SavedDesign = { surfaces: Array<{ canvases: Array<{ frames: SavedFrame[]; overlays: unknown[] }> }> };

let backend: FakeBackend;
const puts = () => backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').map(c => (c.body as { editor_state: SavedDesign }).editor_state);
const cards = () => screen.queryAllByRole('button', { name: /^Edit canvas \d+/ });
const badges = () => screen.queryAllByRole('button', { name: /Photo not on this device/ });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const frame = (fileId: string, fileName: string) => ({
  id: 0, originalFile: null, fileId, fileName, fileSize: 4_000_000,
  offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur',
});
const card = (id: number, fileId: string, fileName: string, overlays: unknown[] = []) => ({
  id, frames: [frame(fileId, fileName)], overlays, bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
});
const design = (canvases: unknown[]) => ({
  layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
  surfaces: [{ key: 'default', globalFitMode: 'cover', canvases }],
});

function replaceInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])');
  if (!input) throw new Error('replace-photo file input not found');
  return input;
}

/** Tap the badge on the card at `index` and pick `name` in the photo picker. */
async function tapBadgeAndPick(index: number, name: string) {
  const user = userEvent.setup();
  await user.click(badges()[index]);
  await user.upload(replaceInput(), makePhoto(name));
}

/** The design as last saved, once a save names `fileName` on some card. */
async function savedWith(fileName: string): Promise<SavedDesign> {
  await waitFor(() => {
    const names = (puts().pop()?.surfaces[0].canvases ?? []).flatMap(c => c.frames.map(f => f.fileName));
    expect(names).toContain(fileName);
  }, { timeout: 8000 });
  return puts().pop()!;
}

beforeEach(() => {
  backend = new FakeBackend();
  backend.editorInit = { order_id: ORDER_ID };
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  mockSession = { data: null, status: 'unauthenticated' };
  mockParams = { name: LAYOUT_NAME };
  mockKept = new Map();
  localStorage.clear();
  setEditorUrl('embed');
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('editor page — a photo that is not on this device, picked again from its badge', () => {
  it('the first pick fills the card', async () => {
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await tapBadgeAndPick(0, 'again.jpg');

    await waitFor(() => expect(badges()).toHaveLength(0), { timeout: 5000 });
    expect(cards()).toHaveLength(1);
    const saved = await savedWith('again.jpg');
    expect(saved.surfaces[0].canvases).toHaveLength(1);
  });

  it('with an ordered quantity the count and the card agree', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 2 };
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await tapBadgeAndPick(0, 'again.jpg');

    // The page now counts one photo; the card must hold it.
    await waitFor(() => expect(badges()).toHaveLength(0), { timeout: 5000 });
    expect(cards()).toHaveLength(1);
  });

  it('keeps the text the customer had put on that card', async () => {
    const text = { id: 'o-1', type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' };
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg', [text])]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await tapBadgeAndPick(0, 'again.jpg');

    const saved = await savedWith('again.jpg');
    expect(saved.surfaces[0].canvases[0].overlays).toHaveLength(1);
  });

  it('leaves the other cards and their photos as they were', async () => {
    mockKept = new Map([['f-1', makePhoto('a.jpg')], ['f-3', makePhoto('c.jpg')]]);
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg'), card(1, 'f-2', 'b.jpg'), card(2, 'f-3', 'c.jpg')]);
    renderEditor();
    await waitFor(() => expect(cards()).toHaveLength(3));
    await waitFor(() => expect(badges()).toHaveLength(1));

    await tapBadgeAndPick(0, 'again.jpg');

    const saved = await savedWith('again.jpg');
    expect(saved.surfaces[0].canvases.map(c => c.frames[0]?.fileName)).toEqual(['a.jpg', 'again.jpg', 'c.jpg']);
    expect(cards()).toHaveLength(3);
    expect(badges()).toHaveLength(0);
  });

  it('with every photo missing, picking one leaves the others waiting on their cards', async () => {
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg'), card(1, 'f-2', 'b.jpg'), card(2, 'f-3', 'c.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(3));

    await tapBadgeAndPick(1, 'again.jpg');

    const saved = await savedWith('again.jpg');
    expect(saved.surfaces[0].canvases.map(c => c.frames[0]?.fileName)).toEqual(['a.jpg', 'again.jpg', 'c.jpg']);
    expect(cards()).toHaveLength(3);
    expect(badges()).toHaveLength(2);
  });
});

// Not rules to keep: what the page does today (2026-12-05), printed so the
// report can say exactly what a customer would see. Delete this block with the
// fix; the cases above are the ones that must pass then.
describe('what happens today (diagnosis)', () => {
  const box = () => screen.queryAllByText(/Add Files \(|Currently uploaded \(/).map(n => n.textContent);
  const savedCards = () => (puts().pop()?.surfaces[0].canvases ?? []).map(c => ({
    frames: c.frames.map(f => f.fileName ?? null), overlays: c.overlays.length,
  }));
  const state = () => ({ cards: cards().length, badges: badges().length, box: box(), saves: puts().length, saved: savedCards() });
  const log = (name: string, value: unknown) => {
    console.log(`DIAGNOSIS ${name} ` + JSON.stringify(value));
  };

  it('one card, its photo missing: first pick, then a second', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 2 };
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));
    const before = state();
    await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    const afterFirst = { ...state(), photoRequests: backend.callsTo('photos/', 'GET').length, fromUrl: backend.callsTo('upload/from-url', 'POST').length };
    await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    log('one-card', { before, afterFirst, afterSecond: state() });
  });

  it('one card with text on it: two picks', async () => {
    const text = { id: 'o-1', type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' };
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg', [text])]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));
    await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    const afterFirst = state();
    await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    log('one-card-with-text', { afterFirst, afterSecond: state() });
  });

  it('three cards, every photo missing: two picks on the middle card', async () => {
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg'), card(1, 'f-2', 'b.jpg'), card(2, 'f-3', 'c.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(3));
    await tapBadgeAndPick(1, 'again.jpg');
    await sleep(3500);
    const afterFirst = state();
    if (badges()[1]) await tapBadgeAndPick(1, 'again.jpg');
    await sleep(3500);
    log('three-cards-all-missing-middle', { afterFirst, afterSecond: state() });
  });

  it('three cards, every photo missing: two picks on the last card', async () => {
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg'), card(1, 'f-2', 'b.jpg'), card(2, 'f-3', 'c.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(3));
    await tapBadgeAndPick(2, 'again.jpg');
    await sleep(3500);
    const afterFirst = state();
    if (badges()[2]) await tapBadgeAndPick(2, 'again.jpg');
    await sleep(3500);
    log('three-cards-all-missing-last', { afterFirst, afterSecond: state() });
  });

  it('a front and back product, both photos missing, text on the front: picks on the front', async () => {
    const square = { width: 600, height: 600, widthMm: 50, heightMm: 50, dpi: 300 };
    backend.layout = {
      name: LAYOUT_NAME, displayName: 'Card', type: 'product',
      surfaces: [
        { key: 'front', label: 'Front', canvas: square, frames: [{ id: 'f', x: 0, y: 0, width: 1, height: 1 }] },
        { key: 'back', label: 'Back', canvas: square, frames: [{ id: 'b', x: 0, y: 0, width: 1, height: 1 }] },
      ],
    } as unknown as typeof backend.layout;
    const text = { id: 'o-1', type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' };
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'front', template: null,
      surfaces: [
        { key: 'front', globalFitMode: 'cover', canvases: [card(0, 'f-1', 'a.jpg', [text])] },
        { key: 'back', globalFitMode: 'cover', canvases: [card(0, 'f-2', 'b.jpg')] },
      ],
    };
    const sides = () => (puts().pop()?.surfaces ?? []).map(sf => ({
      cards: sf.canvases.map(c => ({ frames: c.frames.map(f => f.fileName ?? null), overlays: c.overlays.length })),
    }));
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(2));
    await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    const afterFirst = { badges: badges().length, box: box(), saves: puts().length, sides: sides() };
    if (badges().length === 2) await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    log('front-and-back', { afterFirst, afterSecond: { badges: badges().length, box: box(), saves: puts().length, sides: sides() } });
  });

  it('three cards, the middle photo missing: one pick', async () => {
    const text = (id: string) => ({ id, type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' });
    mockKept = new Map([['f-1', makePhoto('a.jpg')], ['f-3', makePhoto('c.jpg')]]);
    // Text on the first card (photo kept) and on the second (photo missing).
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg', [text('o-1')]), card(1, 'f-2', 'b.jpg', [text('o-2')]), card(2, 'f-3', 'c.jpg')]);
    renderEditor();
    await waitFor(() => expect(cards()).toHaveLength(3));
    await waitFor(() => expect(badges()).toHaveLength(1));
    const before = state();
    await tapBadgeAndPick(0, 'again.jpg');
    await sleep(3500);
    log('three-cards-middle-missing', { before, afterFirst: state() });
  });
});
