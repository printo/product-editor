/**
 * Characterization tests for the editor page (editor/layout/[name]/page.tsx).
 *
 * They pin what the page does today — the requests it sends, in what order,
 * with what bodies, and what the customer sees — so page.tsx can be split
 * into components and hooks (docs/LARGE_FILE_SPLIT_PLAN.md, part 2) with the
 * same suite passing unchanged after every move. Stubbed: the canvas library
 * and image decoding (happy-dom has no 2D canvas), orientation detection,
 * HEIC/PDF conversion, auth and routing. Everything else — state, effects,
 * upload chunking, autosave, restore, the render request — runs for real
 * against FakeBackend. Timers are real, so the autosave debounce (2 s) and the
 * dashboard's status poll (first at ~2 s) are waited out, not faked.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  BOOK_LAYOUT, CALENDAR_FINANCIAL_GENZ, CALENDAR_LAYOUT, CALENDAR_NO_HOLIDAYS, FakeBackend, LAYOUT_4X6, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl,
} from './editor-page-harness';
import { isImageComplete } from '@/lib/image-utils';

jest.setTimeout(30000);

// Next's router and params are stable objects between renders; several of the
// page's effects depend on `router`, so a fresh object per render would loop.
const mockPush = jest.fn();
const mockRouter = { push: mockPush, replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() };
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
// The page always loads the default overlay font (Inter) from Google. React
// holds a render behind a `<link rel=stylesheet precedence>` until it loads,
// and happy-dom never loads one, so the page would stay on its spinner.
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

const ORDER_ID = 'TEST-ORDER-1';
const JOB_ID = '11111111-1111-4111-8111-111111111111';
let backend: FakeBackend;

beforeEach(() => {
  backend = new FakeBackend();
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  mockSession = { data: null, status: 'unauthenticated' };
  mockParams = { name: LAYOUT_NAME };
  mockPush.mockReset();
  localStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

function photoInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]');
  if (!input) throw new Error('multi-photo file input not found');
  return input;
}

async function addPhotos(names: string[]) {
  const user = userEvent.setup();
  await user.upload(photoInput(), names.map(makePhoto));
}

// The card is the box around its own "Edit canvas N" button.
const cards = () => screen.queryAllByRole('button', { name: /^Edit canvas \d+/ }).map(b => b.parentElement!);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openEditorWithPhotos(names: string[]) {
  renderEditor();
  await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
  await waitFor(() => photoInput());
  await addPhotos(names);
  await waitFor(() => expect(cards()).toHaveLength(names.length));
}

/** Every string anywhere in a JSON-ish value. */
function allStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => allStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => allStrings(x, out));
  return out;
}

type Frame = { fileName?: string; rotation?: number };
type PutBody = {
  layout_name: string;
  editor_state: {
    layoutName?: string;
    surfaces: Array<{ key: string; canvases: Array<{ frames: Frame[] }> }>;
    calendarState?: { themePreset?: string; calendarType?: string; genzPalette?: string; cells?: Record<string, unknown[]> };
    bookState?: { pageCount?: number };
    template?: { id?: string } | null;
  };
};
const lastPut = (orderId: string) => backend.callsTo(`canvas-state/${orderId}/`, 'PUT').pop()?.body as PutBody | undefined;

const RETRO_TEMPLATE = {
  id: 'retro-birthday', displayName: 'Retro Birthday', layoutName: LAYOUT_NAME, thumbnailUrl: null,
  decoration: { surfaces: { default: { bgColor: '#fff4e6', overlays: [] } } },
};
const templatePicker = () => screen.queryByRole('dialog', { name: 'Choose a template' });

