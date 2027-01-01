/**
 * A one-design product ("One design per order" ticked) opens in the canvas
 * editor, where its image is added, replaced and removed; and moving between
 * sides inside that editor. The whole page and the real canvas editor modal,
 * against FakeBackend.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FakeBackend, LAYOUT_4X6, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';
import type { CanvasItem } from '../types';

jest.setTimeout(30000);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() };
let mockSession: unknown = { data: null, status: 'unauthenticated' };
const mockParams = { name: LAYOUT_NAME };
jest.mock('next/navigation', () => ({
  useParams: () => mockParams,
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
jest.mock('next-auth/react', () => ({
  useSession: () => mockSession,
  signOut: jest.fn(),
  SessionProvider: ({ children }: { children: unknown }) => children,
}));
jest.mock('@/app/editor/layout/[name]/fabric-renderer', () => ({
  renderCanvas: jest.fn(async () => 'data:image/png;base64,UFJFVklFVw=='),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));

// The modal loads its Fabric canvas lazily; here the stand-in below, at once.
jest.mock('next/dynamic', () => () => jest.requireMock('@/app/editor/layout/[name]/FabricEditor').FabricEditor);
// The real canvas editor around a stand-in for its Fabric canvas, which cannot draw here.
jest.mock('@/app/editor/layout/[name]/FabricEditor', () => {
  const React = jest.requireActual('react');
  const Stub = React.forwardRef((props: { onUploadPrompt?: (i: number) => void; editingCanvas: CanvasItem }, ref: unknown) => {
      React.useImperativeHandle(ref, () => ({ toDataURL: () => null, finishTextEditing: () => {} }));
      const empty = props.editingCanvas.frames.every(f => !f.originalFile);
      return empty && props.onUploadPrompt
        ? React.createElement('button', { onClick: () => props.onUploadPrompt!(0) }, 'canvas prompt') : null;
  });
  Stub.displayName = 'FabricEditorStub';
  return { FabricEditor: Stub };
});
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
  detectJpegColorSpace: jest.fn(async () => null),
  isImageComplete: jest.fn(async () => true),
  rememberImageSize: jest.fn(),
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

const ORDER_ID = 'TEST-ONE-DESIGN';
const ONE_DESIGN = { ...LAYOUT_4X6, singleDesign: true } as Record<string, unknown>;

let backend: FakeBackend;
beforeEach(() => {
  backend = new FakeBackend();
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  backend.layout = ONE_DESIGN;
  backend.editorInit = { order_id: ORDER_ID, qty: 5 };
  setEditorUrl('embed', ORDER_ID);
  localStorage.clear();
  mockSession = { data: null, status: 'unauthenticated' };
});
afterEach(() => { delete (window as { parent?: unknown }).parent; });

const editor = () => screen.findByRole('dialog', { name: /editor/i });
const mainInput = () => screen.getByLabelText<HTMLInputElement>('Upload your image');
const submit = () => screen.getByRole('button', { name: 'Save and continue' });
const settle = () => new Promise(resolve => setTimeout(resolve, 700));
const saveChanges = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^save changes$/i }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull());
};
const sent = () => (backend.callsTo('editor/render')[0].body as { canvases: Array<{ frames: Array<{ upload_id: string | null }> }> }).canvases;

/** A card saved with this in its one print area. */
const saved = (frame: Record<string, unknown>, overlays: unknown[] = []) => ({
  layoutName: LAYOUT_NAME, activeSurfaceKey: 'default',
  surfaces: [{ key: 'default', globalFitMode: 'contain', canvases: [{
    id: 0, overlays, bgColor: '#ffffff', paperColor: '#ffffff',
    frames: [{ id: 0, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'contain', ...frame }],
  }] }],
});

