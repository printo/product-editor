/**
 * The whole editor page keeping a copy of each photo on our server as it is
 * added, and bringing a photo back from that copy when the browser's own store
 * has lost it (lib/server-copy.ts). FakeBackend plays our server. The store is
 * stubbed to read back empty to play the device that cleared it. Same stubs as
 * the characterization suite; timers are real.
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
const mockRememberImageSize = jest.fn();
jest.mock('@/lib/image-utils', () => ({
  getImageMetadata: jest.fn(async () => ({
    width: 1200, height: 1800, orientation: 1,
    element: { naturalWidth: 1200, naturalHeight: 1800, width: 1200, height: 1800 },
  })),
  getImageSize: jest.fn(async () => ({ width: 1200, height: 1800 })),
  rememberImageSize: (...args: unknown[]) => mockRememberImageSize(...args),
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

// The device: whether this page is one that clears what a frame saves, and
// what its store gives back.
let mockConfig: Record<string, unknown> | null = {};
jest.mock('@/lib/runtime-config', () => ({ getRuntimeConfig: jest.fn(async () => mockConfig) }));
let mockWantsCopies = true;
let mockStoreEmpty = false;
// Under Jest there is no IndexedDB, so the store would say it is not keeping
// photos (which also switches the copies on); a device that keeps them says so.
let mockStoreMode: 'durable' | 'memory' = 'durable';
jest.mock('@/lib/server-copy', () => ({
  ...jest.requireActual('@/lib/server-copy'),
  wantsServerCopies: () => mockWantsCopies,
}));
jest.mock('@/lib/file-store', () => {
  const actual = jest.requireActual('@/lib/file-store');
  return {
    ...actual,
    getPersistenceMode: () => mockStoreMode,
    getFilesForOrder: jest.fn(async (orderId: string) => (mockStoreEmpty ? new Map<string, File>() : actual.getFilesForOrder(orderId))),
  };
});

const ORDER_ID = 'COPY-ORDER-1';
const upload = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type SavedDesign = {
  photoCopies?: Record<string, { uploadId: string; width: number; height: number }>;
  surfaces: Array<{ canvases: Array<{ frames: Array<{ fileId?: string; originalFile: unknown }> }> }>;
};

let backend: FakeBackend;
const puts = () => backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').map(c => (c.body as { editor_state: SavedDesign }).editor_state);
// The card is the box around its own "Edit canvas N" button.
const cards = () => screen.queryAllByRole('button', { name: /^Edit canvas \d+/ }).map(b => b.parentElement!);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function photoInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
  if (!input) throw new Error('multi-photo file input not found');
  return input;
}

async function addPhotos(names: string[]) {
  await waitFor(() => photoInput());
  await userEvent.setup().upload(photoInput(), names.map(makePhoto));
  await waitFor(() => expect(cards()).toHaveLength(names.length));
}

async function submit() {
  const user = userEvent.setup();
  const save = screen.getByRole('button', { name: 'Save and continue' }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(false));
  await user.click(save);
  await screen.findByText('Ready to Submit?');
  await user.click(screen.getAllByRole('checkbox').pop()!);
  await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
}

beforeEach(() => {
  backend = new FakeBackend();
  backend.editorInit = { order_id: ORDER_ID };
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  mockSession = { data: null, status: 'unauthenticated' };
  mockParams = { name: LAYOUT_NAME };
  mockConfig = {};
  mockWantsCopies = true;
  mockStoreEmpty = false;
  mockStoreMode = 'durable';
  mockRememberImageSize.mockClear();
  localStorage.clear();
  setEditorUrl('embed');
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('editor page — a copy of each photo on our server', () => {
  it('uploads each photo as it is added, names the copies in the saved design, and the submit does not send them again', async () => {
    renderEditor();
    await addPhotos(['a.jpg', 'b.jpg']);

    // Uploaded in the background, before anyone presses Save & Continue.
    await waitFor(() => expect(backend.callsTo('upload/init', 'POST')).toHaveLength(2));
    await waitFor(() => expect(backend.callsTo('upload/', 'POST').filter(c => c.path.endsWith('/complete'))).toHaveLength(2));

    // The saved design names each copy by the id the photo goes by in it, with
    // the original's size, and never a photo.
    await waitFor(() => {
      const saved = puts().pop();
      expect(Object.keys(saved?.photoCopies ?? {})).toHaveLength(2);
    }, { timeout: 8000 });
    const saved = puts().pop()!;
    const ids = saved.surfaces[0].canvases.map(c => c.frames[0].fileId!);
    expect(ids.every(Boolean)).toBe(true);
    expect(saved.photoCopies).toEqual({
      [ids[0]]: { uploadId: upload(1), width: 1200, height: 1800 },
      [ids[1]]: { uploadId: upload(2), width: 1200, height: 1800 },
    });

    // Save & Continue joins what was already sent: no second upload, and the
    // render names the copies. The submit's own save leaves them out.
    await submit();
    await waitFor(() => expect(backend.callsTo('editor/render', 'POST')).toHaveLength(1), { timeout: 10000 });
    expect(backend.callsTo('upload/init', 'POST')).toHaveLength(2);
    const body = backend.callsTo('editor/render', 'POST')[0].body as {
      canvases: Array<{ frames: Array<{ upload_id: string }> }>;
      restore?: { editor_state: Record<string, unknown> };
    };
    expect(body.canvases.map(c => c.frames[0].upload_id)).toEqual([upload(1), upload(2)]);
    expect(body.restore?.editor_state.photoCopies).toBeUndefined();
    expect(backend.unexpected).toEqual([]);
  });

  it('keeps nothing on our server before the submit where the browser keeps its own photos', async () => {
    mockWantsCopies = false;
    renderEditor();
    await addPhotos(['a.jpg']);
    await sleep(1500);
    expect(backend.callsTo('upload/init', 'POST')).toHaveLength(0);
    await waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 8000 });
    expect(puts().every(s => s.photoCopies === undefined)).toBe(true);
  });

  it('the backend\'s kill switch stops the uploads, even for a browser that keeps nothing', async () => {
    mockConfig = { serverPhotoCopies: 'off' };
    mockStoreMode = 'memory';
    renderEditor();
    await addPhotos(['a.jpg', 'b.jpg']);
    await sleep(1500);
    expect(backend.callsTo('upload/init', 'POST')).toHaveLength(0);
    await waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 8000 });
    expect(puts().every(s => s.photoCopies === undefined)).toBe(true);

    // Nothing else changes: the submit uploads the photos itself, as it always did.
    await submit();
    await waitFor(() => expect(backend.callsTo('editor/render', 'POST')).toHaveLength(1), { timeout: 10000 });
    expect(backend.callsTo('upload/init', 'POST')).toHaveLength(2);
  });

  it('a missing or unrecognised setting is the narrow default, which still copies where the page asks for it', async () => {
    for (const config of [null, { serverPhotoCopies: 'bogus' }]) {
      backend = new FakeBackend();
      backend.editorInit = { order_id: ORDER_ID };
      global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
      mockConfig = config;
      const view = renderEditor();
      await addPhotos(['a.jpg']);
      await waitFor(() => expect(backend.callsTo('upload/init', 'POST')).toHaveLength(1));
      view.unmount();
    }
  });

  it('photos that come back from their copies are counted without the automatic repeat', async () => {
    mockStoreEmpty = true;
    backend.editorInit = { order_id: ORDER_ID, qty: 2 };
    backend.layout = { ...backend.layout, frames: [{ id: 'top', x: 0, y: 0, width: 1, height: 0.5 }, { id: 'bottom', x: 0, y: 0.5, width: 1, height: 0.5 }] };
    const frameOf = (id: number, fileId: string, extra = {}) => ({ id, originalFile: null, fileId, fileName: `${fileId}.jpg`, fileSize: 9, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', ...extra });
    const cardOf = (id: number, frames: object[]) => ({ id, frames, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null });
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
      surfaces: [{ key: 'default', globalFitMode: 'cover', canvases: [
        cardOf(0, [frameOf(0, 'f-1'), frameOf(1, 'f-2')]),
        cardOf(1, [frameOf(0, 'f-3'), frameOf(1, 'f-1', { autoRepeat: true })]),
      ] }],
      photoCopies: Object.fromEntries([1, 2, 3].map(n => [`f-${n}`, { uploadId: upload(n), width: 3000, height: 2000 }])),
    };
    renderEditor();

    expect(await screen.findByText('Add Files (3/4)', {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it('a photo the device lost comes back from its copy, and the submit sends the copy without uploading', async () => {
    mockStoreEmpty = true;
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
      surfaces: [{ key: 'default', globalFitMode: 'cover', canvases: [
        { id: 0, frames: [{ id: 0, originalFile: null, fileId: 'f-1', fileName: 'a.jpg', fileSize: 4_000_000, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur' }], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null },
        { id: 1, frames: [{ id: 0, originalFile: null, fileId: 'f-2', fileName: 'b.jpg', fileSize: 4_000_000, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur' }], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null },
      ] }],
      photoCopies: {
        'f-1': { uploadId: upload(7), width: 4032, height: 3024 },
        'f-2': { uploadId: upload(8), width: 3000, height: 2000 },
      },
    };
    renderEditor();

    await waitFor(() => expect(cards()).toHaveLength(2));
    await waitFor(() => expect(backend.callsTo('photos/', 'GET')).toHaveLength(2));
    expect(backend.callsTo('photos/', 'GET').map(c => c.path)).toEqual([
      `photos/${upload(7)}/preview`, `photos/${upload(8)}/preview`,
    ]);
    // Nothing is fetched from anywhere else, and each preview is recorded at the original's size.
    expect(backend.callsTo('upload/from-url', 'POST')).toHaveLength(0);
    expect(mockRememberImageSize.mock.calls.map(c => c.slice(1))).toEqual([[4032, 3024], [3000, 2000]]);
    await waitFor(() => expect(screen.queryByText('Loading photo…')).toBeNull());
    expect(screen.queryByText(/not on this device/)).toBeNull();

    // The design keeps naming the copies, so the next time works as well.
    await waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 8000 });
    expect(Object.keys(puts().pop()!.photoCopies ?? {}).sort()).toEqual(['f-1', 'f-2']);

    await submit();
    await waitFor(() => expect(backend.callsTo('editor/render', 'POST')).toHaveLength(1), { timeout: 10000 });
    expect(backend.callsTo('upload/init', 'POST')).toHaveLength(0);
    const body = backend.callsTo('editor/render', 'POST')[0].body as { canvases: Array<{ frames: Array<{ upload_id: string }> }> };
    expect(body.canvases.map(c => c.frames[0].upload_id)).toEqual([upload(7), upload(8)]);
    expect(backend.unexpected).toEqual([]);
  });

  it('photos that come back at different times all get their cards, none is dropped while the others are placed', async () => {
    // Found on the live site (2026-12-05): two copies, the second preview
    // answering after the first had been put on its card, left one card.
    mockStoreEmpty = true;
    // Drawing a card takes real time in a browser; the previews answer at their own pace.
    const { renderCanvas } = jest.requireMock('@/app/editor/layout/[name]/fabric-renderer') as { renderCanvas: jest.Mock };
    renderCanvas.mockImplementation(async () => { await sleep(350); return 'data:image/png;base64,UFJFVklFVw=='; });
    backend.previewDelayMs.set(upload(8), 124);
    backend.previewDelayMs.set(upload(9), 130);
    const card = (id: number, fileId: string, fileName: string) => ({
      id, frames: [{ id: 0, originalFile: null, fileId, fileName, fileSize: 4_000_000, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur' }],
      overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
    });
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
      surfaces: [{ key: 'default', globalFitMode: 'cover', canvases: [card(0, 'f-1', 'a.jpg'), card(1, 'f-2', 'b.jpg'), card(2, 'f-3', 'c.jpg')] }],
      photoCopies: {
        'f-1': { uploadId: upload(7), width: 4032, height: 3024 },
        'f-2': { uploadId: upload(8), width: 4032, height: 3024 },
        'f-3': { uploadId: upload(9), width: 4032, height: 3024 },
      },
    };
    renderEditor();

    await waitFor(() => expect(cards()).toHaveLength(3));
    // Every moment on the way, all three cards are there.
    for (let i = 0; i < 24; i++) {
      expect(cards()).toHaveLength(3);
      await sleep(100);
    }
    await waitFor(() => expect(screen.queryByText('Loading photo…')).toBeNull(), { timeout: 8000 });
    expect(screen.queryByText(/not on this device/)).toBeNull();
    expect(cards()).toHaveLength(3);

    // And what is saved afterwards still holds all three.
    await waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 8000 });
    const saved = puts().pop()!;
    expect(saved.surfaces[0].canvases).toHaveLength(3);
    expect(Object.keys(saved.photoCopies ?? {}).sort()).toEqual(['f-1', 'f-2', 'f-3']);
  });

  it('photos added in one pick, then the device loses its store: the design the page saved itself brings every card back', async () => {
    // The shape the page really saves, not a hand-written one (the live site
    // on 2026-12-05 came back with one card of two).
    const first = renderEditor();
    await addPhotos(['a.jpg', 'b.jpg']);
    await waitFor(() => expect(Object.keys(puts().pop()?.photoCopies ?? {})).toHaveLength(2), { timeout: 8000 });
    const savedByThePage = JSON.parse(JSON.stringify(puts().pop()));
    first.unmount();

    mockStoreEmpty = true;
    backend.savedEditorState = savedByThePage;
    backend.previewDelayMs.set(upload(2), 500);
    renderEditor();

    await waitFor(() => expect(cards().length).toBeGreaterThan(0));
    for (let i = 0; i < 20; i++) {
      expect(cards()).toHaveLength(2);
      await sleep(100);
    }
    await waitFor(() => expect(screen.queryByText('Loading photo…')).toBeNull(), { timeout: 8000 });
    expect(screen.queryByText(/not on this device/)).toBeNull();
    expect(cards()).toHaveLength(2);
    await waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 8000 });
    expect(puts().pop()!.surfaces[0].canvases).toHaveLength(2);
  });

  it('the kill switch does not stop a photo coming back from a copy already made', async () => {
    mockConfig = { serverPhotoCopies: 'off' };
    mockStoreEmpty = true;
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
      surfaces: [{ key: 'default', globalFitMode: 'cover', canvases: [
        { id: 0, frames: [{ id: 0, originalFile: null, fileId: 'f-1', fileName: 'a.jpg', fileSize: 4_000_000, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur' }], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null },
      ] }],
      photoCopies: { 'f-1': { uploadId: upload(7), width: 4032, height: 3024 } },
    };
    renderEditor();
    await waitFor(() => expect(backend.callsTo('photos/', 'GET')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('Loading photo…')).toBeNull());
    expect(screen.queryByText(/not on this device/)).toBeNull();
  });

  it('a copy our server no longer holds leaves the card saying the photo is not on this device', async () => {
    mockStoreEmpty = true;
    backend.goneUploads.add(upload(7));
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
      surfaces: [{ key: 'default', globalFitMode: 'cover', canvases: [
        { id: 0, frames: [{ id: 0, originalFile: null, fileId: 'f-1', fileName: 'a.jpg', fileSize: 4_000_000, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur' }], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null },
      ] }],
      photoCopies: { 'f-1': { uploadId: upload(7), width: 4032, height: 3024 } },
    };
    renderEditor();

    await waitFor(() => expect(cards()).toHaveLength(1));
    await screen.findByText(/not on this device/);
    // Asked once: a copy that is gone is not tried again, and the card is not
    // sent to "tap to try again", which could never work.
    await sleep(500);
    expect(backend.callsTo('photos/', 'GET')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Couldn't load this photo/ })).toBeNull();
  });
});
