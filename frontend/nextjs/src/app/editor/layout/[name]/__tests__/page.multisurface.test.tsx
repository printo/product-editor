/**
 * A multi-surface product whose sides differ in size (a set of four magnets:
 * two square, two landscape), driven through the whole editor page against
 * FakeBackend. Pins three things a customer hit on production (2026-12-01):
 *
 *  - choosing a side that has no photo yet keeps every side on screen (it used
 *    to make that empty side the page's side, and the page then showed the
 *    "no images" drop zone as if the whole design were gone);
 *  - the canvas editor is only ever shown with the size of the side it edits
 *    (it used to open one step before the page had switched sizes, and the
 *    editor kept the previous side's outline);
 *  - the side list inside the canvas editor opens that side's own card.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BOOK_LAYOUT, FakeBackend, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';
import type { CanvasItem } from '../types';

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

// Every mount of the canvas editor, with the size it was given and the card it
// was given. The stub draws the side list the real modal draws.
type ModalSeen = { width: number; height: number; card: CanvasItem; surface: string };
const mockModalMounts: ModalSeen[] = [];
jest.mock('@/app/editor/layout/[name]/CanvasEditorModal', () => {
  const React = jest.requireActual('react');
  return {
    CanvasEditorModal: (props: {
      layout: { canvas: { width: number; height: number } };
      editingCanvas: CanvasItem;
      activeSurfaceKey: string;
      surfaceStates: Array<{ key: string; label: string }>;
      onOpenCanvas: (idx: number, key?: string) => void;
    }) => {
      React.useEffect(() => {
        mockModalMounts.push({
          width: props.layout.canvas.width, height: props.layout.canvas.height,
          card: props.editingCanvas, surface: props.activeSurfaceKey,
        });
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return React.createElement('div', { role: 'dialog', 'aria-label': 'canvas editor' },
        React.createElement('span', { 'data-testid': 'modal-size' }, `${props.layout.canvas.width}x${props.layout.canvas.height}`),
        props.surfaceStates.map((s) => React.createElement('button', {
          key: s.key, onClick: () => props.onOpenCanvas(0, s.key),
        }, `Side ${s.label}`)));
    },
  };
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

const ORDER_ID = 'TEST-MAGNETS-1';
const square = { width: 1500, height: 1500, widthMm: 127, heightMm: 127, dpi: 300 };
const wide = { width: 1200, height: 900, widthMm: 101.6, heightMm: 76.2, dpi: 300 };
const side = (n: number, canvas: typeof square) => ({
  key: `magnet_${n}`, label: `Magnet ${n}`, canvas,
  frames: [{ id: `f${n}`, x: 0, y: 0, width: 1, height: 1 }],
});
const MAGNETS = {
  name: LAYOUT_NAME, displayName: 'Magnets (Set of 4)', type: 'product',
  surfaces: [side(1, square), side(2, square), side(3, wide), side(4, wide)],
};

let backend: FakeBackend;
beforeEach(() => {
  backend = new FakeBackend();
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  backend.layout = MAGNETS as unknown as Record<string, unknown>;
  backend.editorInit = { order_id: ORDER_ID };
  setEditorUrl('embed', ORDER_ID);
  localStorage.clear();
  mockModalMounts.length = 0;
});

const sideCard = (n: number) => screen.getByRole('button', { name: new RegExp(`^(Edit|Add a photo to) Magnet ${n}$`) });
const sideColumn = (n: number) => sideCard(n).closest('div.shrink-0') as HTMLElement;
const photoInput = () => document.querySelector<HTMLInputElement>('input[type="file"][multiple]')!;

async function oneSideFilled() {
  renderEditor();
  await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
  await waitFor(() => expect(photoInput()).toBeTruthy());
  await userEvent.setup().upload(photoInput(), [makePhoto('one.jpg')]);
  await waitFor(() => expect(within(sideCard(1)).getByRole('img')).toBeInTheDocument());
}

it('choosing an empty side keeps every side on screen and asks for its photo', async () => {
  await oneSideFilled();
  // An empty side says what tapping it does, and offers no photo actions.
  expect(screen.getByRole('button', { name: 'Add a photo to Magnet 2' })).toHaveTextContent(/Add photo/i);
  expect(within(sideColumn(2)).getByRole('button', { name: 'Add' })).toBeInTheDocument();
  expect(within(sideColumn(2)).queryByTitle('Remove Photo')).toBeNull();
  expect(within(sideColumn(2)).queryByTitle('Rotate 90°')).toBeNull();
  // A side with a photo is unchanged.
  expect(screen.getByRole('button', { name: 'Edit Magnet 1' })).toBeInTheDocument();
  expect(within(sideColumn(1)).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  expect(within(sideColumn(1)).getByTitle('Remove Photo')).toBeInTheDocument();
  const user = userEvent.setup();
  const replaceInput = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
  const pick = jest.spyOn(replaceInput, 'click');

  await user.click(sideCard(2));

  // No editor on a side with nothing in it: the photo picker opens for it.
  expect(screen.queryByRole('dialog', { name: 'canvas editor' })).toBeNull();
  expect(pick).toHaveBeenCalled();
  // All four sides are still there, and the first still has its photo.
  for (const n of [1, 2, 3, 4]) expect(sideCard(n)).toBeInTheDocument();
  expect(within(sideCard(1)).getByRole('img')).toBeInTheDocument();
  expect(screen.queryByText(/No images selected/i)).toBeNull();

  // The picked photo lands on Magnet 2, not on Magnet 1.
  await user.upload(replaceInput, makePhoto('two.jpg'));
  await waitFor(() => expect(within(sideCard(2)).getByRole('img')).toBeInTheDocument());
  expect(within(sideCard(1)).getByRole('img')).toBeInTheDocument();
});

it('removing the photo of the side last edited keeps the other sides on screen', async () => {
  await oneSideFilled();
  const user = userEvent.setup();
  const replaceInput = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
  await user.click(sideCard(3));
  await user.upload(replaceInput, makePhoto('three.jpg'));
  await waitFor(() => expect(within(sideCard(3)).getByRole('img')).toBeInTheDocument());

  // Open Magnet 3 (makes it the page's side), close, then remove its photo.
  await user.click(sideCard(3));
  await screen.findByRole('dialog', { name: 'canvas editor' });
  await user.keyboard('{Escape}');
  await user.click(within(sideColumn(3)).getByTitle('Remove Photo'));
  await user.click(await screen.findByRole('button', { name: 'Remove' }));

  await waitFor(() => expect(screen.getByRole('button', { name: 'Add a photo to Magnet 3' })).toBeInTheDocument());
  expect(within(sideCard(3)).queryByRole('img')).toBeNull();
  for (const n of [1, 2, 3, 4]) expect(sideCard(n)).toBeInTheDocument();
  expect(within(sideCard(1)).getByRole('img')).toBeInTheDocument();
});

it('the canvas editor always opens at the size of the side it edits', async () => {
  await oneSideFilled();
  const user = userEvent.setup();
  const replaceInput = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
  await user.click(sideCard(4));
  await user.upload(replaceInput, makePhoto('four.jpg'));
  await waitFor(() => expect(within(sideCard(4)).getByRole('img')).toBeInTheDocument());

  // From a landscape side's card...
  await user.click(sideCard(4));
  await screen.findByRole('dialog', { name: 'canvas editor' });
  expect(screen.getByTestId('modal-size')).toHaveTextContent('1200x900');
  // ...to a square side through the editor's own side list.
  await user.click(screen.getByRole('button', { name: 'Side Magnet 1' }));
  await waitFor(() => expect(mockModalMounts.at(-1)?.surface).toBe('magnet_1'));
  expect(screen.getByTestId('modal-size')).toHaveTextContent('1500x1500');

  // Never mounted at another side's size or with another side's card.
  const sizeOf: Record<string, string> = { magnet_1: '1500x1500', magnet_4: '1200x900' };
  for (const m of mockModalMounts) {
    expect(`${m.width}x${m.height}`).toBe(sizeOf[m.surface]);
    expect(m.card.frames[0].originalFile?.name).toBe(m.surface === 'magnet_1' ? 'one.jpg' : 'four.jpg');
  }
});

it('choosing an empty side inside the canvas editor keeps the editor open and fills that side', async () => {
  await oneSideFilled();
  const user = userEvent.setup();
  const replaceInput = document.querySelector<HTMLInputElement>('input[type="file"]:not([multiple])')!;
  const pick = jest.spyOn(replaceInput, 'click');

  await user.click(sideCard(1));
  await screen.findByRole('dialog', { name: 'canvas editor' });
  await user.click(screen.getByRole('button', { name: 'Side Magnet 2' }));

  // The editor stays on Magnet 1 (its unsaved edits are not thrown away)...
  expect(pick).toHaveBeenCalled();
  expect(screen.getByRole('dialog', { name: 'canvas editor' })).toBeInTheDocument();
  expect(mockModalMounts.at(-1)?.surface).toBe('magnet_1');
  // ...and the picked photo lands on Magnet 2 behind it.
  await user.upload(replaceInput, makePhoto('two.jpg'));
  await waitFor(() => expect(within(sideCard(2)).getByRole('img')).toBeInTheDocument());
  expect(mockModalMounts.at(-1)?.surface).toBe('magnet_1');
});


// ── Add Photos on a product of separate sides ─────────────────────────────
// It used to deal the new pick out from the first side again and empty every
// other side, with no warning (2026-12-01). Now it fills only the free print
// areas and leaves out what does not fit, saying so (decision: Kannan).

type SavedState = { surfaces?: Array<{ key: string; canvases: Array<{ frames: Array<{ fileName?: string; rotation?: number }> }> }> };
const lastSaved = (): SavedState | undefined =>
  (backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').at(-1)?.body as { editor_state?: SavedState })?.editor_state;
/** Which photo is in each print area of each side, as the autosave last wrote it. */
function savedPhotos(): Record<string, Array<string | null>> {
  return Object.fromEntries((lastSaved()?.surfaces ?? []).map(s => [s.key, s.canvases[0]?.frames.map(f => f.fileName ?? null) ?? []]));
}
const FULL = 'All your cards already have a photo, so nothing was added. To change one, tap the bin on that card, then tap the empty card.';