it('opens in the canvas editor, takes the image there, and submits that one design', async () => {
  renderEditor();
  await editor();
  expect(submit()).toBeDisabled();
  const user = userEvent.setup();
  const pick = jest.spyOn(mainInput(), 'click');
  await user.click(await screen.findByRole('button', { name: 'canvas prompt' }));
  expect(pick).toHaveBeenCalled();
  await user.upload(mainInput(), makePhoto('logo.jpg'));
  await screen.findByRole('button', { name: 'Replace image' });
  await saveChanges(user);

  expect(submit()).toBeEnabled();
  expect(screen.queryByText('Add your design')).toBeNull();
  expect(screen.getAllByRole('button', { name: /^Edit canvas/ })).toHaveLength(1);
  await user.click(submit());
  await screen.findByText('Ready to Submit?');
  await user.click(screen.getAllByRole('checkbox').pop()!);
  await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
  await waitFor(() => expect(backend.callsTo('editor/render')).toHaveLength(1), { timeout: 10000 });
  expect(sent()).toHaveLength(1);
  expect(sent()[0].frames[0].upload_id).toBeTruthy();
});

it('Remove image brings the empty area back, and nothing can be submitted without an image', async () => {
  renderEditor();
  await editor();
  const user = userEvent.setup();
  await user.upload(mainInput(), makePhoto('wrong.jpg'));
  await saveChanges(user);
  await user.click(screen.getByRole('button', { name: /^Edit canvas/ }));
  await editor();
  await user.click(await screen.findByRole('button', { name: 'Remove image' }));
  await screen.findByRole('button', { name: 'canvas prompt' });
  await saveChanges(user);
  expect(submit()).toBeDisabled();
  expect(screen.getByText('Add your design')).toBeInTheDocument();
  expect(screen.queryByTitle('Remove Photo')).toBeNull();
});

it('removing the photo on the page gives the empty card back without reopening the editor or a shortfall notice', async () => {
  renderEditor();
  await editor();
  const user = userEvent.setup();
  await user.upload(mainInput(), makePhoto('a.jpg'));
  await saveChanges(user);
  await user.click(screen.getByTitle('Remove Photo'));
  await user.click(await screen.findByRole('button', { name: 'Remove' }));
  await screen.findByText('Add your design');
  await settle();
  expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
  expect(screen.queryByTestId('qty-under-banner')).toBeNull();
});

it('closed without adding anything: the page says what to do', async () => {
  renderEditor();
  await editor();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Close editor' }));
  expect(await screen.findByText('Add your design')).toBeInTheDocument();
  await settle();
  expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
});

it.each([
  ['a saved design whose photo is not on this device', saved({ fileId: 'f1', fileName: 'mine.jpg' })],
  ['a saved design with only text', saved({}, [{ id: 't', type: 'text', text: 'Hi', x: 50, y: 50, fontSize: 40, color: '#000000', fontFamily: 'Inter', rotation: 0 }])],
])('%s opens on the page', async (_what, state) => {
  backend.savedEditorState = state;
  renderEditor();
  await screen.findByRole('button', { name: /^Edit canvas/ });
  await settle();
  expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
  expect(screen.queryByText('Add your design')).toBeNull();
});

it('a ticked vector layout shows the upload prompt too, which opens the Add image picker', async () => {
  backend.layout = { ...ONE_DESIGN, vectorOutput: true };
  renderEditor();
  await editor();
  const picker = screen.getByLabelText('Upload your image') as HTMLInputElement;
  const opened = jest.spyOn(picker, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'canvas prompt' }));
  expect(opened).toHaveBeenCalled();
});