describe('editor page — embed mode', () => {
  beforeEach(() => {
    setEditorUrl('embed');
    backend.editorInit = { order_id: ORDER_ID };
  });

  it('loads the layout through the embed proxy with the embed token, and adopts the session order id', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
    const init = backend.callsTo('editor/init')[0];
    expect(init.query.get('layout')).toBe(LAYOUT_NAME);
    expect(init.headers['x-embed-token']).toBe('test-embed-token');
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    expect(backend.unexpected).toEqual([]);
  });

  it('a published template does not open the picker by itself unless the session asked (template_flow=1)', async () => {
    backend.templates = [RETRO_TEMPLATE];
    renderEditor();
    await waitFor(() => expect(backend.callsTo('templates')).toHaveLength(1));
    await waitFor(() => photoInput());
    await sleep(50);
    expect(templatePicker()).toBeNull();
    expect(screen.queryByRole('button', { name: /Start with a template/ })).toBeNull();
  });

  it('with template_flow=1 the picker is the first step, and "Start blank" leaves a plain empty page', async () => {
    backend.templates = [RETRO_TEMPLATE];
    window.history.replaceState(null, '', `/editor/layout/${LAYOUT_NAME}?token=test-embed-token&template_flow=1`);
    renderEditor();
    const picker = await screen.findByRole('dialog', { name: 'Choose a template' });
    expect(picker.textContent).toMatch(/Start with a template/);
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /Start blank/ })[0]);
    await waitFor(() => expect(templatePicker()).toBeNull());
    expect(screen.queryByRole('button', { name: /Start with a template/ })).toBeNull();
    expect(photoInput()).toBeTruthy();
  });

  it('the heading shows the Display Name ops set, not one made from the identifier', async () => {
    backend.layout = { ...LAYOUT_4X6, displayName: 'Classic Print – Two-Up' };
    renderEditor();
    expect(await screen.findByRole('heading', { level: 1, name: 'Classic Print – Two-Up' })).toBeInTheDocument();
  });

  it('the heading falls back to the identifier, tidied, when a layout has no Display Name', async () => {
    const { displayName: _unused, ...withoutDisplayName } = LAYOUT_4X6;
    backend.layout = withoutDisplayName;
    renderEditor();
    expect(await screen.findByRole('heading', { level: 1, name: 'Test 4x6' })).toBeInTheDocument();
  });

  it('the toolbar pins once scrolled past it: its observer starts as soon as the toolbar appears', async () => {
    type Watcher = { cb: IntersectionObserverCallback; targets: Element[] };
    const watchers: Watcher[] = [];
    const Real = window.IntersectionObserver;
    window.IntersectionObserver = class {
      targets: Element[] = [];
      constructor(public cb: IntersectionObserverCallback) { watchers.push(this); }
      observe(el: Element) { this.targets.push(el); }
      unobserve() {}
      disconnect() { this.targets = []; }
      takeRecords() { return []; }
    } as unknown as typeof IntersectionObserver;
    try {
      renderEditor();
      const toolbar = (await screen.findByRole('button', { name: 'Toggle blur effect' })).closest('.backdrop-blur-3xl') as HTMLElement;
      const sentinel = toolbar.parentElement!.firstElementChild!;
      await waitFor(() => expect(watchers.some((w) => w.targets.includes(sentinel))).toBe(true));
      const watcher = watchers.find((w) => w.targets.includes(sentinel))!;
      const report = (isIntersecting: boolean) =>
        act(() => watcher.cb([{ isIntersecting } as IntersectionObserverEntry], watcher as unknown as IntersectionObserver));
      report(false);
      expect(toolbar.style.position).toBe('fixed');
      report(true);
      expect(toolbar.style.position).toBe('');
    } finally {
      window.IntersectionObserver = Real;
    }
  });

  it('adding photos twice appends — the second pick never replaces the first', async () => {
    await openEditorWithPhotos(['a.jpg', 'b.jpg']);
    await addPhotos(['c.jpg']);
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(backend.unexpected).toEqual([]);
  });

  it('autosaves the design once settled: PUT after the restore GET, layout named, no preview images', async () => {
    await openEditorWithPhotos(['a.jpg', 'b.jpg']);
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length).toBeGreaterThan(0), { timeout: 8000 });
    const restoreGet = backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')[0];
    const puts = backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT');
    for (const put of puts) expect(put.seq).toBeGreaterThan(restoreGet.seq);
    const last = puts[puts.length - 1].body as PutBody;
    expect(last.layout_name).toBe(LAYOUT_NAME);
    expect(last.editor_state.layoutName).toBe(LAYOUT_NAME);
    expect(last.editor_state.surfaces).toHaveLength(1);
    expect(last.editor_state.surfaces[0].canvases).toHaveLength(2);
    expect(allStrings(last).filter((s) => s.startsWith('data:'))).toEqual([]);
    expect(backend.unexpected).toEqual([]);
  });

  it('a slow restore is never overwritten: no autosave until the saved design has landed (PR #166)', async () => {
    // Session 1: build a design and capture what autosave stores.
    await openEditorWithPhotos(['a.jpg', 'b.jpg']);
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length).toBeGreaterThan(0), { timeout: 8000 });
    const saved = (backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').pop()!.body as PutBody).editor_state;
    cleanup();

    // Session 2: the restore GET takes longer than the 2 s autosave debounce.
    backend = new FakeBackend();
    backend.editorInit = { order_id: ORDER_ID };
    backend.savedEditorState = saved;
    global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
    const release = backend.holdNextRestore();
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await sleep(3500);
    expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT')).toEqual([]);

    release();
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 8000 });
    // Anything written after the restore carries the restored design, never a blank one.
    await sleep(2500);
    for (const put of backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT')) {
      expect((put.body as PutBody).editor_state.surfaces[0].canvases).toHaveLength(2);
    }
    expect(backend.unexpected).toEqual([]);
  });

  it('over the ordered quantity: the pick is held, "Keep first N" keeps exactly N', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 2 };
    renderEditor();
    await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg', 'c.jpg']);
    const dialog = await screen.findByRole('alertdialog', { name: 'More images than ordered' });
    expect(cards()).toHaveLength(0);
    await userEvent.setup().click(within(dialog).getByRole('button', { name: /Keep first 2/i }));
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(screen.queryByRole('alertdialog', { name: 'More images than ordered' })).toBeNull();
  });

  it.each([
    ['a plain layout', (l: Record<string, unknown>) => l],
    ['a product with a single side', (l: Record<string, unknown>) => ({
      ...l, type: 'product', canvas: undefined, frames: undefined,
      surfaces: [{ key: 'front', label: 'Front', canvas: l.canvas, frames: l.frames }],
    })],
  ])('one design per order on %s: one photo for any quantity, no shortfall warning', async (_shape, shape) => {
    backend.layout = { ...shape(backend.layout), singleDesign: true };
    backend.editorInit = { order_id: ORDER_ID, qty: 5 };
    renderEditor();
    await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg', 'c.jpg']);
    const dialog = await screen.findByRole('alertdialog', { name: 'One design per order' });
    await userEvent.setup().click(within(dialog).getByRole('button', { name: /Keep first 1/i }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.queryByTestId('qty-under-banner')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeEnabled();
  });

  it('under the ordered quantity: warns with the counts but still allows submitting', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 3 };
    await openEditorWithPhotos(['a.jpg']);
    expect(await screen.findByTestId('qty-under-banner')).toHaveTextContent('1 of 3 images uploaded');
    expect(screen.getByRole('button', { name: 'Save and continue' })).toBeEnabled();
  });

  it('the under-quantity banner steps aside while the submit dialog is open', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 3 };
    await openEditorWithPhotos(['a.jpg']);
    await screen.findByTestId('qty-under-banner');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await screen.findByText('Ready to Submit?');
    expect(screen.queryByTestId('qty-under-banner')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Go Back' }));
    await screen.findByTestId('qty-under-banner');
  });

  it('removing a photo asks first, then removes exactly that card', async () => {
    await openEditorWithPhotos(['a.jpg', 'b.jpg']);
    const user = userEvent.setup();
    await user.click(screen.getAllByTitle('Remove Photo')[0]);
    await screen.findByText('Remove image?');
    expect(cards()).toHaveLength(2);
    const dialog = screen.getByText('Remove image?').closest('[role="dialog"]') ?? document.body;
    const confirm = within(dialog as HTMLElement).getAllByRole('button').find((b) => /remove|delete|yes/i.test(b.textContent || ''));
    await user.click(confirm!);
    await waitFor(() => expect(cards()).toHaveLength(1));
  });

  it('an incomplete photo asks first: the prompt takes focus, and Escape cancels the pick', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
    await waitFor(() => photoInput());
    jest.mocked(isImageComplete).mockResolvedValueOnce(false);
    await addPhotos(['cut-off.jpg']);
    const prompt = await screen.findByRole('alertdialog', { name: 'Incomplete image detected' });
    expect(prompt).toContainElement(document.activeElement as HTMLElement);
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(cards()).toHaveLength(0);
  });

  it("keys pressed on a card's own buttons reach those buttons: Enter on Remove Photo asks first, Space on Rotate rotates", async () => {
    await openEditorWithPhotos(['a.jpg']);
    await waitFor(() => expect(lastPut(ORDER_ID)).toBeDefined(), { timeout: 8000 });
    const user = userEvent.setup();
    screen.getAllByTitle('Remove Photo')[0].focus();
    await user.keyboard('{Enter}');
    const confirm = await screen.findByRole('alertdialog', { name: 'Remove image?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    screen.getByTitle('Rotate 90°').focus();
    await user.keyboard(' ');
    await waitFor(() => expect(lastPut(ORDER_ID)!.editor_state.surfaces[0].canvases[0].frames[0].rotation).toBe(90), { timeout: 8000 });
    expect(cards()).toHaveLength(1);
  });

  it('quick rotate turns the photo 90° and the autosave carries it', async () => {
    await openEditorWithPhotos(['a.jpg']);
    await waitFor(() => expect(lastPut(ORDER_ID)).toBeDefined(), { timeout: 8000 });
    await userEvent.setup().click(screen.getByTitle('Rotate 90°'));
    await waitFor(() => expect(lastPut(ORDER_ID)!.editor_state.surfaces[0].canvases[0].frames[0].rotation).toBe(90), { timeout: 8000 });
  });

  it('tap-to-swap exchanges two photos and the autosave carries the new order', async () => {
    await openEditorWithPhotos(['a.jpg', 'b.jpg']);
    await waitFor(() => expect(lastPut(ORDER_ID)).toBeDefined(), { timeout: 8000 });
    const order = () => lastPut(ORDER_ID)!.editor_state.surfaces[0].canvases.map((c) => c.frames[0].fileName);
    expect(order()).toEqual(['a.jpg', 'b.jpg']);
    const user = userEvent.setup();
    await user.click(screen.getAllByTitle('Swap Photo')[0]);
    await screen.findByText('Tap another photo to swap');
    await user.click(cards()[1]);
    await waitFor(() => expect(order()).toEqual(['b.jpg', 'a.jpg']), { timeout: 8000 });
  });

  it('Save & Continue uploads each photo, submits the render with real upload ids, and tells the parent page', async () => {
    const postMessage = jest.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
    await openEditorWithPhotos(['a.jpg', 'b.jpg']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await screen.findByText('Ready to Submit?');
    await user.click(screen.getAllByRole('checkbox').pop()!);
    await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));

    await waitFor(() => expect(backend.callsTo('editor/render', 'POST')).toHaveLength(1), { timeout: 10000 });
    const inits = backend.callsTo('upload/init', 'POST');
    expect(inits.map((c) => (c.body as { filename: string }).filename).sort()).toEqual(['a.jpg', 'b.jpg']);
    for (const c of inits) expect(c.headers['x-embed-token']).toBe('test-embed-token');
    const render = backend.callsTo('editor/render', 'POST')[0];
    const body = render.body as {
      layout_name: string; order_id: string;
      canvases: Array<{ surface_key: string; frames: Array<{ upload_id: string }> }>;
    };
    expect(body.layout_name).toBe(LAYOUT_NAME);
    expect(body.order_id).toBe(ORDER_ID);
    expect(body.canvases).toHaveLength(2);
    const uploadIds = new Set(
      backend.callsTo('upload/', 'POST').filter((c) => c.path.endsWith('/complete')).map((c) => c.path.split('/')[1]),
    );
    for (const c of body.canvases) {
      expect(c.surface_key).toBe('default');
      expect(uploadIds.has(c.frames[0].upload_id)).toBe(true);
    }
    // The submit carries what restore.json needs: the design as it stands,
    // and one id per uploaded photo that the design's own frames use.
    const { restore } = render.body as {
      restore: {
        editor_state: { layoutName: string; surfaces: Array<{ key: string; canvases: Array<{ dataUrl: unknown; frames: Array<{ fileId?: string; fileName?: string; originalFile: unknown }> }> }> };
        files: Array<{ file_id: string; upload_id: string }>;
      };
    };
    expect(restore.files.map((f) => f.upload_id).sort()).toEqual([...uploadIds].sort());
    expect(new Set(restore.files.map((f) => f.file_id)).size).toBe(2);
    expect(restore.editor_state.layoutName).toBe(LAYOUT_NAME);
    const savedCards = restore.editor_state.surfaces.flatMap((s) => s.canvases);
    expect(savedCards).toHaveLength(2);
    expect(savedCards.map((c) => c.frames[0].fileId).sort()).toEqual(restore.files.map((f) => f.file_id).sort());
    for (const c of savedCards) {
      expect(c.dataUrl).toBeNull();
      expect(c.frames[0].originalFile).toBeNull();
    }
    // Each card's photo in the design is the upload the print used for that card.
    const fileIdByUpload = new Map(restore.files.map((f) => [f.upload_id, f.file_id]));
    expect(savedCards.map((c) => c.frames[0].fileId)).toEqual(body.canvases.map((c) => fileIdByUpload.get(c.frames[0].upload_id)));

    // Uploads finish before the render is submitted.
    const lastComplete = Math.max(...backend.callsTo('upload/', 'POST').filter((c) => c.path.endsWith('/complete')).map((c) => c.seq));
    expect(render.seq).toBeGreaterThan(lastComplete);

    await waitFor(() => expect(postMessage).toHaveBeenCalled());
    const [message, targetOrigin] = postMessage.mock.calls[0];
    expect(message).toEqual(expect.objectContaining({ type: 'pe:render_job', jobId: JOB_ID, orderID: ORDER_ID }));
    expect(targetOrigin).toBe('https://printo.in');
    expect(targetOrigin).not.toBe('*');
    expect(backend.unexpected).toEqual([]);
  });
});

