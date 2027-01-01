/**
 * The whole editor page on a product of separate sides (a front and a back, a
 * set of magnets) right after a saved design has come back. Only the side that
 * was open is drawn on a restore; every other side's card was there, with its
 * photo, but showed the blank placeholder instead of its picture until
 * something redrew it (opening it, a quick action, a swap): the autosave strips
 * every card's preview and the restore redrew only the open side's (found
 * 2026-12-05). FakeBackend plays our server; the device's photo store is
 * stubbed to hold whichever photos a case says it kept. The thumbnail renderer
 * is stubbed to answer a picture named after the photo it was asked to draw.
 * Same stubs as the swap-sides suite; timers are real.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FakeBackend, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';
import { renderCanvas } from '@/app/editor/layout/[name]/fabric-renderer';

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
// A thumbnail is a picture named after the first photo on the card, the width
// of the canvas it was asked to draw on and the card's blur setting, so a case
// can tell which side was drawn with which side's own geometry and which state
// of the card a picture shows. A case can hold back the next drawing of a photo.
let mockHold = new Map<string, Promise<void>>();
// Photos whose picture finishes right after the next commit of the page.
const mockAfterCommit = new Set<string>();
jest.mock('@/app/editor/layout/[name]/fabric-renderer', () => ({
  renderCanvas: jest.fn(async (card: { frames: Array<{ fileName?: string; fillStyle?: string }> }, layout: { canvas?: { width: number } }) => {
    const name = card.frames[0]?.fileName ?? 'none';
    const held = mockHold.get(name);
    mockHold.delete(name);
    await held;
    if (mockAfterCommit.delete(name)) await new Promise<void>(r => { mockOnCommit = r; });
    return `data:image/png;base64,${btoa(`${name}@${layout.canvas?.width}:${card.frames[0]?.fillStyle ?? 'off'}`)}`;
  }),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));
jest.mock('@/app/editor/layout/[name]/CanvasEditorModal', () => ({ CanvasEditorModal: () => null }));
// Always mounted, so its layout effect runs in every commit of the page: a case
// can ask to be told about the next commit, and that commit to take a while, as
// a big page does in a browser (React then lets the browser paint before it runs
// the commit's own effects, which is when a picture drawn meanwhile arrives).
let mockOnCommit: (() => void) | null = null;
jest.mock('@/components/GoogleFontLinks', () => {
  const { useLayoutEffect } = jest.requireActual('react');
  return {
    ...jest.requireActual('@/components/GoogleFontLinks'),
    GoogleFontLinks: () => {
      useLayoutEffect(() => {
        const signal = mockOnCommit;
        mockOnCommit = null;
        if (signal) {
          signal();
          const until = performance.now() + 12;
          while (performance.now() < until) { /* a slow commit */ }
        }
      });
      return null;
    },
  };
});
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

const ORDER_ID = 'SIDE-PREVIEWS-1';
const square = { width: 1500, height: 1500, widthMm: 127, heightMm: 127, dpi: 300 };
const wide = { width: 1200, height: 900, widthMm: 101.6, heightMm: 76.2, dpi: 300 };
const tall = { width: 900, height: 1200, widthMm: 76.2, heightMm: 101.6, dpi: 300 };
const side = (key: string, label: string, canvas = square) => ({
  key, label, canvas, frames: [{ id: `f-${key}`, x: 0, y: 0, width: 1, height: 1 }],
});
const sidesLayout = (...sides: Array<[string, string] | [string, string, typeof square]>) => ({
  name: LAYOUT_NAME, displayName: 'Sides', type: 'product', surfaces: sides.map(([k, l, c]) => side(k, l, c)),
});

let backend: FakeBackend;

const frame = (fileId: string, fileName: string) => ({
  id: 0, originalFile: null, fileId, fileName, fileSize: 4_000_000,
  offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur',
});
// The autosave strips every card's preview, so a saved card carries none.
const card = (fileId: string, fileName: string) => ({
  id: 0, frames: [frame(fileId, fileName)], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
});
const sideDesign = (key: string, canvases: unknown[]) => ({ key, globalFitMode: 'cover', canvases });
const design = (activeSurfaceKey: string, surfaces: unknown[]) => ({
  layoutName: LAYOUT_NAME, activeSurfaceKey, template: null, surfaces,
});

const sideCard = (label: string) => screen.getByRole('button', { name: new RegExp(`^(Edit|Add a photo to) ${label}$`) }).parentElement!;
const sideColumn = (label: string) => sideCard(label).closest('div.shrink-0') as HTMLElement;
const hasCard = (label: string) => screen.queryByRole('button', { name: `Edit ${label}` }) !== null;
/** What the side's card shows: the picture's name, or null while it is the blank placeholder. */
const pictureOf = (label: string): string | null => {
  const img = within(sideCard(label)).queryByRole('img');
  const src = img?.getAttribute('src');
  return src ? atob(src.replace('data:image/png;base64,', '')) : null;
};