describe('a vector layout that prints in colour', () => {
  const words = (color: string) => ({ id: color, type: 'text', text: 'Hi', x: 50, y: 50, fontSize: 40, color, fontFamily: 'Inter', rotation: 0 });
  const colour = { ...LAYOUT_4X6, vectorOutput: true, vectorInk: 'colour' } as Record<string, unknown>;
  const textColours = () => (backend.callsTo('editor/render')[0].body as { canvases: Array<{ overlays: Array<{ color: string }> }> })
    .canvases[0].overlays.map(o => o.color);

  it('asks staff how many colours first, remembers the answer, and sends it', async () => {
    setEditorUrl('dashboard', ORDER_ID);
    mockSession = { data: { user: { name: 'T' } }, status: 'authenticated' };
    backend.editorInit = {};
    backend.layout = colour;
    backend.savedEditorState = saved({}, [words('#ff0000'), words('#0000ff'), words('#000080')]);
    renderEditor();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '2 colours' }));
    expect(new URLSearchParams(window.location.search).get('colours')).toBe('2');
    await screen.findByText(/prints in up to 2 colours, so we changed/);
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await screen.findByText('Ready to Download?');
    await user.click(screen.getAllByRole('checkbox')[0]);
    await user.click(screen.getByText('ZIP Archive'));
    await waitFor(() => expect(backend.callsTo('editor/render')).toHaveLength(1), { timeout: 10000 });
    expect(backend.callsTo('editor/render')[0].body).toMatchObject({ colours: 2 });
    expect(new Set(textColours()).size).toBe(2);
  });

  it.each([
    ['the number the order carries', 2, ['#ff0000', '#0000ff']],
    ['black when the order carries none', null, ['#000000', '#000000']],
  ])('in the embed asks nothing and prints %s', async (_what, colours, printed) => {
    backend.layout = colour;
    backend.editorInit = { order_id: ORDER_ID, colours };
    backend.savedEditorState = saved({}, [words('#ff0000'), words('#0000ff')]);
    renderEditor();
    await waitFor(() => expect(submit()).toBeEnabled());
    await settle();
    expect(screen.queryByText(/How many colours/)).toBeNull();
    const user = userEvent.setup();
    await user.click(submit());
    await screen.findByText('Ready to Submit?');
    await user.click(screen.getAllByRole('checkbox').pop()!);
    await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
    await waitFor(() => expect(backend.callsTo('editor/render')).toHaveLength(1), { timeout: 10000 });
    expect(textColours()).toEqual(printed);
    expect(backend.callsTo('editor/render')[0].body).not.toHaveProperty('colours');
  });

  it('gives a design the submit had to change back to the customer, who then sends what they saw', async () => {
    backend.layout = colour;
    backend.editorInit = { order_id: ORDER_ID };
    backend.savedEditorState = saved({}, [words('#ff0000')]);
    // The match is still drawing the card in black when the customer submits; the restore's own drawing is quick.
    const { renderCanvas } = jest.requireMock('@/app/editor/layout/[name]/fabric-renderer') as { renderCanvas: jest.Mock };
    const draw = renderCanvas.getMockImplementation()!;
    renderCanvas.mockImplementation(async (card: CanvasItem) => {
      const black = card.overlays.some(o => o.type === 'text' && o.color === '#000000');
      if (black) await new Promise(resolve => setTimeout(resolve, 2500));
      return 'data:image/png;base64,UFJFVklFVw==';
    });
    renderEditor();
    const user = userEvent.setup();
    const send = async () => {
      await waitFor(() => expect(submit()).toBeEnabled());
      await user.click(submit());
      await screen.findByText('Ready to Submit?');
      const box = screen.getAllByRole<HTMLInputElement>('checkbox').pop()!;
      if (!box.checked) await user.click(box);
      await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));
    };
    await send();
    await screen.findByText(/prints in black only, so we changed/, undefined, { timeout: 8000 });
    await settle();
    expect(backend.callsTo('editor/render')).toHaveLength(0);
    renderCanvas.mockImplementation(draw);
    await send();
    await waitFor(() => expect(backend.callsTo('editor/render')).toHaveLength(1), { timeout: 10000 });
    expect(textColours()).toEqual(['#000000']);
  });
});

it.each([
  ['an unticked photo layout', LAYOUT_4X6 as Record<string, unknown>],
  ['an unticked vector layout', { ...LAYOUT_4X6, vectorOutput: true } as Record<string, unknown>],
])('%s stays on the page', async (_what, layout) => {
  backend.layout = layout;
  renderEditor();
  await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
  await settle();
  expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
  expect(screen.queryByText('Add your design')).toBeNull();
});