describe('editor page — dashboard mode', () => {
  beforeEach(() => {
    setEditorUrl('dashboard', ORDER_ID);
    mockSession = {
      status: 'authenticated',
      data: { user: { id: 'TEST', name: 'Test User', email: 'test@printo.in', role: 'user' }, accessToken: 'x', is_ops_team: false },
    };
  });

  it('loads through the internal proxy, with no embed token', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
    expect(backend.callsTo('editor/init')[0].headers['x-embed-token']).toBeUndefined();
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(/^\/api\/internal\/proxy\/editor\/init\?/);
  });

  it('a published template opens the picker first, without being asked; picking it names it on the empty page', async () => {
    backend.templates = [RETRO_TEMPLATE];
    renderEditor();
    const picker = await screen.findByRole('dialog', { name: 'Choose a template' });
    expect(picker.textContent).toMatch(/Start with a template/);
    fireEvent.click(screen.getByRole('button', { name: /Retro Birthday/ }));
    await waitFor(() => expect(templatePicker()).toBeNull());
    expect(screen.getByText('Template: Retro Birthday')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start with a template/ })).toBeNull();
    // The choice is saved before any photo, so a reload does not ask again.
    await waitFor(() => expect(lastPut(ORDER_ID)?.editor_state.template?.id).toBe('retro-birthday'), { timeout: 4000 });
    // Opened again from the toolbar it is the ordinary picker, with a Close.
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }));
    expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('a saved template with no photos yet comes back on reload, and the picker stays shut', async () => {
    backend.templates = [RETRO_TEMPLATE];
    backend.savedEditorState = { layoutName: LAYOUT_NAME, surfaces: [{ key: 'default', canvases: [] }], template: RETRO_TEMPLATE };
    renderEditor();
    expect(await screen.findByText('Template: Retro Birthday')).toBeInTheDocument();
    await sleep(50);
    expect(templatePicker()).toBeNull();
  });

  it('redirects to /login when signed out', async () => {
    mockSession = { data: null, status: 'unauthenticated' };
    renderEditor();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/login'));
    expect(backend.callsTo('editor/init')).toHaveLength(0);
  });

  it('Download renders on the server, polls the status, then hands the ZIP URL to the browser', async () => {
    const clicks: Array<{ href: string; download: string; attached: boolean }> = [];
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicks.push({ href: this.getAttribute('href') || '', download: this.download, attached: this.isConnected });
    });
    await openEditorWithPhotos(['a.jpg']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await screen.findByText('Ready to Download?');
    await user.click(screen.getAllByRole('checkbox')[0]);
    await user.click(screen.getByText('ZIP Archive'));

    // The first status poll is ~2 s after submit; a completed job triggers the download.
    await waitFor(() => expect(clicks).toHaveLength(1), { timeout: 15000 });
    expect(clicks[0].href).toMatch(new RegExp(`^/api/internal/proxy/jobs/${JOB_ID}/download/\\?include_uploads=[01]$`));
    expect(clicks[0].download).toBe(`${LAYOUT_NAME}.zip`);
    // The link is never attached to the React-owned document.
    expect(clicks[0].attached).toBe(false);
    const render = backend.callsTo('editor/render', 'POST')[0];
    expect((render.body as { canvases: unknown[] }).canvases).toHaveLength(1);
    const polls = backend.callsTo(`render-status/${JOB_ID}/`, 'GET');
    expect(polls.length).toBeGreaterThan(0);
    expect(polls[0].seq).toBeGreaterThan(render.seq);
    expect(backend.unexpected).toEqual([]);
  });

  it('the print-sheet window takes focus, and Escape closes it and gives focus back to Download', async () => {
    await openEditorWithPhotos(['a.jpg']);
    const user = userEvent.setup();
    const download = screen.getByRole('button', { name: 'Download' });
    await user.click(download);
    await screen.findByText('Ready to Download?');
    await user.click(screen.getAllByRole('checkbox')[0]);
    await user.click(screen.getByText('Imposition'));
    const sheets = await screen.findByRole('dialog', { name: 'Print settings' });
    expect(within(sheets).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(download).toHaveFocus();
  });

  it('a vector layout offers the ZIP alone: its print sheet would be a picture, not the vector file', async () => {
    backend.layout = { ...LAYOUT_4X6, vectorOutput: true };
    renderEditor();
    const user = userEvent.setup();
    const download = await screen.findByRole('button', { name: 'Download' });
    await waitFor(() => expect(download).toBeEnabled());
    await user.click(download);
    await screen.findByText('Ready to Download?');
    expect(screen.getByText('ZIP Archive')).toBeInTheDocument();
    expect(screen.queryByText('Imposition')).toBeNull();
  });
});