async function addPhotos(...names: string[]) {
  await userEvent.setup().upload(photoInput(), names.map(n => makePhoto(n)));
}
async function editorReady() {
  renderEditor();
  await waitFor(() => expect(backend.callsTo('editor/init')).toHaveLength(1));
  await waitFor(() => expect(photoInput()).toBeTruthy());
}

describe('Add Photos on a set of magnets', () => {
  it('fills the empty magnets and leaves the filled one alone', async () => {
    await oneSideFilled();
    await addPhotos('two.jpg', 'three.jpg');
    await waitFor(() => expect(savedPhotos()).toEqual({
      magnet_1: ['one.jpg'], magnet_2: ['two.jpg'], magnet_3: ['three.jpg'], magnet_4: [],
    }), { timeout: 8000 });
    expect(screen.queryByText(/didn't fit|nothing was added/i)).toBeNull();
  });

  it('with more photos than empty magnets, asks: Keep first fills the empty ones', async () => {
    await oneSideFilled();
    await addPhotos('two.jpg', 'three.jpg', 'four.jpg', 'five.jpg');
    const ask = await screen.findByRole('alertdialog', { name: 'More photos than spaces' });
    expect(ask).toHaveTextContent('There are only 3 empty spaces left but you selected 4.');
    // Nothing is placed until the customer decides.
    expect(within(sideCard(2)).queryByRole('img')).toBeNull();
    await userEvent.setup().click(within(ask).getByRole('button', { name: 'Keep first 3' }));
    await waitFor(() => expect(savedPhotos()).toEqual({
      magnet_1: ['one.jpg'], magnet_2: ['two.jpg'], magnet_3: ['three.jpg'], magnet_4: ['four.jpg'],
    }), { timeout: 8000 });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByText(/didn't fit|nothing was added/i)).toBeNull();
  });

  it('a first pick of too many photos asks too; Choose again reopens the picker and places nothing', async () => {
    await editorReady();
    const reopen = jest.spyOn(photoInput(), 'click');
    await addPhotos('a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg', 'f.jpg');
    const ask = await screen.findByRole('alertdialog', { name: 'More photos than spaces' });
    expect(ask).toHaveTextContent('There are only 4 empty spaces left but you selected 6.');
    await userEvent.setup().click(within(ask).getByRole('button', { name: 'Choose again' }));
    expect(reopen).toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // Still a blank design.
    expect(screen.getByText(/No images selected/i)).toBeInTheDocument();
  });

  it('Escape on that question cancels the pick', async () => {
    await oneSideFilled();
    await addPhotos('two.jpg', 'three.jpg', 'four.jpg', 'five.jpg');
    await screen.findByRole('alertdialog', { name: 'More photos than spaces' });
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    for (const n of [2, 3, 4]) expect(within(sideCard(n)).queryByRole('img')).toBeNull();
  });

  it('once every magnet has a photo, the Add Photos box is no longer a picker, and a pick changes nothing', async () => {
    await oneSideFilled();
    expect(screen.getByRole('button', { name: /Add Photos/i })).toBeInTheDocument();
    await addPhotos('two.jpg', 'three.jpg', 'four.jpg');
    await waitFor(() => expect(savedPhotos().magnet_4).toEqual(['four.jpg']), { timeout: 8000 });
    expect(screen.queryByRole('button', { name: /Add Photos/i })).toBeNull();
    expect(screen.getByText('Every card has a photo')).toBeInTheDocument();
    const putsBefore = backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length;

    // The hidden input is still on the page (the empty state and drop use it).
    await addPhotos('six.jpg', 'seven.jpg');
    expect(await screen.findByText(FULL)).toBeInTheDocument();
    await new Promise(r => setTimeout(r, 2500));
    expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length).toBe(putsBefore);
    for (const n of [1, 2, 3, 4]) expect(within(sideCard(n)).getByRole('img')).toBeInTheDocument();
  });

  it('the side last opened in the editor keeps its edits when it is not given a photo', async () => {
    await oneSideFilled();
    const user = userEvent.setup();
    // Open Magnet 1 (makes it the page's side), close, then turn it.
    await user.click(sideCard(1));
    await screen.findByRole('dialog', { name: 'canvas editor' });
    await user.keyboard('{Escape}');
    await user.click(within(sideColumn(1)).getByTitle('Rotate 90°'));
    await waitFor(() => expect(lastSaved()?.surfaces?.find(s => s.key === 'magnet_1')?.canvases[0].frames[0].rotation).toBe(90), { timeout: 8000 });

    await addPhotos('two.jpg');
    await waitFor(() => expect(savedPhotos().magnet_2).toEqual(['two.jpg']), { timeout: 8000 });
    const m1 = lastSaved()?.surfaces?.find(s => s.key === 'magnet_1')?.canvases[0].frames[0];
    expect(m1?.fileName).toBe('one.jpg');
    expect(m1?.rotation).toBe(90);
  });

  it('a magnet whose photo is not on this device is left alone', async () => {
    const lostFrame = { id: 0, originalFile: null, fileId: 'f-lost', fileName: 'lost.jpg', fileSize: 1000, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover' };
    backend.savedEditorState = {
      layoutName: LAYOUT_NAME, activeSurfaceKey: 'magnet_1', template: null,
      surfaces: [
        { key: 'magnet_1', canvases: [{ id: 0, frames: [lostFrame], overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null }], globalFitMode: 'cover' },
        { key: 'magnet_2', canvases: [], globalFitMode: 'cover' },
        { key: 'magnet_3', canvases: [], globalFitMode: 'cover' },
        { key: 'magnet_4', canvases: [], globalFitMode: 'cover' },
      ],
    };
    await editorReady();
    await waitFor(() => expect(sideCard(1)).toHaveAccessibleName('Edit Magnet 1'));
    await addPhotos('new.jpg');
    await waitFor(() => expect(savedPhotos().magnet_2).toEqual(['new.jpg']), { timeout: 8000 });
    expect(savedPhotos().magnet_1).toEqual(['lost.jpg']);
  });
});

it('a front and back product: the second pick goes on the back', async () => {
  backend.layout = {
    name: LAYOUT_NAME, displayName: 'Card', type: 'product',
    surfaces: [
      { key: 'front', label: 'Front', canvas: square, frames: [{ id: 'f', x: 0, y: 0, width: 1, height: 1 }] },
      { key: 'back', label: 'Back', canvas: square, frames: [{ id: 'b', x: 0, y: 0, width: 1, height: 1 }] },
    ],
  };
  await editorReady();
  await addPhotos('front.jpg');
  await waitFor(() => expect(savedPhotos()).toEqual({ front: ['front.jpg'], back: [] }), { timeout: 8000 });
  await addPhotos('back.jpg');
  await waitFor(() => expect(savedPhotos()).toEqual({ front: ['front.jpg'], back: ['back.jpg'] }), { timeout: 8000 });
});

it('a side with two print areas given one photo still takes a second', async () => {
  backend.layout = {
    name: LAYOUT_NAME, displayName: 'Pair', type: 'product',
    surfaces: [
      { key: 'pair', label: 'Pair', canvas: square, frames: [
        { id: 'l', x: 0, y: 0, width: 0.5, height: 1 }, { id: 'r', x: 0.5, y: 0, width: 0.5, height: 1 },
      ] },
      { key: 'single', label: 'Single', canvas: square, frames: [{ id: 's', x: 0, y: 0, width: 1, height: 1 }] },
    ],
  };
  await editorReady();
  await addPhotos('one.jpg');
  // One photo for two areas shows in both until a second arrives.
  await waitFor(() => expect(savedPhotos()).toEqual({ pair: ['one.jpg', 'one.jpg'], single: [] }), { timeout: 8000 });
  await addPhotos('two.jpg');
  await waitFor(() => expect(savedPhotos()).toEqual({ pair: ['one.jpg', 'two.jpg'], single: [] }), { timeout: 8000 });
  expect(screen.queryByText(/didn't fit|nothing was added/i)).toBeNull();
});

it('a book keeps its filled pages on Add Photos and fills the next empty page', async () => {
  backend.layout = { ...BOOK_LAYOUT, name: LAYOUT_NAME } as unknown as Record<string, unknown>;
  await editorReady();
  await addPhotos('a.jpg', 'b.jpg');
  await waitFor(() => expect(savedPhotos().cover).toEqual(['a.jpg']), { timeout: 8000 });
  await addPhotos('c.jpg');
  await waitFor(() => expect(savedPhotos().page_02).toEqual(['c.jpg']), { timeout: 8000 });
  expect(savedPhotos().cover).toEqual(['a.jpg']);
  expect(savedPhotos().page_01).toEqual(['b.jpg']);
  expect(screen.queryByText(/didn't fit|nothing was added/i)).toBeNull();
});