it('a template is chosen first, then the canvas editor opens', async () => {
  setEditorUrl('embed', ORDER_ID, { template_flow: '1' });
  backend.templates = [{ id: 't1', displayName: 'Gold', layout: LAYOUT_NAME, decoration: { surfaces: {} } }];
  renderEditor();
  const [blank] = await screen.findAllByRole('button', { name: /start blank/i });
  await settle();
  expect(screen.queryByLabelText('Upload your image')).toBeNull();
  await userEvent.setup().click(blank);
  await waitFor(() => expect(screen.getByLabelText('Upload your image')).toBeInTheDocument());
});

// ── Two sides, moving between them inside the canvas editor ────────────────
const FRONT_BACK = {
  name: LAYOUT_NAME, displayName: 'Card', type: 'product',
  surfaces: ['front', 'back'].map(key => ({
    key, label: key === 'front' ? 'Front' : 'Back', canvas: LAYOUT_4X6.canvas, frames: LAYOUT_4X6.frames,
  })),
} as unknown as Record<string, unknown>;

it('warns before unsaved changes are lost, and an empty side opens empty and keeps what is put on it', async () => {
  backend.layout = FRONT_BACK;
  renderEditor();
  await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).toBeTruthy());
  const user = userEvent.setup();
  await user.upload(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, [makePhoto('front.jpg')]);
  await user.click(await screen.findByRole('button', { name: 'Edit Front' }));
  await editor();

  await user.click(await screen.findByRole('button', { name: 'Remove image' }));
  await user.click(screen.getByRole('button', { name: 'Next side' }));
  const warning = await screen.findByRole('alertdialog', { name: 'Your changes are not saved' });
  await user.click(within(warning).getByRole('button', { name: 'Stay here' }));
  expect(screen.getByRole('button', { name: 'Next side' })).toBeEnabled(); // still on Front
  await user.click(screen.getByRole('button', { name: 'Next side' }));
  await user.click(await screen.findByRole('button', { name: 'Lose changes' }));

  await waitFor(() => expect(screen.getByRole('button', { name: 'Next side' })).toBeDisabled()); // on Back
  await user.upload(mainInput(), makePhoto('back.jpg'));
  await screen.findByRole('button', { name: 'Remove image' });
  await saveChanges(user);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Back' })).toBeInTheDocument());
  await waitFor(() => expect(JSON.stringify(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').at(-1)?.body ?? '')).toContain('back.jpg'), { timeout: 10000 });
  const surfaces = (backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').at(-1)?.body as {
    editor_state: { surfaces: Array<{ key: string; canvases: CanvasItem[] }> };
  }).editor_state.surfaces;
  // Front kept its photo: the removal was never saved.
  expect(surfaces.map(s => [s.key, s.canvases[0]?.frames[0]?.fileName])).toEqual([['front', 'front.jpg'], ['back', 'back.jpg']]);
});

type Saved = { surfaces: Array<{ key: string; canvases: CanvasItem[] }> };
const lastSave = () => (backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').at(-1)?.body as { editor_state: Saved } | undefined)?.editor_state;
const GOLD = { id: 't1', displayName: 'Gold', layout: LAYOUT_NAME, decoration: { surfaces: {} } };
const TEXT = { id: 't', type: 'text', text: 'Hi', x: 50, y: 50, fontSize: 40, color: '#000000', fontFamily: 'Inter', rotation: 0 };

/** Every call whose address holds this takes `ms` longer. */
function slow(part: string, ms: number) {
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes(part)) await new Promise(resolve => setTimeout(resolve, ms));
    return backend.fetch(url as never, init as never);
  }) as unknown as typeof fetch;
}