describe('editor page — calendar layouts', () => {
  beforeEach(() => {
    setEditorUrl('embed');
    mockParams = { name: 'test_calendar' };
    backend.editorInit = { order_id: ORDER_ID };
  });

  it('loads holidays when the print carries them', async () => {
    backend.layout = CALENDAR_LAYOUT as unknown as Record<string, unknown>;
    renderEditor();
    await waitFor(() => expect(backend.callsTo('holidays/', 'GET').length).toBeGreaterThan(0));
    expect(backend.callsTo('holidays/')[0].path).toMatch(/^holidays\/en-IN\/\d{4}$/);
    expect(backend.unexpected).toEqual([]);
  });

  it('a slow restore is never overwritten by the layout-default autosave (the PR #166 calendar path)', async () => {
    backend.layout = CALENDAR_FINANCIAL_GENZ as unknown as Record<string, unknown>;
    // Session 1: a calendar design with one photo; capture what autosave stores.
    await openEditorWithPhotos(['a.jpg']);
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length).toBeGreaterThan(0), { timeout: 8000 });
    const saved = (backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').pop()!.body as PutBody).editor_state;
    expect(saved.surfaces[0].canvases).toHaveLength(1);
    expect(saved.calendarState).toMatchObject({ calendarType: 'financial', themePreset: 'modern-genz' });
    cleanup();

    // Session 2: applying the layout's calendar defaults asks for an autosave
    // while the restore GET is still in flight. It must wait for the restore.
    backend = new FakeBackend();
    backend.layout = CALENDAR_FINANCIAL_GENZ as unknown as Record<string, unknown>;
    backend.editorInit = { order_id: ORDER_ID };
    backend.savedEditorState = saved;
    global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
    const release = backend.holdNextRestore();
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await sleep(3500);
    expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT')).toEqual([]);

    release();
    await sleep(3000);
    for (const put of backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT')) {
      expect((put.body as PutBody).editor_state.surfaces[0].canvases).toHaveLength(1);
    }
    expect(backend.unexpected).toEqual([]);
  });

  it('the day editor moves to any printed date; the event and the layout’s default palette are saved', async () => {
    backend.layout = {
      ...CALENDAR_LAYOUT, calendar: { ...CALENDAR_LAYOUT.calendar, defaultGenzPalette: 'lilac' },
    } as unknown as Record<string, unknown>;
    backend.genzStyle = {
      defaultPalette: 'butter',
      palettes: ['butter', 'lilac'].map((name) => ({
        name, label: name, bg: '#fff', month: '#000', weekday: '#000', grid: '#eee', date: '#000', pill: '#ccc', dotCycle: ['#f00', '#0f0', '#00f'],
      })),
    };
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    // The day editor opens from a month's date grid, drawn on that month's card.
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg', 'c.jpg']);
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(screen.queryByTestId('month-tiles-grid')).toBeNull();
    const user = userEvent.setup();
    await user.click(within(cards()[2]).getByRole('button', { name: 'Add dates to March 2026' }));
    const panel = await screen.findByRole('dialog', { name: /March 2026/ });
    expect(panel).toHaveAttribute('data-cell-iso', '2026-03-01');
    await user.click(within(panel).getByRole('button', { name: '15 March 2026' }));
    expect(panel).toHaveAttribute('data-cell-iso', '2026-03-15');
    // Keyboard: one week on.
    await user.keyboard('{ArrowDown}');
    expect(panel).toHaveAttribute('data-cell-iso', '2026-03-22');
    await user.type(within(panel).getByTestId('cell-editor-input'), 'Anniversary{Enter}');
    expect(within(panel).getByRole('button', { name: '22 March 2026, 1 entry' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      const cal = lastPut(ORDER_ID)?.editor_state.calendarState;
      expect(cal?.cells).toEqual({ '2026-03-22': [{ type: 'text', text: 'Anniversary' }] });
      expect(cal?.genzPalette).toBe('lilac');
    }, { timeout: 8000 });
    await user.click(within(panel).getByTestId('cell-editor-close'));
    await user.click(screen.getByRole('button', { name: 'Gen-Z' }));
    expect(within(screen.getByTestId('genz-palette-swatches')).getByTitle('lilac')).toHaveAttribute('aria-pressed', 'true');
    expect(backend.unexpected).toEqual([]);
  });

  it('front and back covers are cards of their own, saved with the design and sent around the months', async () => {
    const cover = (windows: number) => ({
      canvas: { width: 800, height: 1000, widthMm: 100, heightMm: 125 },
      frames: Array.from({ length: windows }, (_, i) => ({ id: `c${i}`, x: 0.1, y: 0.1 + i * 0.45, width: 0.8, height: 0.4 })),
    });
    backend.layout = { ...CALENDAR_LAYOUT, frontCover: cover(2), backCover: cover(1) } as unknown as Record<string, unknown>;
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    const front = await screen.findByTestId('calendar-cover-cover_front');
    const back = screen.getByTestId('calendar-cover-cover_back');
    expect(within(front).getByRole('button', { name: /Add photos for the front cover/ })).toBeInTheDocument();
    expect(within(back).getByRole('button', { name: /Add a photo for the back cover/ })).toBeInTheDocument();
    // Only the printed side is offered: nothing about an inside or a blank page.
    expect(screen.queryByText(/inside|blank/i)).toBeNull();

    await waitFor(() => photoInput());
    await addPhotos(['m1.jpg', 'm2.jpg']);
    await waitFor(() => expect(cards()).toHaveLength(2));

    const user = userEvent.setup();
    await user.upload(front.querySelector('input[type="file"]') as HTMLInputElement, [makePhoto('cover1.jpg'), makePhoto('cover2.jpg')]);
    await within(front).findByRole('img', { name: 'Front Cover' });
    // The cover's photos are not month photos: the month cards are unchanged.
    expect(cards()).toHaveLength(2);

    await waitFor(() => {
      const state = lastPut(ORDER_ID)?.editor_state;
      const byKey = Object.fromEntries((state?.surfaces ?? []).map((sf: { key: string; canvases: unknown[] }) => [sf.key, sf.canvases.length]));
      expect(byKey).toEqual({ default: 2, cover_front: 1, cover_back: 0 });
    }, { timeout: 8000 });

    // Submit: front cover, the months, then the back cover (left empty, so blank).
    await user.click(screen.getByRole('button', { name: 'Save and continue' }));
    await screen.findByText('Ready to Submit?');
    await user.click(screen.getAllByRole('checkbox').pop()!);
    await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
    await waitFor(() => expect(backend.callsTo('editor/render', 'POST')).toHaveLength(1), { timeout: 10000 });
    const { canvases } = backend.callsTo('editor/render', 'POST')[0].body as {
      canvases: Array<{ surface_key: string; frames: Array<{ upload_id: string | null }> }>;
    };
    expect(canvases.map((c) => c.surface_key)).toEqual(['cover_front', 'default', 'default', 'cover_back']);
    expect(canvases[0].frames).toHaveLength(2);
    expect(canvases[0].frames.every((f) => f.upload_id)).toBe(true);
    expect(canvases[3].frames.map((f) => f.upload_id)).toEqual([null]);
    expect(backend.unexpected).toEqual([]);
  });

  it('never loads holidays when the print has none', async () => {
    backend.layout = CALENDAR_NO_HOLIDAYS as unknown as Record<string, unknown>;
    renderEditor();
    await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await sleep(500);
    expect(backend.callsTo('holidays/')).toEqual([]);
    expect(backend.unexpected).toEqual([]);
  });
});

