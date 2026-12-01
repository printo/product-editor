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
import { FakeBackend, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';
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
// It used to deal the new pick out from Magnet 1 again and empty every other
// magnet, with no warning (2026-12-01). Now it fills only the magnets that
// have no photo, and leaves out what does not fit, saying so.

/** Which photo each magnet holds, as the autosave last wrote it. */
function savedPhotos(): Record<string, string | null> {
  const puts = backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT');
  const state = (puts.at(-1)?.body as { editor_state?: { surfaces?: Array<{ key: string; canvases: Array<{ frames: Array<{ fileName?: string }> }> }> } })?.editor_state;
  return Object.fromEntries((state?.surfaces ?? []).map(s => [s.key, s.canvases[0]?.frames[0]?.fileName ?? null]));
}

async function addPhotos(...names: string[]) {
  await userEvent.setup().upload(photoInput(), names.map(n => makePhoto(n)));
}

it('Add Photos fills the empty magnets and leaves the filled one alone', async () => {
  await oneSideFilled();
  await addPhotos('two.jpg', 'three.jpg');
  await waitFor(() => expect(savedPhotos()).toEqual({
    magnet_1: 'one.jpg', magnet_2: 'two.jpg', magnet_3: 'three.jpg', magnet_4: null,
  }), { timeout: 8000 });
  expect(screen.queryByText(/not added/i)).toBeNull();
});

it('Add Photos with more photos than empty magnets adds what fits and says what was left out', async () => {
  await oneSideFilled();
  await addPhotos('two.jpg', 'three.jpg', 'four.jpg', 'five.jpg');
  expect(await screen.findByText(/Every card now has a photo, so 1 photo was not added/i)).toBeInTheDocument();
  await waitFor(() => expect(savedPhotos()).toEqual({
    magnet_1: 'one.jpg', magnet_2: 'two.jpg', magnet_3: 'three.jpg', magnet_4: 'four.jpg',
  }), { timeout: 8000 });
});

it('Add Photos when every magnet has a photo changes nothing and says how to change one', async () => {
  await oneSideFilled();
  await addPhotos('two.jpg', 'three.jpg', 'four.jpg');
  await waitFor(() => expect(within(sideCard(4)).getByRole('img')).toBeInTheDocument());
  await waitFor(() => expect(savedPhotos().magnet_4).toBe('four.jpg'), { timeout: 8000 });
  const putsBefore = backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length;

  await addPhotos('six.jpg', 'seven.jpg');

  expect(await screen.findByText(/Every card already has a photo, so 2 photos were not added\. To change a card's photo, remove it, then tap the empty card\./i)).toBeInTheDocument();
  for (const n of [1, 2, 3, 4]) expect(within(sideCard(n)).getByRole('img')).toBeInTheDocument();
  // Nothing new to save, and what was saved is untouched.
  await new Promise(r => setTimeout(r, 2500));
  expect(backend.callsTo(`canvas-state/${ORDER_ID}/`, 'PUT').length).toBe(putsBefore);
  expect(savedPhotos()).toEqual({
    magnet_1: 'one.jpg', magnet_2: 'two.jpg', magnet_3: 'three.jpg', magnet_4: 'four.jpg',
  });
});