/** The embedding page: what it was sent, and its answer to a restore request. */
function embeddingPage(photos: unknown[]) {
  const posted: Array<{ type?: string; status?: string }> = [];
  const parent = {
    postMessage(message: { type?: string; orderId?: string }, origin: string) {
      posted.push(message);
      if (message.type !== 'pe:restore_request') return;
      const data = { type: 'pe:restore_data', orderId: message.orderId, schema_version: 1, editor_state: null, photos };
      setTimeout(() => act(() => { window.dispatchEvent(new MessageEvent('message', { data, source: parent as never, origin })); }), 20);
    },
  };
  Object.defineProperty(window, 'parent', { configurable: true, get: () => parent });
  return posted;
}

describe('an earlier order comes back', () => {
  it.each([
    ['nothing saved yet', null],
    ['a blank card saved while the page was slow to answer', saved({})],
  ])('its photos are placed on the page, not lost to a blank card (%s)', async (_what, state) => {
    if (state) backend.savedEditorState = state;
    setEditorUrl('embed', ORDER_ID, { restore_order_id: 'OLD' });
    slow('from-url', 400);
    const posted = embeddingPage([{ name: 'a.jpg', url: 'https://files.example.com/a.jpg' }]);
    renderEditor();
    await waitFor(() => expect(posted.find(m => m.type === 'pe:restore_result')).toMatchObject({ status: 'restored' }), { timeout: 8000 });
    await waitFor(() => expect(submit()).toBeEnabled());
    await settle();
    expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
  });
});

it('an earlier order with more photos than the design takes: the question which to keep is not covered by the editor', async () => {
  setEditorUrl('embed', ORDER_ID, { restore_order_id: 'OLD' });
  slow('from-url', 100);
  embeddingPage(['a', 'b', 'c'].map(n => ({ name: `${n}.jpg`, url: `https://files.example.com/${n}.jpg` })));
  renderEditor();
  const keep = await screen.findByRole('button', { name: /keep first/i }, { timeout: 8000 });
  await settle();
  expect(screen.queryByRole('dialog', { name: 'Canvas editor' })).toBeNull();
  await userEvent.setup().click(keep);
  await waitFor(() => expect(submit()).toBeEnabled());
  expect(screen.getAllByRole('button', { name: /^Edit canvas/ })).toHaveLength(1);
});

it('an image added to one print area leaves the other waiting for its photo', async () => {
  backend.layout = { ...ONE_DESIGN, frames: [{ id: 'a', x: 0, y: 0, width: 1, height: 0.5 }, { id: 'b', x: 0, y: 0.5, width: 1, height: 0.5 }] };
  const state = saved({}, [TEXT]);
  state.surfaces[0].canvases[0].frames.push({ ...state.surfaces[0].canvases[0].frames[0], id: 1, fileId: 'gone', fileName: 'gone.jpg' } as never);
  backend.savedEditorState = state;
  renderEditor();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^Edit canvas/ }));
  await editor();
  await user.upload(mainInput(), makePhoto('new.jpg'));
  await screen.findByRole('button', { name: 'Replace image' });
  await saveChanges(user);
  await waitFor(() => expect(JSON.stringify(lastSave() ?? '')).toContain('new.jpg'), { timeout: 10000 });
  const [card] = lastSave()!.surfaces[0].canvases;
  expect([card.frames.map(f => f.fileName), card.overlays.length]).toEqual([['new.jpg', 'gone.jpg'], 1]);
});

describe('on the dashboard, with templates', () => {
  beforeEach(() => {
    setEditorUrl('dashboard');
    mockSession = { data: { user: { id: 'u', name: 'x' }, accessToken: 'x', registration_status: 'ACTIVE' }, status: 'authenticated' };
    backend.templates = [GOLD];
  });

  it('removing the photo of a saved design leaves the empty card to start again from', async () => {
    backend.savedEditorState = saved({ fileId: 'f1', fileName: 'mine.jpg' });
    renderEditor();
    const user = userEvent.setup();
    await user.click(await screen.findByTitle('Remove Photo'));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Add your design')).toBeInTheDocument();
  });

  it('a vector layout whose templates load late still offers them, then opens the editor', async () => {
    backend.layout = { ...ONE_DESIGN, vectorOutput: true };
    slow('templates', 300);
    renderEditor();
    const [blank] = await screen.findAllByRole('button', { name: /start blank/i });
    await userEvent.setup().click(blank);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a template' })).toBeNull());
    await editor();
  });
});

