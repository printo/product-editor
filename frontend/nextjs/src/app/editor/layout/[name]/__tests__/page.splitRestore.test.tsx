/**
 * A layout that ops have since made a split canvas: a design saved before can
 * hold a photo for each panel, and the one print area it has now takes one.
 * Without this the page showed one photo and sent two, which the server
 * refuses. FakeBackend plays our server; the device's photo store holds both
 * photos. Stubs as in the restored-sides suite.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FakeBackend, LAYOUT_4X6, LAYOUT_NAME, makePhoto, renderEditor, setEditorUrl } from './editor-page-harness';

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
  renderCanvas: jest.fn(async () => 'data:image/png;base64,QQ=='),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));
jest.mock('@/app/editor/layout/[name]/CanvasEditorModal', () => ({ CanvasEditorModal: () => null }));
jest.mock('@/lib/image-utils', () => ({
  getImageMetadata: jest.fn(async () => ({
    width: 2400, height: 3600, orientation: 1,
    element: { naturalWidth: 2400, naturalHeight: 3600, width: 2400, height: 3600 },
  })),
  getImageSize: jest.fn(async () => ({ width: 2400, height: 3600 })),
  rememberImageSize: jest.fn(),
  detectJpegColorSpace: jest.fn(async () => null),
  isImageComplete: jest.fn(async () => true),
}));
jest.mock('@/lib/ml-orientation', () => ({ detectFileOrientation: jest.fn(async () => 'no-rotate') }));
jest.mock('@/lib/pdf-import', () => ({ pdfDerivedFiles: new WeakSet<File>() }));
// The real one adds a stylesheet React waits for, which never loads here.
jest.mock('@/components/GoogleFontLinks', () => ({
  ...jest.requireActual('@/components/GoogleFontLinks'),
  GoogleFontLinks: () => null,
}));
jest.mock('@/components/use-pdf-page-import', () => ({
  usePdfPageImport: () => ({ expandPdfPages: async (files: File[]) => files, pdfPickerElement: null }),
}));
jest.mock('@/lib/heic-convert', () => ({
  convertHeicFileIfNeeded: jest.fn(async (f: File) => f),
  convertAndPartitionFiles: jest.fn(async (files: File[]) => ({ accepted: files, warning: null })),
  isHeicFile: () => false,
  isHeicPhoto: async () => false,
  createServerHeicConverter: () => async (f: File) => f,
}));
jest.mock('@/lib/zip-utils', () => ({
  createZipFromDataUrls: jest.fn(async () => new Blob(['zip'])),
  downloadBlob: jest.fn(),
}));
jest.mock('@/lib/runtime-config', () => ({ getRuntimeConfig: jest.fn(async () => ({})) }));
jest.mock('@/lib/server-copy', () => ({
  ...jest.requireActual('@/lib/server-copy'),
  wantsServerCopies: () => false,
}));
jest.mock('@/lib/file-store', () => ({
  ...jest.requireActual('@/lib/file-store'),
  getPersistenceMode: () => 'durable',
  getFilesForOrder: jest.fn(async () => new Map([['f-a', makePhoto('a.jpg')], ['f-b', makePhoto('b.jpg')]])),
}));

const ORDER_ID = 'SPLIT-RESTORE-1';
const frame = (id: number, fileId: string, fileName: string) => ({
  id, originalFile: null, fileId, fileName, fileSize: 4_000_000,
  offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', fillStyle: 'blur',
});

it('keeps one photo of a design saved before the layout was split, and sends one', async () => {
  const backend = new FakeBackend();
  backend.editorInit = { order_id: ORDER_ID };
  const half = { x: 0, y: 0, width: 0.5, height: 1 };
  backend.layout = {
    ...LAYOUT_4X6, singleDesign: true,
    splitPanels: [{ from: half, to: half }, { from: { ...half, x: 0.5 }, to: { ...half, x: 0.5 } }],
  };
  backend.savedEditorState = {
    layoutName: LAYOUT_NAME, activeSurfaceKey: 'default', template: null,
    surfaces: [{
      key: 'default', globalFitMode: 'cover',
      canvases: [{
        id: 0, frames: [frame(0, 'f-a', 'a.jpg'), frame(1, 'f-b', 'b.jpg')], overlays: [],
        bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
      }],
    }],
  };
  global.fetch = jest.fn(backend.fetch) as unknown as typeof fetch;
  jest.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
  localStorage.clear();
  setEditorUrl('embed', ORDER_ID);

  renderEditor();
  const user = userEvent.setup();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save and continue' })).not.toBeDisabled(), { timeout: 10000 });
  await user.click(screen.getByRole('button', { name: 'Save and continue' }));
  await screen.findByText('Ready to Submit?');
  await user.click(screen.getAllByRole('checkbox').pop()!);
  await user.click(screen.getByRole('button', { name: 'Yes, Proceed' }));

  await waitFor(() => expect(backend.callsTo('editor/render', 'POST')).toHaveLength(1), { timeout: 10000 });
  const body = backend.callsTo('editor/render', 'POST')[0].body as { canvases: Array<{ frames: unknown[] }> };
  expect(body.canvases.map(c => c.frames.length)).toEqual([1]);
});