describe('editor page — book layouts', () => {
  beforeEach(() => {
    setEditorUrl('embed');
    mockParams = { name: 'test_book' };
    backend.editorInit = { order_id: ORDER_ID };
    backend.layout = BOOK_LAYOUT as unknown as Record<string, unknown>;
  });

  // Which photo each page of the last autosave holds, e.g. "cover=a.jpg".
  const bookPages = () => (lastPut(ORDER_ID)!.editor_state.surfaces as Array<{ key: string; canvases: Array<{ frames: Frame[] }> }>)
    .map(sf => `${sf.key}=${sf.canvases.map(c => c.frames.map(f => f.fileName).join('+')).join(',')}`);

  it('Add Photos again fills the next empty pages and keeps the pages already filled', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg', 'c.jpg']);
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('c.jpg'), { timeout: 8000 });
    expect(bookPages().slice(0, 4)).toEqual(['cover=a.jpg', 'page_01=b.jpg', 'page_02=c.jpg', 'page_03=']);

    await addPhotos(['d.jpg', 'e.jpg']);
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('e.jpg'), { timeout: 8000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bookPages().slice(0, 6)).toEqual([
      'cover=a.jpg', 'page_01=b.jpg', 'page_02=c.jpg', 'page_03=d.jpg', 'page_04=e.jpg', 'page_05=',
    ]);
    expect(backend.unexpected).toEqual([]);
  });

  it('more photos than empty pages asks to extend, and extending keeps the pages already filled', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg', 'c.jpg']);
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('c.jpg'), { timeout: 8000 });
    const empty = bookPages().filter(p => p.endsWith('=')).length;

    const more = Array.from({ length: empty + 2 }, (_, i) => `n${i + 1}.jpg`);
    await addPhotos(more);
    const prompt = await screen.findByRole('alertdialog', { name: /won't all fit on 8 pages/ });
    await userEvent.setup().click(within(prompt).getByRole('button', { name: /^Extend to 12 pages$/ }));
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain(more.at(-1)), { timeout: 8000 });
    const pages = bookPages();
    expect(pages.slice(0, 3)).toEqual(['cover=a.jpg', 'page_01=b.jpg', 'page_02=c.jpg']);
    for (const name of more) expect(pages.filter(p => p.endsWith(`=${name}`))).toHaveLength(1);
    expect(lastPut(ORDER_ID)!.editor_state.bookState?.pageCount).toBe(12);
  });

  it('keeping the page count places what fits in the empty pages and says how many were left out', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg', 'c.jpg']);
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('c.jpg'), { timeout: 8000 });
    const empty = bookPages().filter(p => p.endsWith('=')).length;

    const more = Array.from({ length: empty + 2 }, (_, i) => `n${i + 1}.jpg`);
    await addPhotos(more);
    const prompt = await screen.findByRole('alertdialog', { name: /won't all fit on 8 pages/ });
    await userEvent.setup().click(within(prompt).getByRole('button', { name: 'Keep 8 pages' }));
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain(more[empty - 1]), { timeout: 8000 });
    const pages = bookPages();
    expect(pages.slice(0, 3)).toEqual(['cover=a.jpg', 'page_01=b.jpg', 'page_02=c.jpg']);
    expect(pages.filter(p => p.endsWith('='))).toEqual([]);
    expect(allStrings(lastPut(ORDER_ID)?.editor_state)).not.toContain(more.at(-1));
    expect(await screen.findByText(/2 photos didn't fit/)).toBeInTheDocument();
  });

  it('the offer to add pages counts pages that come back with their photos', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    // Fill the whole 8-page book, then shrink it to 4: pages 5-8 are put away with their photos.
    const full = Array.from({ length: 10 }, (_, i) => `f${i + 1}.jpg`);
    await addPhotos(full);
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('f10.jpg'), { timeout: 8000 });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Fewer pages' }));
    await waitFor(() => expect(lastPut(ORDER_ID)?.editor_state.bookState?.pageCount).toBe(4), { timeout: 8000 });

    // 3 more photos: 8 pages would bring back the four full pages and still have no room.
    await addPhotos(['x1.jpg', 'x2.jpg', 'x3.jpg']);
    const prompt = await screen.findByRole('alertdialog', { name: /won't all fit on 4 pages/ });
    expect(within(prompt).getByRole('button', { name: /^Extend to 12 pages$/ })).toBeInTheDocument();
    expect(prompt).toHaveTextContent('Every page already has a photo.');
    await user.click(within(prompt).getByRole('button', { name: /^Extend to 12 pages$/ }));
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('x3.jpg'), { timeout: 8000 });
    const pages = bookPages();
    for (const name of [...full, 'x1.jpg', 'x2.jpg', 'x3.jpg']) expect(pages.filter(p => p.endsWith(`=${name}`))).toHaveLength(1);
  });

  it('a full book at its most pages adds nothing and does not tell the customer to add pages', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'More pages' }));
    await user.click(screen.getByRole('button', { name: 'More pages' }));
    await waitFor(() => expect(lastPut(ORDER_ID)?.editor_state.bookState?.pageCount).toBe(16), { timeout: 8000 });
    const full = Array.from({ length: 18 }, (_, i) => `f${i + 1}.jpg`);
    await addPhotos(full);
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('f18.jpg'), { timeout: 8000 });

    await addPhotos(['late.jpg']);
    expect(await screen.findByText(/nothing was added/)).toHaveTextContent('To change one, tap the bin on that page');
    expect(screen.queryByText(/Add more pages/)).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('the page-count control steps the count and the autosave carries it', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    const more = await screen.findByRole('button', { name: 'More pages' });
    await userEvent.setup().click(more);
    await waitFor(() => expect(lastPut(ORDER_ID)?.editor_state.bookState?.pageCount).toBe(12), { timeout: 8000 });
    expect(backend.unexpected).toEqual([]);
  });

  it("Enter on a page card's Remove Photo button asks to remove the photo", async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    await addPhotos(['a.jpg', 'b.jpg']);
    await waitFor(() => expect(screen.getAllByTitle('Remove Photo').length).toBeGreaterThan(0));
    screen.getAllByTitle('Remove Photo')[0].focus();
    await userEvent.setup().keyboard('{Enter}');
    await screen.findByRole('alertdialog', { name: 'Remove image?' });
  });

  it('more photos than pages asks to extend: the prompt takes focus, and Escape cancels the pick', async () => {
    renderEditor();
    await waitFor(() => expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'GET')).toHaveLength(1));
    await waitFor(() => photoInput());
    const twelve = Array.from({ length: 12 }, (_, i) => `p${i + 1}.jpg`);
    await addPhotos(twelve);
    let prompt = await screen.findByRole('alertdialog', { name: /won't all fit on 8 pages/ });
    expect(prompt).toContainElement(document.activeElement as HTMLElement);
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await sleep(4000); // past the 2 s autosave debounce: nothing from the pick may be saved
    expect(allStrings(lastPut(ORDER_ID)?.editor_state)).not.toContain('p1.jpg');
    // Cancelled, not decided: the same pick asks again, and a decision does place the photos.
    await addPhotos(twelve);
    prompt = await screen.findByRole('alertdialog', { name: /won't all fit on 8 pages/ });
    await userEvent.setup().click(within(prompt).getByRole('button', { name: 'Keep 8 pages' }));
    await waitFor(() => expect(allStrings(lastPut(ORDER_ID)?.editor_state)).toContain('p1.jpg'), { timeout: 8000 });
  });
});