it('a chosen template’s decoration is not the customer’s work: the editor still opens, and the card is still untouched', async () => {
  setEditorUrl('embed', ORDER_ID, { template_flow: '1' });
  backend.templates = [{ ...GOLD, decoration: { surfaces: { default: { bgColor: '#ffeecc', overlays: [TEXT] } } } }];
  renderEditor();
  await userEvent.setup().click(await screen.findByRole('button', { name: /Gold/ }));
  await editor();
  await waitFor(() => expect(screen.getByLabelText('Upload your image')).toBeInTheDocument());
  await userEvent.setup().click(screen.getByRole('button', { name: 'Close editor' }));
  expect(await screen.findByText('Add your design')).toBeInTheDocument();
});

it('a design with text and no main image says what is missing', async () => {
  backend.savedEditorState = saved({}, [TEXT]);
  renderEditor();
  expect(await screen.findByText(/^Add your image to continue/)).toBeInTheDocument();
  expect(submit()).toBeDisabled();
});

describe('a product of two sides', () => {
  const openBack = async (user: ReturnType<typeof userEvent.setup>) => {
    backend.layout = FRONT_BACK;
    renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).toBeTruthy());
    await user.upload(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, [makePhoto('front.jpg')]);
    await user.click(await screen.findByRole('button', { name: 'Edit Front' }));
    await editor();
    await user.click(screen.getByRole('button', { name: 'Next side' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next side' })).toBeDisabled());
  };

  it('an empty side only looked at stays empty; a colour alone on it is kept', async () => {
    const user = userEvent.setup();
    await openBack(user);
    await saveChanges(user);
    await waitFor(() => expect(JSON.stringify(lastSave() ?? '')).toContain('front.jpg'), { timeout: 10000 });
    expect(lastSave()!.surfaces[1].canvases).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Edit Front' }));
    await editor();
    await user.click(screen.getByRole('button', { name: 'Next side' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next side' })).toBeDisabled());
    await user.click(screen.getByRole('button', { name: /^BG/ }));
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="color"]')!, { target: { value: '#ff0000' } });
    await new Promise(resolve => setTimeout(resolve, 300));
    await saveChanges(user);
    await waitFor(() => expect(JSON.stringify(lastSave()!.surfaces[1])).toContain('#ff0000'), { timeout: 10000 });
  });

  it('a side whose image was removed asks for a photo again', async () => {
    const user = userEvent.setup();
    await openBack(user);
    await user.upload(mainInput(), makePhoto('back.jpg'));
    await screen.findByRole('button', { name: 'Remove image' });
    await saveChanges(user);
    await user.click(await screen.findByRole('button', { name: 'Edit Back' }));
    await editor();
    await user.click(await screen.findByRole('button', { name: 'Remove image' }));
    await saveChanges(user);
    expect(await screen.findByRole('button', { name: 'Add a photo to Back' })).toBeInTheDocument();
  });

  it('a photo still being prepared: Save waits for it, and leaving the side asks first', async () => {
    const { isImageComplete } = jest.requireMock('@/lib/image-utils') as { isImageComplete: jest.Mock };
    let finish: (ok: boolean) => void = () => {};
    const user = userEvent.setup();
    await openBack(user);
    isImageComplete.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    await user.upload(mainInput(), makePhoto('back.jpg'));
    await screen.findByText('Preparing image…');
    expect(screen.getByRole('button', { name: /^save changes$/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous side' }));
    await user.click(await screen.findByRole('button', { name: 'Stay here' }));
    await act(async () => { finish(true); });
    await screen.findByRole('button', { name: 'Replace image' });
    expect(screen.getByRole('button', { name: /^save changes$/i })).toBeEnabled();
  });

  it('a side with only text on it still takes a photo added on the page, and keeps its text', async () => {
    const card = (frame: Record<string, unknown>, overlays: unknown[] = []) => saved(frame, overlays).surfaces[0].canvases;
    backend.layout = FRONT_BACK;
    backend.savedEditorState = { layoutName: LAYOUT_NAME, activeSurfaceKey: 'front', surfaces: [
      { key: 'front', globalFitMode: 'contain', canvases: [] },
      { key: 'back', globalFitMode: 'contain', canvases: card({}, [TEXT]) },
    ] };
    renderEditor();
    // Its picture is drawn on the way back, though it holds no photo.
    await waitFor(() => expect(within(screen.getByRole('button', { name: 'Edit Back' }).parentElement!).getByRole('img')).toBeInTheDocument());
    await userEvent.setup().upload(document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!, [makePhoto('one.jpg'), makePhoto('two.jpg')]);
    await waitFor(() => expect(JSON.stringify(lastSave() ?? '')).toContain('two.jpg'), { timeout: 10000 });
    const back = lastSave()!.surfaces[1].canvases[0];
    expect([back.frames[0].fileName, back.overlays]).toEqual(['two.jpg', [expect.objectContaining({ text: 'Hi' })]]);
  });
});

it('the close button asks before unsaved changes are lost', async () => {
  renderEditor();
  await editor();
  const user = userEvent.setup();
  await user.upload(mainInput(), makePhoto('logo.jpg'));
  await screen.findByRole('button', { name: 'Replace image' });
  await user.click(screen.getByRole('button', { name: 'Close editor' }));
  await user.click(await screen.findByRole('button', { name: 'Stay here' }));
  expect(screen.getByRole('button', { name: 'Replace image' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Close editor' }));
  await user.click(await screen.findByRole('button', { name: 'Lose changes' }));
  expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
  expect(screen.getByText('Add your design')).toBeInTheDocument();
});

describe('the browser Back while the canvas editor is open', () => {
  const pressBack = () => act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
  let pushState: jest.SpyInstance;
  let back: jest.SpyInstance;
  beforeEach(() => {
    pushState = jest.spyOn(window.history, 'pushState');
    back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
  });
  afterEach(() => { pushState.mockRestore(); back.mockRestore(); });

  const onDashboard = () => {
    mockSession = { data: { user: { id: 'E1', name: 'Ed' }, is_staff: false, is_ops_team: false }, status: 'authenticated' };
    setEditorUrl('dashboard', ORDER_ID);
  };

  it('dashboard: closes the editor and stays on the layout page', async () => {
    onDashboard();
    renderEditor();
    await editor();
    expect(pushState).toHaveBeenCalledTimes(1);
    await pressBack();
    expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
    expect(screen.getByText('Add your design')).toBeInTheDocument();
    expect(back).not.toHaveBeenCalled();
  });

  it('dashboard: asks before unsaved changes are lost, and a button that closes takes the step off again', async () => {
    onDashboard();
    renderEditor();
    await editor();
    const user = userEvent.setup();
    await user.upload(mainInput(), makePhoto('logo.jpg'));
    await screen.findByRole('button', { name: 'Replace image' });
    await pressBack();
    await user.click(await screen.findByRole('button', { name: 'Stay here' }));
    expect(screen.getByRole('button', { name: 'Replace image' })).toBeInTheDocument();
    expect(pushState).toHaveBeenCalledTimes(2);
    await pressBack();
    await user.click(await screen.findByRole('button', { name: 'Lose changes' }));
    expect(screen.queryByRole('dialog', { name: /editor/i })).toBeNull();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("embed: the storefront's history is left alone", async () => {
    renderEditor();
    await editor();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close editor' }));
    expect(pushState).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });
});
