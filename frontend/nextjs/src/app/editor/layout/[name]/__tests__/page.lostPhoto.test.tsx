/**
 * The whole editor page when a saved design comes back and this device does
 * not hold one of its photos: the card is on screen, waiting ("Photo not on
 * this device — tap to add"), and the customer acts on the cards. Whatever
 * they do to one card must leave the others, and that card's own text, as
 * they were (card-photos.ts). FakeBackend plays our server; the device's
 * photo store is stubbed to hold whichever photos a case says it kept. Same
 * stubs as the characterization suite; timers are real.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FakeBackend, LAYOUT_4X6, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';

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

const ORDER_ID = 'LOST-ORDER-1';

type SavedFrame = { fileId?: string; fileName?: string };
type SavedDesign = { surfaces: Array<{ canvases: Array<{ frames: SavedFrame[]; overlays: unknown[] }> }> };

let backend: FakeBackend;
const puts = () => backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').map(c => (c.body as { editor_state: SavedDesign }).editor_state);
// The card is the box around its own "Edit canvas N" button.
const cards = () => screen.queryAllByRole('button', { name: /^Edit canvas \d+/ }).map(b => b.parentElement!);
const badges = () => screen.queryAllByRole('button', { name: /Photo not on this device/ });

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

    // The page counts one photo of the two ordered, and the card holds it.
    await waitFor(() => expect(badges()).toHaveLength(0), { timeout: 5000 });
    expect(cards()).toHaveLength(1);
    expect(screen.getByText('Add Files (1/2)')).toBeInTheDocument();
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

describe('editor page — the other things a customer does to a design with a waiting card', () => {
  const text = (id: string) => ({ id, type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' });
  /** Three cards; the middle one's photo is not on this device. Text on the second and third. */
  const middleMissing = () => {
    mockKept = new Map([['f-1', makePhoto('a.jpg')], ['f-3', makePhoto('c.jpg')]]);
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg'), card(1, 'f-2', 'b.jpg', [text('o-2')]), card(2, 'f-3', 'c.jpg', [text('o-3')])]);
  };
  const savedCards = () => (puts().pop()?.surfaces[0].canvases ?? []).map(c => [c.frames[0]?.fileName ?? null, c.overlays.length]);
  const remove = async (index: number) => {
    const user = userEvent.setup();
    await user.click(screen.getAllByTitle('Remove Photo')[index]);
    const confirm = await screen.findByRole('alertdialog', { name: 'Remove image?' });
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }));
  };

  it('removing the waiting card leaves the other two and their photos', async () => {
    middleMissing();
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await remove(1);

    await waitFor(() => expect(savedCards()).toEqual([['a.jpg', 0], ['c.jpg', 1]]), { timeout: 8000 });
    expect(cards()).toHaveLength(2);
    expect(badges()).toHaveLength(0);
  });

  it('removing another card leaves the waiting card waiting, with its text', async () => {
    middleMissing();
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await remove(2);

    await waitFor(() => expect(savedCards()).toEqual([['a.jpg', 0], ['b.jpg', 1]]), { timeout: 8000 });
    expect(cards()).toHaveLength(2);
    expect(badges()).toHaveLength(1);
  });

  it('swapping two cards moves each whole and leaves the waiting card where it is', async () => {
    middleMissing();
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    const user = userEvent.setup();
    await user.click(screen.getAllByTitle('Swap Photo')[0]);
    await screen.findByText('Tap another photo to swap');
    await user.click(cards()[2]);

    await waitFor(() => expect(savedCards()).toEqual([['c.jpg', 1], ['b.jpg', 1], ['a.jpg', 0]]), { timeout: 8000 });
    expect(cards()).toHaveLength(3);
    expect(badges()).toHaveLength(1);
  });

  it('with every photo missing, Add Photos works at the first try', async () => {
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg')]);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    const add = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
    await userEvent.setup().upload(add, [makePhoto('new.jpg')]);

    await waitFor(() => expect(savedCards()).toEqual([['new.jpg', 0]]), { timeout: 8000 });
    expect(badges()).toHaveLength(0);
  });

  const addPhotos = async (...names: string[]) => {
    const add = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
    await userEvent.setup().upload(add, names.map(makePhoto));
  };
  /** Two print areas a card; `null` is an area with no photo. */
  const twoAreas = (cardsPhotos: Array<Array<[string, string] | null>>, kept: string[]) => {
    backend.layout = { ...LAYOUT_4X6, frames: [{ id: 'top', x: 0, y: 0, width: 1, height: 0.5 }, { id: 'bottom', x: 0, y: 0.5, width: 1, height: 0.5 }] };
    mockKept = new Map(cardsPhotos.flat().flatMap(ph => (ph && kept.includes(ph[0]) ? [[ph[0], makePhoto(ph[1])] as const] : [])));
    backend.savedEditorState = design(cardsPhotos.map((photos, c) => ({
      ...card(c, '', '', [text(`o-${c}`)]),
      frames: photos.map((ph, i) => (ph ? { ...frame(...ph), id: i, scale: 1.3 } : { ...frame('', ''), id: i, fileId: undefined, fileName: undefined, fileSize: undefined })),
    })));
  };
  const savedAreas = () => (puts().pop()?.surfaces[0].canvases ?? []).map(c => [...c.frames.map(f => f.fileName ?? null), c.overlays.length]);

  it('Add Photos fills the waiting card, keeps its text, and leaves the other cards alone', async () => {
    middleMissing();
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('new.jpg');

    await waitFor(() => expect(savedCards()).toEqual([['a.jpg', 0], ['new.jpg', 1], ['c.jpg', 1]]), { timeout: 8000 });
    expect(badges()).toHaveLength(0);
  });

  it('Add Photos with more photos than waiting cards starts new cards for the rest', async () => {
    middleMissing();
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('new.jpg', 'extra.jpg');

    await waitFor(() => expect(savedCards()).toEqual([['a.jpg', 0], ['new.jpg', 1], ['c.jpg', 1], ['extra.jpg', 0]]), { timeout: 8000 });
  });

  it('a card that has one of its photos goes on waiting for the other: Add Photos starts a new card', async () => {
    twoAreas([[['f-1', 'a.jpg'], ['f-2', 'lost.jpg']]], ['f-1']);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('new.jpg');

    await waitFor(() => expect(savedAreas()).toEqual([['a.jpg', 'lost.jpg', 1], ['new.jpg', 'new.jpg', 0]]), { timeout: 8000 });
    expect(badges()).toHaveLength(1);
  });

  it('a one-design product has no second card: the photo is not added and the page says why', async () => {
    twoAreas([[['f-1', 'a.jpg'], ['f-2', 'lost.jpg']]], ['f-1']);
    backend.layout = { ...backend.layout, singleDesign: true };
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('new.jpg');

    expect(await screen.findByText(/1 photo wasn't added/)).toBeInTheDocument();
    expect(cards()).toHaveLength(1);
    expect(badges()).toHaveLength(1);
  });

  it('a photo in the second print area stays there; the new one takes the empty first', async () => {
    twoAreas([[null, ['f-1', 'a.jpg']]], ['f-1']);
    renderEditor();
    await waitFor(() => expect(cards()).toHaveLength(1));
    await screen.findByText(/Add Files \(1/);

    await addPhotos('new.jpg');

    await waitFor(() => expect(savedAreas()).toEqual([['new.jpg', 'a.jpg', 1]]), { timeout: 8000 });
    expect(puts().pop()!.surfaces[0].canvases[0].frames[1]).toMatchObject({ scale: 1.3 });
  });

  it('counts a photo still waited for: a full order takes no extra photo', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 1 };
    twoAreas([[['f-1', 'a.jpg'], ['f-2', 'lost.jpg']]], ['f-1']);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('new.jpg');

    expect(await screen.findByText(/1 photo wasn't added/)).toBeInTheDocument();
    expect(cards()).toHaveLength(1);
  });

  it('an automatic repeat does not count as a photo: the last photo of the order takes its place', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 2 };
    twoAreas([[['f-1', 'l1.jpg'], ['f-2', 'l2.jpg']]], []);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('n.jpg', 'm.jpg', 'o.jpg');
    await waitFor(() => expect(savedAreas()).toEqual([['n.jpg', 'm.jpg', 1], ['o.jpg', 'o.jpg', 0]]), { timeout: 8000 });
    await addPhotos('p.jpg');

    await waitFor(() => expect(savedAreas()).toEqual([['n.jpg', 'm.jpg', 1], ['o.jpg', 'p.jpg', 0]]), { timeout: 8000 });
  });

  it.each([
    ['from its badge', (name: string) => tapBadgeAndPick(0, name)],
    ['with Add Photos', (name: string) => addPhotos(name)],
  ])('a lost photo and its automatic repeat, added again %s, stay one photo of the order', async (_, add) => {
    backend.editorInit = { order_id: ORDER_ID, qty: 1 };
    twoAreas([[['f-1', 'a.jpg'], ['f-1', 'a.jpg']]], []);
    (backend.savedEditorState as ReturnType<typeof design> & { surfaces: Array<{ canvases: Array<{ frames: object[] }> }> })
      .surfaces[0].canvases[0].frames[1] = { ...frame('f-1', 'a.jpg'), id: 1, autoRepeat: true };
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await add('new.jpg');

    await waitFor(() => expect(savedAreas()).toEqual([['new.jpg', 'new.jpg', 1]]), { timeout: 8000 });
    expect(puts().pop()!.surfaces[0].canvases[0].frames.map(f => !!(f as { autoRepeat?: boolean }).autoRepeat)).toEqual([false, true]);
    // The count is on the button, or in the shortfall banner that stands in for it.
    expect(screen.getAllByText(/Add Files \(1\/2\)|1 of 2 images uploaded/).length).toBeGreaterThan(0);
    await addPhotos('second.jpg');
    await waitFor(() => expect(savedAreas()).toEqual([['new.jpg', 'second.jpg', 1]]), { timeout: 8000 });
  });

  it('a lost photo repeated on the last card holds one place in the order, not two', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 2 };
    twoAreas([[['f-1', 'lost.jpg'], ['f-2', 'b.jpg']], [['f-3', 'c.jpg'], ['f-1', 'lost.jpg']]], ['f-2', 'f-3']);
    (backend.savedEditorState as { surfaces: Array<{ canvases: Array<{ frames: Array<{ autoRepeat?: boolean }> }> }> })
      .surfaces[0].canvases[1].frames[1].autoRepeat = true;
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(2));

    await addPhotos('d.jpg');

    await waitFor(() => expect(savedAreas()).toEqual([['lost.jpg', 'b.jpg', 1], ['c.jpg', 'd.jpg', 1]]), { timeout: 8000 });
    expect(badges()).toHaveLength(1);
  });

  it('takes the place of a photo repeated from another card, and never makes more cards than were ordered', async () => {
    backend.editorInit = { order_id: ORDER_ID, qty: 3 };
    twoAreas([[['f-1', 'a.jpg'], ['f-2', 'lost.jpg']]], ['f-1']);
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(1));

    await addPhotos('n.jpg', 'm.jpg', 'o.jpg');
    await waitFor(() => expect(cards()).toHaveLength(3));
    await addPhotos('p.jpg');

    await waitFor(() => expect(savedAreas()).toEqual([['a.jpg', 'lost.jpg', 1], ['n.jpg', 'm.jpg', 0], ['o.jpg', 'p.jpg', 0]]), { timeout: 8000 });
    await addPhotos('q.jpg');
    expect(await screen.findByText(/1 photo wasn't added|More images than ordered/)).toBeInTheDocument();
    expect(cards()).toHaveLength(3);
  });

  it('a front and back product: the pick fills its own side, text kept, and the other side goes on waiting', async () => {
    const square = { width: 600, height: 600, widthMm: 50, heightMm: 50, dpi: 300 };
    backend.layout = {
      name: LAYOUT_NAME, displayName: 'Card', type: 'product',
      surfaces: [
        { key: 'front', label: 'Front', canvas: square, frames: [{ id: 'f', x: 0, y: 0, width: 1, height: 1 }] },
        { key: 'back', label: 'Back', canvas: square, frames: [{ id: 'b', x: 0, y: 0, width: 1, height: 1 }] },
      ],
    } as unknown as typeof backend.layout;
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'front', template: null,
      surfaces: [
        { key: 'front', globalFitMode: 'cover', canvases: [card(0, 'f-1', 'a.jpg', [text('o-1')])] },
        { key: 'back', globalFitMode: 'cover', canvases: [card(0, 'f-2', 'b.jpg', [text('o-2')])] },
      ],
    };
    const sides = () => (puts().pop()?.surfaces ?? []).map(sf => sf.canvases.map(c => [c.frames[0]?.fileName ?? null, c.overlays.length]));
    renderEditor();
    await waitFor(() => expect(badges()).toHaveLength(2));

    await tapBadgeAndPick(0, 'again.jpg');

    await waitFor(() => expect(sides()).toEqual([[['again.jpg', 1]], [['b.jpg', 1]]]), { timeout: 8000 });
    expect(badges()).toHaveLength(1);
  });
});

// Not about a missing photo at all: the same step wiped a card's text on any
// design, because the card was rebuilt for its new photo.
describe('editor page — Replace Photo on a card with text', () => {
  it('changes the photo and keeps the text, and leaves the other card alone', async () => {
    const text = (id: string) => ({ id, type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' });
    mockKept = new Map([['f-1', makePhoto('a.jpg')], ['f-2', makePhoto('b.jpg')]]);
    backend.savedEditorState = design([card(0, 'f-1', 'a.jpg', [text('o-1')]), card(1, 'f-2', 'b.jpg', [text('o-2')])]);
    renderEditor();
    await waitFor(() => expect(cards()).toHaveLength(2));
    expect(badges()).toHaveLength(0);

    const user = userEvent.setup();
    await user.click(screen.getAllByTitle('Replace Photo')[0]);
    await user.upload(replaceInput(), makePhoto('other.jpg'));

    const saved = await savedWith('other.jpg');
    expect(saved.surfaces[0].canvases.map(c => [c.frames[0]?.fileName, c.overlays.length])).toEqual([['other.jpg', 1], ['b.jpg', 1]]);
    expect(cards()).toHaveLength(2);
  });
});