async function restored(labelsOnScreen: string[]) {
  renderEditor();
  await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
  await waitFor(() => labelsOnScreen.forEach(l => expect(hasCard(l)).toBe(true)));
}

/** The pictures are there, and still there once the page has settled: a later step of the restore can wipe them. */
async function showsAndKeeps(expected: Record<string, string>) {
  const labels = Object.keys(expected);
  const shown = () => Object.fromEntries(labels.map(l => [l, pictureOf(l)]));
  await waitFor(() => expect(shown()).toEqual(expected));
  await new Promise(r => setTimeout(r, 800));
  expect(shown()).toEqual(expected);
}

beforeEach(() => {
  backend = new FakeBackend();
  backend.editorInit = { order_id: ORDER_ID };
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  mockKept = new Map();
  mockHold = new Map();
  mockAfterCommit.clear();
  mockOnCommit = null;
  localStorage.clear();
  setEditorUrl('embed', ORDER_ID);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('editor page — a restored front and back product', () => {
  beforeEach(() => {
    backend.layout = sidesLayout(['front', 'Front'], ['back', 'Back']) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
  });

  it('shows the picture of the side that is not open, not the blank placeholder', async () => {
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);

    await waitFor(() => expect([pictureOf('Front'), pictureOf('Back')]).toEqual(['a.jpg@1500:blur', 'b.jpg@1500:blur']));
  });

  it('and the other way round when the back was the open side', async () => {
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);

    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });
  });

  // A real browser draws a card after a few frames, not at once, so the open
  // side's picture arrives after the page has already switched to that side.
  // The same cards must still be the ones on the page then.
  it('and when the open side\'s picture is drawn late, it still lands and stays', async () => {
    let release!: () => void;
    mockHold.set('b.jpg', new Promise<void>(r => { release = r; }));
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(pictureOf('Front')).toBe('a.jpg@1500:blur'));
    expect(pictureOf('Back')).toBeNull();
    await new Promise(r => setTimeout(r, 500));

    release();
    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });
  });

  // The page puts the open side's cards on screen, and a moment later (after the
  // browser has painted, in a real one) runs its effects, among them the one that
  // loads the stored copy of that side. A picture that finishes drawing in between
  // was written to the cards the page held then, and the effect, still holding the
  // cards from before it, wrote those back over it.
  it('and when the open side\'s picture finishes just after the page was updated, before its effects have run, it stays', async () => {
    mockAfterCommit.add('b.jpg');
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);

    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });
  });

  it('and Save and continue works after a reload that opens on the back', async () => {
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save and continue' })).toBeEnabled());
  });

  it('and the customer can still switch sides after such a reload, each side keeping its own picture', async () => {
    backend.savedEditorState = design('back', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });

    const user = userEvent.setup();
    await user.click(sideCard('Front'));
    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });
    await user.click(sideCard('Back'));
    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });
  });

  it('a side with two cards draws the one that has a photo here and never draws the one that has none', async () => {
    (renderCanvas as jest.Mock).mockClear();
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg'), card('f-x', 'x.jpg')]),
    ]);
    await restored(['Front', 'Back']);

    await showsAndKeeps({ Front: 'a.jpg@1500:blur', Back: 'b.jpg@1500:blur' });
    const drawn = (renderCanvas as jest.Mock).mock.calls.map(([c]) => c.frames[0]?.fileName);
    expect(drawn).toContain('b.jpg');
    expect(drawn).not.toContain('x.jpg');
  });

  it('a side with a card but no photo on this device keeps no picture, and says why', async () => {
    mockKept = new Map([['f-a', makePhoto('a.jpg')]]);
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);

    await waitFor(() => expect(pictureOf('Front')).toBe('a.jpg@1500:blur'));
    expect(within(sideColumn('Back')).getByRole('button', { name: /Photo not on this device/ })).toBeInTheDocument();
    expect(pictureOf('Back')).toBeNull();
  });

  it('a card changed while its picture was being drawn keeps the change', async () => {
    let release!: () => void;
    mockHold.set('b.jpg', new Promise<void>(r => { release = r; }));
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(pictureOf('Front')).toBe('a.jpg@1500:blur'));
    expect(pictureOf('Back')).toBeNull();

    // The customer turns the back's blur off while the first picture is still being drawn.
    const user = userEvent.setup();
    await user.click(within(sideColumn('Back')).getByRole('button', { name: 'Blur effect' }));
    await waitFor(() => expect(pictureOf('Back')).toBe('b.jpg@1500:off'));

    release();
    await new Promise(r => setTimeout(r, 300));
    // The late picture shows the card as it was restored; it must not replace the changed one.
    expect(pictureOf('Back')).toBe('b.jpg@1500:off');
  });

  it('a card taken away while its picture was being drawn does not come back', async () => {
    let release!: () => void;
    mockHold.set('b.jpg', new Promise<void>(r => { release = r; }));
    backend.savedEditorState = design('front', [
      sideDesign('front', [card('f-a', 'a.jpg')]),
      sideDesign('back', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Front', 'Back']);
    await waitFor(() => expect(pictureOf('Front')).toBe('a.jpg@1500:blur'));
    expect(pictureOf('Back')).toBeNull();

    // The customer removes the back's photo while its picture is still being drawn.
    const user = userEvent.setup();
    await user.click(within(sideColumn('Back')).getByTitle('Remove Photo'));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add a photo to Back' })).toBeInTheDocument());

    release();
    await new Promise(r => setTimeout(r, 300));
    expect(screen.getByRole('button', { name: 'Add a photo to Back' })).toBeInTheDocument();
    expect(hasCard('Back')).toBe(false);
  });
});

describe('editor page — a restored set of sides', () => {
  it('every side that is not open shows its own picture', async () => {
    backend.layout = sidesLayout(['one', 'One'], ['two', 'Two'], ['three', 'Three']) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-1', makePhoto('1.jpg')], ['f-2', makePhoto('2.jpg')], ['f-3', makePhoto('3.jpg')]]);
    backend.savedEditorState = design('two', [
      sideDesign('one', [card('f-1', '1.jpg')]),
      sideDesign('two', [card('f-2', '2.jpg')]),
      sideDesign('three', [card('f-3', '3.jpg')]),
    ]);
    await restored(['One', 'Two', 'Three']);

    await waitFor(() => expect([pictureOf('One'), pictureOf('Two'), pictureOf('Three')]).toEqual(['1.jpg@1500:blur', '2.jpg@1500:blur', '3.jpg@1500:blur']));
  });

  it('each side is drawn on its own canvas, not the open side\'s', async () => {
    backend.layout = sidesLayout(['square', 'Square', square], ['wide', 'Wide', wide]) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    backend.savedEditorState = design('square', [
      sideDesign('square', [card('f-a', 'a.jpg')]),
      sideDesign('wide', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Square', 'Wide']);

    await waitFor(() => expect(pictureOf('Wide')).toBe('b.jpg@1200:blur'));
  });

  // The page's layout is built from the first side and follows the open side
  // only after the restore has put the open side's key in place, so the open
  // side was drawn with the first side's canvas when it was not the first.
  it('the open side is drawn on its own canvas when it is not the first side', async () => {
    backend.layout = sidesLayout(['square', 'Square', square], ['wide', 'Wide', wide]) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    backend.savedEditorState = design('wide', [
      sideDesign('square', [card('f-a', 'a.jpg')]),
      sideDesign('wide', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Square', 'Wide']);

    await showsAndKeeps({ Square: 'a.jpg@1500:blur', Wide: 'b.jpg@1200:blur' });
  });

  it('every side of three different shapes is drawn on its own canvas, the middle one open', async () => {
    backend.layout = sidesLayout(['square', 'Square', square], ['wide', 'Wide', wide], ['tall', 'Tall', tall]) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')], ['f-c', makePhoto('c.jpg')]]);
    backend.savedEditorState = design('wide', [
      sideDesign('square', [card('f-a', 'a.jpg')]),
      sideDesign('wide', [card('f-b', 'b.jpg')]),
      sideDesign('tall', [card('f-c', 'c.jpg')]),
    ]);
    await restored(['Square', 'Wide', 'Tall']);

    await showsAndKeeps({ Square: 'a.jpg@1500:blur', Wide: 'b.jpg@1200:blur', Tall: 'c.jpg@900:blur' });
  });

  it('an open side that no longer exists in the layout leaves the page on its first side', async () => {
    backend.layout = sidesLayout(['square', 'Square', square], ['wide', 'Wide', wide]) as unknown as Record<string, unknown>;
    mockKept = new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]]);
    backend.savedEditorState = design('gone', [
      sideDesign('square', [card('f-a', 'a.jpg')]),
      sideDesign('wide', [card('f-b', 'b.jpg')]),
    ]);
    await restored(['Square', 'Wide']);

    await showsAndKeeps({ Square: 'a.jpg@1500:blur', Wide: 'b.jpg@1200:blur' });
  });
});
