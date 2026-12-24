/**
 * The whole editor page on a layout with two print areas on one card: the
 * customer puts a photo and a text on the card, then picks a second photo with
 * Add Photos. The card must keep everything already on it (canvas-merge.ts).
 * Same stubs as the characterization suite; timers are real.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CanvasItem } from '../types';
import { FakeBackend, LAYOUT_4X6, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';

jest.setTimeout(30000);

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() };
const mockParams = { name: 'test_4x6' };
jest.mock('next/navigation', () => ({
  useParams: () => mockParams,
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
const mockSession = { data: null, status: 'unauthenticated' };
jest.mock('next-auth/react', () => ({
  useSession: () => mockSession,
  signOut: jest.fn(),
  SessionProvider: ({ children }: { children: unknown }) => children,
}));
jest.mock('@/app/editor/layout/[name]/fabric-renderer', () => ({
  renderCanvas: jest.fn(async () => 'data:image/png;base64,UFJFVklFVw=='),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));
// The canvas editor, reduced to what this test needs of it: Save changes with a
// text added, a background colour, and one print area turned (and emptied).
let mockEdit: (card: CanvasItem) => CanvasItem;
jest.mock('@/app/editor/layout/[name]/CanvasEditorModal', () => ({
  CanvasEditorModal: ({ activeCanvasIdx, setCanvases, onClose }: {
    activeCanvasIdx: number;
    setCanvases: (update: (cards: CanvasItem[]) => CanvasItem[]) => void;
    onClose: () => void;
  }) => (
    <button onClick={() => { setCanvases(cards => cards.map((c, i) => (i === activeCanvasIdx ? mockEdit(c) : c))); onClose(); }}>
      Save changes
    </button>
  ),
}));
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

let backend: FakeBackend;
const cards = () => screen.queryAllByRole('button', { name: /^Edit canvas \d+/ });
const savedCards = () => {
  const put = backend.callsTo('canvas-state/', 'PUT').pop()?.body as { editor_state: { surfaces: Array<{ canvases: CanvasItem[] }> } } | undefined;
  return put?.editor_state.surfaces[0].canvases ?? [];
};
async function addPhoto(...names: string[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;
  await userEvent.setup().upload(input, names.map(makePhoto));
}

const TEXT = { id: 'o-1', type: 'text', text: 'Happy Birthday', x: 50, y: 50, fontSize: 60, fontFamily: 'Inter', color: '#000000' } as unknown as CanvasItem['overlays'][number];
const decorated = (card: CanvasItem): CanvasItem => ({
  ...card, overlays: [TEXT], bgColor: '#112233',
  frames: card.frames.map((f, i) => (i === 0 ? { ...f, rotation: 90, offset: { x: 12, y: -8 }, scale: 1.4 } : f)),
});

beforeEach(() => {
  backend = new FakeBackend();
  backend.editorInit = { order_id: 'TWO-AREAS-1' };
  backend.layout = {
    ...LAYOUT_4X6,
    frames: [
      { id: 'top', x: 0, y: 0, width: 1, height: 0.5 },
      { id: 'bottom', x: 0, y: 0.5, width: 1, height: 0.5 },
    ],
  };
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  localStorage.clear();
  setEditorUrl('embed');
});

describe('editor page — a second photo on a card with two print areas', () => {
  it.each([
    ['photo 1 was repeated in the second print area', decorated],
    ['the second print area was empty', (card: CanvasItem): CanvasItem => {
      const [first, second] = decorated(card).frames;
      return { ...decorated(card), frames: [first, { ...second, originalFile: null, fileId: undefined, fileName: undefined, fileSize: undefined }] };
    }],
  ])('keeps the text, the colour and photo 1’s own edits when %s', async (_, edit) => {
    mockEdit = edit;
    const user = userEvent.setup();
    renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('one.jpg');
    await waitFor(() => expect(cards()).toHaveLength(1), { timeout: 5000 });
    await user.click(cards()[0]);
    await user.click(await screen.findByRole('button', { name: 'Save changes' }));

    await addPhoto('second.jpg');

    await waitFor(() => expect(savedCards()[0]?.frames.map(f => f.fileName)).toEqual(['one.jpg', 'second.jpg']), { timeout: 8000 });
    const [card] = savedCards();
    expect(card.overlays).toEqual([expect.objectContaining({ text: 'Happy Birthday' })]);
    expect(card.bgColor).toBe('#112233');
    expect(card.frames[0]).toMatchObject({ rotation: 90, offset: { x: 12, y: -8 }, scale: 1.4 });
    expect(cards()).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('editor page — a card is removed and the last card had repeated one of its photos', () => {
  it('keeps the last card’s text, colour and its own photo’s edits, and no photo of the removed card', async () => {
    mockEdit = decorated;
    const user = userEvent.setup();
    renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('a.jpg', 'b.jpg', 'c.jpg');
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 5000 });
    await user.click(cards()[1]);
    await user.click(await screen.findByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(savedCards()[1]?.overlays).toHaveLength(1), { timeout: 8000 });
    expect(savedCards()[1].frames.map(f => f.fileName)).toEqual(['c.jpg', 'a.jpg']);

    await user.click(screen.getAllByTitle('Remove Photo')[0]);
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Remove image?' })).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(savedCards().map(c => c.frames.map(f => f.fileName))).toEqual([['c.jpg', 'c.jpg']]), { timeout: 8000 });
    const [card] = savedCards();
    expect(card.overlays).toEqual([expect.objectContaining({ text: 'Happy Birthday' })]);
    expect(card.bgColor).toBe('#112233');
    expect(card.frames[0]).toMatchObject({ rotation: 90, offset: { x: 12, y: -8 }, scale: 1.4 });
  });
});

describe('editor page — a second pick is made while the first is still being checked', () => {
  it('both picks get a card, though the first ends its check while the cards are built for the second', async () => {
    const image = jest.requireMock('@/lib/image-utils') as { isImageComplete: jest.Mock; getImageMetadata: jest.Mock };
    renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('a.jpg', 'b.jpg');
    await waitFor(() => expect(savedCards()).toHaveLength(1), { timeout: 8000 });

    let checked: (complete: boolean) => void = () => {};
    image.isImageComplete.mockImplementationOnce(() => new Promise(resolve => { checked = resolve; }));
    await addPhoto('first.jpg');
    let read: (() => void) | undefined;
    const size = await image.getImageMetadata();
    image.getImageMetadata.mockImplementationOnce(() => new Promise(resolve => { read = () => resolve(size); }));
    await addPhoto('second.jpg');
    await waitFor(() => expect(read).toBeDefined());
    await act(async () => { checked(true); });
    await screen.findByText(/Add Files \(4/);
    await act(async () => { read!(); });

    await waitFor(() => expect(savedCards().map(c => c.frames.map(f => f.fileName)))
      .toEqual([['a.jpg', 'b.jpg'], ['second.jpg', 'first.jpg']]), { timeout: 8000 });
  });
});

// The ordered quantity counts sheets: two sheets of two print areas take four photos.
describe('editor page — the ordered quantity on a layout with two print areas', () => {
  beforeEach(() => { backend.editorInit = { order_id: 'TWO-AREAS-1', qty: 2 }; });

  it('takes a photo for every print area of every sheet ordered', async () => {
    renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('a.jpg', 'b.jpg', 'c.jpg');
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 5000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await addPhoto('d.jpg');

    await waitFor(() => expect(savedCards().map(c => c.frames.map(f => f.fileName))).toEqual([['a.jpg', 'b.jpg'], ['c.jpg', 'd.jpg']]), { timeout: 8000 });
  });

  it('asks before a photo more than the sheets hold', async () => {
    renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg');

    expect(await screen.findByRole('alertdialog', { name: 'More images than ordered' })).toHaveTextContent('4 images');
  });

  /** Three photos on the two sheets: the last sheet repeats the first photo. Then the page is loaded again. */
  const reloadWith = async (fill?: () => Promise<void>) => {
    const { unmount } = renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('a.jpg', 'b.jpg', 'c.jpg');
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 5000 });
    await fill?.();
    await waitFor(() => expect(savedCards().flatMap(c => c.frames.map(f => f.fileId)).filter(Boolean)).toHaveLength(4), { timeout: 8000 });
    backend.savedEditorState = (backend.callsTo('canvas-state/', 'PUT').pop()!.body as { editor_state: unknown }).editor_state;
    unmount();
    renderEditor();
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 5000 });
  };

  it('counts the photos the same after a reload, and still takes the missing one', async () => {
    await reloadWith();
    expect(await screen.findByText('Add Files (3/4)')).toBeInTheDocument();

    await addPhoto('d.jpg');

    await waitFor(() => expect(savedCards().map(c => c.frames.map(f => f.fileName))).toEqual([['a.jpg', 'b.jpg'], ['c.jpg', 'd.jpg']]), { timeout: 8000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a repeat the customer chose is a photo of the order, after a reload too', async () => {
    const user = userEvent.setup();
    await reloadWith(async () => {
      await user.click(screen.getByRole('button', { name: /Choose which to repeat/ }));
      const picker = await screen.findByRole('dialog', { name: 'Choose images to repeat' });
      await user.click(within(picker).getByAltText('a.jpg'));
      await user.click(within(picker).getAllByRole('button').pop()!);
      await waitFor(() => expect(savedCards()[1]?.frames[1]).toMatchObject({ fileName: 'a.jpg' }), { timeout: 8000 });
      await waitFor(() => expect(savedCards()[1].frames[1].autoRepeat).toBeUndefined(), { timeout: 8000 });
    });

    await waitFor(() => expect(screen.queryByText('Add Files (3/4)')).toBeNull());
    await addPhoto('d.jpg');
    expect(await screen.findByRole('alertdialog', { name: 'More images than ordered' })).toHaveTextContent('4 images');
  });

  it.each([['at once', false], ['after a reload', true]])('a card removed while its photo is repeated on the last card, then a photo added %s, goes beside the last card’s own photo', async (_when, reload) => {
    mockEdit = decorated;
    const user = userEvent.setup();
    const { unmount } = renderEditor();
    await waitFor(() => expect(document.querySelector('input[type="file"][multiple]')).not.toBeNull());
    await addPhoto('a.jpg', 'b.jpg', 'c.jpg');
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 5000 });
    await user.click(cards()[1]);
    await user.click(await screen.findByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(savedCards()[1]?.overlays).toHaveLength(1), { timeout: 8000 });
    await user.click(screen.getAllByTitle('Remove Photo')[0]);
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Remove image?' })).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(savedCards().map(c => c.frames.map(f => f.fileName))).toEqual([['c.jpg', 'c.jpg']]), { timeout: 8000 });
    if (reload) {
      await waitFor(() => expect(savedCards()[0].frames.every(f => f.fileId)).toBe(true), { timeout: 8000 });
      backend.savedEditorState = (backend.callsTo('canvas-state/', 'PUT').pop()!.body as { editor_state: unknown }).editor_state;
      unmount();
      renderEditor();
      await waitFor(() => expect(cards()).toHaveLength(1), { timeout: 5000 });
      expect(await screen.findByText('Add Files (1/4)')).toBeInTheDocument();
    }

    await addPhoto('d.jpg');

    await waitFor(() => expect(savedCards().map(c => c.frames.map(f => f.fileName))).toEqual([['c.jpg', 'd.jpg']]), { timeout: 8000 });
    expect(savedCards()[0].overlays).toEqual([expect.objectContaining({ text: 'Happy Birthday' })]);
    expect(savedCards()[0].frames[0]).toMatchObject({ rotation: 90, scale: 1.4 });
  });
});
