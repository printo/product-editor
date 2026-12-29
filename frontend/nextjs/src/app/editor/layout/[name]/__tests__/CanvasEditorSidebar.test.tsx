import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CanvasEditorSidebar, addedPhotoBox, type CanvasEditorSidebarProps } from '../CanvasEditorSidebar';
import { rasterizeSvgUrl } from '@/lib/icon-raster';
import type { LayerSelection } from '../LayersPanel';
import type { CanvasItem, Overlay } from '../types';
import { inksOf, rememberInks } from '@/lib/line-art';

jest.mock('heic2any', () => ({ __esModule: true, default: jest.fn(() => Promise.reject(new Error('unreadable'))) }));
jest.mock('@/lib/icon-raster', () => ({ ...jest.requireActual('@/lib/icon-raster'), rasterizeSvgUrl: jest.fn() }));

let dark = false;
jest.mock('@/lib/dark-product', () => ({ useDarkProduct: () => dark }));
afterEach(() => { dark = false; });

const lost = {
  id: 'o1', type: 'image', source: 'local', fileId: 'idb-1', src: 'blob:dead', label: 'logo.png',
  x: 10, y: 20, width: 30, height: 15, rotation: 45, opacity: 0.8,
} as Overlay;
const canvasWith = (overlays: Overlay[]): CanvasItem => ({
  id: 0, overlays, bgColor: '#fff', paperColor: '#fff', dataUrl: null,
  frames: [{ id: 0, originalFile: null, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover' }],
});

function setup(
  overlays: Overlay[],
  selectedLayer: LayerSelection = { type: 'image', index: 0 },
  canvas: CanvasItem = canvasWith(overlays),
  overrides: Partial<CanvasEditorSidebarProps> = {},
) {
  const props: CanvasEditorSidebarProps = {
    editingCanvas: canvas,
    layout: { canvas: { width: 1200, height: 1800 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] },
    selectedLayer, setSelectedLayer: jest.fn(),
    handleAlign: jest.fn(), handleOverlayAlign: jest.fn(), handleUpdateTransform: jest.fn(), handleSaveChanges: jest.fn(),
    getFileUrl: jest.fn((f: File) => `blob:${f.name}`), debouncedRender: jest.fn(), pushUndo: jest.fn(),
    loadGoogleFont: jest.fn(), selectedFonts: [], getImageMetadata: jest.fn(), calculateSmartCropOffsets: jest.fn(),
    expandPdfPages: jest.fn(async (files: File[]) => files),
    onUploadWarning: jest.fn(),
    ...overrides,
  };
  const view = render(<CanvasEditorSidebar {...props} />);
  return Object.assign(props, {
    unmount: view.unmount,
    rerender: (next: Partial<CanvasEditorSidebarProps>) => view.rerender(<CanvasEditorSidebar {...props} {...next} />),
  });
}

describe('CanvasEditorSidebar — a product printed on a transparent background', () => {
  const seeThrough = {
    canvas: { width: 1200, height: 1800 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }],
    printSheet: { mode: 'bleed', background: 'transparent' },
  };

  it('offers no background colour: where nothing is placed, nothing prints', () => {
    setup([], { type: 'frame', index: 0 }, canvasWith([]), { layout: seeThrough });
    expect(screen.queryByRole('button', { name: 'BG' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Text' })).toBeInTheDocument();
  });

  it('offers no Blur Effect either, where every other layout does in Fit', () => {
    const fit: CanvasItem = { ...canvasWith([]), frames: [{ ...canvasWith([]).frames[0], fitMode: 'contain' }] };
    setup([], { type: 'frame', index: 0 }, fit, { layout: seeThrough });
    expect(screen.queryByText('Blur Effect')).toBeNull();
    expect(screen.getByText('Image Alignment')).toBeInTheDocument();
  });

  it('keeps Blur Effect in Fit on every other layout', () => {
    const fit: CanvasItem = { ...canvasWith([]), frames: [{ ...canvasWith([]).frames[0], fitMode: 'contain' }] };
    setup([], { type: 'frame', index: 0 }, fit);
    expect(screen.getByText('Blur Effect')).toBeInTheDocument();
  });

  it('keeps the BG tab on every other layout', () => {
    setup([], { type: 'frame', index: 0 });
    expect(screen.getByRole('button', { name: 'BG' })).toBeInTheDocument();
  });
});

describe('CanvasEditorSidebar — an added image that could not be loaded', () => {
  it('opens on its Image settings and says it won’t print', () => {
    setup([lost]);
    expect(screen.getByText(/couldn.t be loaded on this device, so it won.t print/)).toBeInTheDocument();
    expect(screen.getByText('Extra image 1')).toBeInTheDocument();
  });

  it('re-uploads in place: same position, size, rotation and opacity, and a fresh store', async () => {
    const props = setup([lost]);
    const file = new File(['x'], 'logo-again.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText(/Re-upload image/), { target: { files: [file] } });
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(props.expandPdfPages).toHaveBeenCalledWith([file], { maxSelectable: 1 });
    expect(props.pushUndo).toHaveBeenCalledWith(props.editingCanvas, true);
    expect((props.debouncedRender as jest.Mock).mock.calls[0][0].overlays).toEqual([
      { ...lost, src: 'blob:logo-again.png', originalFile: file, fileId: undefined, label: 'logo-again.png' },
    ]);
  });

  it('says why when an iPhone photo can’t be converted', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.createImageBitmap = jest.fn(() => Promise.reject(new Error('no codec'))) as never;
    const props = setup([lost]);
    const heic = new File(['x'], 'IMG_1.HEIC', { type: 'image/heic' });
    fireEvent.change(screen.getByLabelText(/Re-upload image/), { target: { files: [heic] } });
    await waitFor(() => expect(props.onUploadWarning).toHaveBeenLastCalledWith(expect.stringContaining('IMG_1.HEIC')));
    expect(props.debouncedRender).not.toHaveBeenCalled();
  });

  it('a file that can’t print changes nothing', async () => {
    const props = setup([lost]);
    fireEvent.change(screen.getByLabelText(/Re-upload image/), { target: { files: [new File(['x'], 'logo.svg', { type: 'image/svg+xml' })] } });
    await waitFor(() => expect(props.expandPdfPages).toHaveBeenCalled());
    expect(props.debouncedRender).not.toHaveBeenCalled();
  });

  it('a recovered added image shows no notice', () => {
    setup([{ ...lost, originalFile: new File(['x'], 'logo.png') } as Overlay]);
    expect(screen.queryByText(/couldn.t be loaded/)).toBeNull();
    expect(screen.queryByLabelText(/Re-upload image/)).toBeNull();
  });
});

describe('CanvasEditorSidebar — the add controls stay with an image selected', () => {
  const icon = {
    id: 'i1', type: 'image', source: 'icon', src: 'https://api.iconify.design/mdi/cake.svg', label: 'mdi:cake',
    x: 10, y: 20, width: 20, height: 20, rotation: 0, opacity: 1,
  } as Overlay;

  const added = { ...lost, originalFile: new File(['x'], 'logo.png') } as Overlay;

  it('an added image is controlled with the photos in the print areas, not on the Uploads tab', () => {
    setup([added]);
    // Named by number in the settings and again in the Layers list.
    expect(screen.getAllByText('Extra image 1').length).toBeGreaterThan(0);
    expect(screen.getByText('logo.png')).toBeInTheDocument();
    expect(screen.getByLabelText('Opacity')).toBeInTheDocument();
    expect(screen.getByLabelText('Rotation in degrees')).toBeInTheDocument();
    expect(screen.queryByText('Fit Mode')).toBeNull();
  });

  it('the Uploads tab only adds: it offers Add extra image and none of the selected image’s settings', () => {
    setup([added]);
    fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
    expect(screen.getByText('Add extra image')).toBeInTheDocument();
    expect(screen.queryByText('Add Photo')).toBeNull();
    const uploads = screen.getByText('Add extra image').closest('div[class*="space-y-4"]');
    expect(uploads?.textContent).not.toMatch(/Extra image 1|Opacity/);
  });

  it('the Icons tab shows the selected icon’s settings and still offers Add New Icon', () => {
    setup([icon]);
    fireEvent.click(screen.getByRole('button', { name: 'Icons' }));
    expect(screen.getByText('Icon Overlay')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add New Icon' })).toBeInTheDocument();
  });
});

describe('CanvasEditorSidebar — the phone sheet', () => {
  const realMatchMedia = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 767px'), media: query,
      addEventListener: jest.fn(), removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = realMatchMedia; });

  it('opens on the image’s controls, Zoom included, with every tab in one row and no Save of its own', () => {
    setup([], { type: 'frame', index: 0 });
    for (const name of ['Image', 'BG', 'Text', 'Icons', 'Uploads', 'Layers']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Zoom')).toBeInTheDocument();
    expect(screen.getByText('Image Alignment')).toBeInTheDocument();
    expect(screen.queryByText('Save Changes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add New Text' })).toBeNull();
  });

  it('a curved text selected on a phone opens its settings in the sheet, the Curve section included (R18)', () => {
    const phoneRing = {
      type: 'arcText', id: 'r1', text: 'HELLO', x: 50, y: 50, radius: 30, centerAngle: 0, reading: 'cw', letterSpacing: 0,
      fontSize: 60, chosenFontSize: 60, fontFamily: 'Inter', color: '#000000',
    } as Overlay;
    setup([phoneRing], { type: 'arcText', index: 0 }, canvasWith([phoneRing]), {
      layout: { canvas: { width: 1200, height: 1800 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] }, curveEnabled: true,
    });
    expect(screen.getByLabelText('Content')).toHaveValue('HELLO');
    for (const name of ['Radius', 'Letter spacing', 'Position on ring']) expect(screen.getByLabelText(name)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inside' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows one section at a time', () => {
    setup([], { type: 'frame', index: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    expect(screen.getByRole('button', { name: 'Add New Text' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Zoom')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Layers' }));
    expect(screen.getByText('Main photo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add New Text' })).toBeNull();
  });

  it('an added image opens on the Image tab with its own settings, not on Uploads', () => {
    setup([{ ...lost, originalFile: new File(['x'], 'logo.png') } as Overlay]);
    expect(screen.getByRole('button', { name: 'Image' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Uploads' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Extra image 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Opacity')).toBeInTheDocument();
    expect(screen.queryByText('Fit Mode')).toBeNull();
  });

  it('tapping Image while an added image is selected keeps that image', () => {
    const props = setup([{ ...lost, originalFile: new File(['x'], 'logo.png') } as Overlay]);
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Image' }));
    expect(screen.getByText('Extra image 1')).toBeInTheDocument();
    expect(props.setSelectedLayer).not.toHaveBeenCalled();
  });

  it('with a text box selected, the Image tab selects the photo in the print area', () => {
    const text = { id: 't1', type: 'text', text: 'Hi', x: 50, y: 50, fontSize: 40, color: '#000', fontFamily: 'Inter', rotation: 0 } as Overlay;
    const props = setup([text], { type: 'text', index: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Image' }));
    expect(props.setSelectedLayer).toHaveBeenCalledWith({ type: 'frame', index: 0 });
  });
});

describe('CanvasEditorSidebar — replacing the photo in a print area', () => {
  const file = new File(['x'], 'new.jpg', { type: 'image/jpeg' });
  const added = {
    id: 'o1', type: 'image', source: 'local', fileId: 'idb-9', src: 'blob:new', originalFile: file, label: 'new.jpg',
    x: 10, y: 20, width: 30, height: 15, rotation: 45, opacity: 0.5,
  } as Overlay;
  const oldPhoto = new File(['old'], 'old.jpg', { type: 'image/jpeg' });
  const frame = (over: Partial<CanvasItem['frames'][number]> = {}) => ({
    id: 0, originalFile: oldPhoto, offset: { x: 40, y: -30 }, scale: 1.8, rotation: 90, fitMode: 'cover' as const, ...over,
  });
  const canvas = (frames: CanvasItem['frames'], overlays: Overlay[] = [added]): CanvasItem => ({
    id: 0, overlays, bgColor: '#fff', paperColor: '#fff', dataUrl: null, frames,
  });
  const makeMetadata = () => ({
    getImageMetadata: jest.fn(async () => ({ width: 100, height: 200, orientation: 1, element: {} as HTMLImageElement })),
    calculateSmartCropOffsets: jest.fn(async () => ({ x: 7, y: 9 })),
  });
  let metadata = makeMetadata();
  beforeEach(() => { metadata = makeMetadata(); });

  it('"Make this the main photo" puts the image in the area at the default fit and floats the photo it replaces', async () => {
    const props = setup([added], { type: 'image', index: 0 }, canvas([frame({ fillStyle: 'blur' })]), metadata);
    fireEvent.click(screen.getByRole('button', { name: /Make this the main photo/ }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const next = (props.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
    // Swapped, not lost: the added image left the canvas and the replaced photo floats in its place in the stack.
    expect(next.overlays).toHaveLength(1);
    // It floats where the added image was, at that image's width and in its own shape: at the print area's
    // size it would sit on top of the new main photo and hide it.
    const box = addedPhotoBox(100, 200, 1200, 1800, added.type === 'image' ? added.width : 30);
    expect(next.overlays[0]).toMatchObject({
      type: 'image', source: 'local', originalFile: oldPhoto, label: 'old.jpg', opacity: 1, rotation: 90,
      x: 10, y: 20, width: box.width, height: box.height,
    });
    expect((next.overlays[0] as { width: number }).width).toBeLessThan(100);
    expect(next.frames[0]).toMatchObject({
      originalFile: file, fileId: 'idb-9', fileName: 'new.jpg', fileSize: file.size,
      scale: 1, rotation: 0, offset: { x: 7, y: 9 }, fitMode: 'cover', fillStyle: 'blur',
    });
    expect(props.setSelectedLayer).toHaveBeenCalledWith({ type: 'frame', index: 0 });
  });

  it('an empty print area has nothing to float: the added image just leaves the canvas', async () => {
    const props = setup([added], { type: 'image', index: 0 }, canvas([frame({ originalFile: null })]), metadata);
    fireEvent.click(screen.getByRole('button', { name: /Make this the main photo/ }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const next = (props.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
    expect(next.overlays).toHaveLength(0);
    expect(next.frames[0].originalFile).toBe(file);
  });

  it('the swap keeps the added image’s place in the stack', async () => {
    const above = { ...added, id: 'o2', label: 'above.png', originalFile: new File(['a'], 'above.png') } as Overlay;
    const props = setup([added, above], { type: 'image', index: 0 }, canvas([frame()], [added, above]), metadata);
    fireEvent.click(screen.getByRole('button', { name: /Make this the main photo/ }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const next = (props.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
    expect(next.overlays.map(o => (o.type === 'image' ? o.label : ''))).toEqual(['old.jpg', 'above.png']);
  });

  it('in Fit the new photo starts centred, with no smart crop', async () => {
    const props = setup([added], { type: 'image', index: 0 }, canvas([frame({ fitMode: 'contain' })]), metadata);
    fireEvent.click(screen.getByRole('button', { name: /Make this the main photo/ }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const next = (props.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
    expect(next.frames[0]).toMatchObject({ fitMode: 'contain', offset: { x: 0, y: 0 }, scale: 1, rotation: 0 });
    expect(metadata.calculateSmartCropOffsets).not.toHaveBeenCalled();
  });

  it('a layout with several print areas offers one button per slot', () => {
    setup([added], { type: 'image', index: 0 }, canvas([frame(), frame({ id: 1, originalFile: null })]), metadata);
    expect(screen.getByRole('button', { name: /Make this main photo 1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Make this main photo 2/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make this the main photo/ })).toBeNull();
  });

  it('an image that could not be loaded cannot be put in a print area', () => {
    const lostImage = { ...added, originalFile: undefined } as Overlay;
    setup([lostImage], { type: 'image', index: 0 }, canvas([frame()], [lostImage]), metadata);
    expect(screen.queryByRole('button', { name: /Make this the main photo/ })).toBeNull();
  });

  it('an empty print area offers Add main photo, and a photo from it lands in the area at the default fit', async () => {
    const props = setup([], { type: 'frame', index: 0 }, canvas([frame({ originalFile: null })], []), metadata);
    const input = screen.getByText('Add main photo').closest('label')?.querySelector('input') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const next = (props.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
    expect(next.frames[0]).toMatchObject({ originalFile: file, scale: 1, rotation: 0, offset: { x: 7, y: 9 } });
  });

  it('Make main photo on an extra image’s row in Layers does the same swap, with one print area', async () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 767px'), media: query,
      addEventListener: jest.fn(), removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      const props = setup([added], { type: 'frame', index: 0 }, canvas([frame()]), metadata);
      fireEvent.click(screen.getByRole('button', { name: 'Layers' }));
      fireEvent.click(screen.getByRole('button', { name: 'Make main photo' }));
      await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
      const next = (props.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
      expect(next.frames[0]).toMatchObject({ originalFile: file, scale: 1, rotation: 0 });
      expect(next.overlays).toHaveLength(1);
      expect(next.overlays[0]).toMatchObject({ originalFile: oldPhoto });
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  it('with several print areas Layers offers no Make main photo (the settings name the slot)', () => {
    const realMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 767px'), media: query,
      addEventListener: jest.fn(), removeEventListener: jest.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      setup([added], { type: 'frame', index: 0 }, canvas([frame(), frame({ id: 1 })]), metadata);
      fireEvent.click(screen.getByRole('button', { name: 'Layers' }));
      expect(screen.queryByRole('button', { name: 'Make main photo' })).toBeNull();
    } finally {
      window.matchMedia = realMatchMedia;
    }
  });

  it('a print area that already has a photo shows no Add main photo', () => {
    setup([], { type: 'frame', index: 0 }, canvas([frame()], []), metadata);
    expect(screen.queryByText('Add main photo')).toBeNull();
  });
});

describe('addedPhotoBox — a photo added on top keeps its own shape', () => {
  // Percent of the canvas on each axis, so the shape on screen is
  // (width% x canvasW) : (height% x canvasH).
  const shape = (box: { width: number; height: number }, cw: number, ch: number) => (box.width * cw) / (box.height * ch);

  it('a landscape photo on a portrait canvas is not squeezed into the canvas’s shape', () => {
    const box = addedPhotoBox(1600, 1200, 1200, 1800);
    expect(box.width).toBe(30);
    expect(shape(box, 1200, 1800)).toBeCloseTo(1600 / 1200, 2);
  });

  it('a tall photo is made smaller, not cut, when it would pass 60% of the height', () => {
    const box = addedPhotoBox(500, 3000, 1800, 1200);
    expect(box.height).toBe(60);
    expect(shape(box, 1800, 1200)).toBeCloseTo(500 / 3000, 2);
  });

  it('falls back to the old box when a size is unknown', () => {
    expect(addedPhotoBox(0, 0, 1200, 1800)).toEqual({ width: 30, height: 30 });
  });
});

// Several items selected together on the canvas (Shift + click): the sidebar
// shows the group in place of one item's settings. It can be lined up as a
// block and deleted; it has no size, zoom or rotation controls.
describe('CanvasEditorSidebar — several items selected together', () => {
  const sticker = (id: string): Overlay => ({
    id, type: 'image', source: 'icon', src: `https://api.iconify.design/mdi/${id}.svg`, label: id,
    x: 10, y: 20, width: 30, height: 15, rotation: 0, opacity: 1,
  });
  const group = (overrides: Partial<CanvasEditorSidebarProps> = {}) => setup(
    [sticker('heart'), sticker('star'), sticker('sun')], { type: 'canvas', index: -1 }, undefined,
    { selectedGroupIds: ['heart', 'sun'], onGroupAlign: jest.fn(), onGroupDelete: jest.fn(), ...overrides },
  );

  it('says how many, and shows no settings of the main photo or of one item', () => {
    group();
    const panel = screen.getByRole('group', { name: 'Selected items' });
    expect(panel).toHaveTextContent('2 items selected');
    expect(panel).toHaveTextContent('To resize or turn an item, select it on its own.');
    // The main photo's Fit / Cover, alignment and zoom are not offered for a group.
    expect(screen.queryByText('Image Alignment')).toBeNull();
    expect(screen.queryByText('Zoom')).toBeNull();
    expect(screen.queryByLabelText('Rotation in degrees')).toBeNull();
  });

  it('each Position button lines the group up as one block', () => {
    const props = group();
    const panel = screen.getByRole('group', { name: 'Selected items' });
    for (const [title, key] of [['Left', 'left'], ['Center', 'center'], ['Right', 'right'], ['Top', 'top'], ['Middle', 'middle'], ['Bottom', 'bottom']]) {
      fireEvent.click(panel.querySelector(`button[title="${title}"]`) as HTMLButtonElement);
      expect(props.onGroupAlign).toHaveBeenLastCalledWith(key);
    }
    expect(props.onGroupAlign).toHaveBeenCalledTimes(6);
    // One item's own alignment is not what was called.
    expect(props.handleOverlayAlign).not.toHaveBeenCalled();
    expect(props.handleAlign).not.toHaveBeenCalled();
  });

  it('Delete removes the group, not one item', () => {
    const props = group();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected items' }));
    expect(props.onGroupDelete).toHaveBeenCalledTimes(1);
    expect(props.debouncedRender).not.toHaveBeenCalled();
  });

  it('with no group the panel is not there and the main photo has its settings', () => {
    setup([sticker('heart'), sticker('star')], { type: 'frame', index: 0 });
    expect(screen.queryByRole('group', { name: 'Selected items' })).toBeNull();
    expect(screen.getByText('Image Alignment')).toBeInTheDocument();
    expect(screen.getByText('Zoom')).toBeInTheDocument();
    expect(screen.getByLabelText('Rotation in degrees')).toBeInTheDocument();
  });
});

describe('CanvasEditorSidebar — a group that holds a text', () => {
  it('shows Center and Middle only', () => {
    const props = setup([], { type: 'canvas', index: -1 }, undefined, {
      selectedGroupIds: ['a', 'b'], groupAlignments: ['center', 'middle'], onGroupAlign: jest.fn(), onGroupDelete: jest.fn(),
    });
    const panel = screen.getByRole('group', { name: 'Selected items' });
    expect(panel.querySelector('button[title="Left"]')).toBeNull();
    expect(panel.querySelector('button[title="Bottom"]')).toBeNull();
    fireEvent.click(panel.querySelector('button[title="Center"]') as HTMLButtonElement);
    fireEvent.click(panel.querySelector('button[title="Middle"]') as HTMLButtonElement);
    expect((props.onGroupAlign as jest.Mock).mock.calls).toEqual([['center'], ['middle']]);
  });
});

describe('CanvasEditorSidebar — deleting one item', () => {
  const icon: Overlay = {
    id: 'heart', type: 'image', source: 'icon', src: 'https://api.iconify.design/mdi/heart.svg', label: 'heart',
    x: 10, y: 20, width: 30, height: 15, rotation: 0, opacity: 1,
  };

  // Its settings' bin, then its row's bin in Layers: either way nothing is selected after.
  it.each([[0, 'its settings'], [1, 'its Layers row']])('leaves nothing selected, as deleting several together does (%#: %s)', idx => {
    const props = setup([icon], { type: 'image', index: 0 });
    const deletes = screen.getAllByTitle('Delete');
    expect(deletes).toHaveLength(2);
    fireEvent.click(deletes[idx]);
    expect(props.debouncedRender).toHaveBeenCalledWith(expect.objectContaining({ overlays: [] }));
    expect(props.setSelectedLayer).toHaveBeenLastCalledWith({ type: 'canvas', index: -1 });
  });

  it('a row deleted in Layers while the main photo is selected leaves the photo selected', () => {
    const props = setup([icon], { type: 'frame', index: 0 });
    fireEvent.click(screen.getByTitle('Delete'));
    expect(props.debouncedRender).toHaveBeenCalledWith(expect.objectContaining({ overlays: [] }));
    expect(props.setSelectedLayer).not.toHaveBeenCalled();
  });
});

describe('CanvasEditorSidebar — a picture converted to line art', () => {
  it('is added to the card as it is when the conversion ends, not as it was', async () => {
    let finish!: (r: Response) => void;
    global.fetch = jest.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    const props: Partial<CanvasEditorSidebarProps> = {
      layout: { canvas: { width: 600, height: 400 }, frames: [], vectorOutput: true },
      getImageMetadata: jest.fn(async () => ({ width: 10, height: 10 })) as never,
    };
    const first = setup([], { type: 'canvas', index: -1 }, canvasWith([]), props);
    fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
    const input = screen.getByLabelText(/Add extra image/);
    fireEvent.change(input, { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(await screen.findByRole('status')).toHaveTextContent('line art');
    // An edit made while the server works (undo by key, say).
    first.rerender({ editingCanvas: canvasWith([lost]) });
    finish(new Response('png', { status: 200 }));
    await waitFor(() => expect(first.debouncedRender).toHaveBeenCalled());
    const next = (first.debouncedRender as jest.Mock).mock.calls[0][0] as CanvasItem;
    expect(next.overlays.map(o => o.type === 'image' && o.label)).toEqual(['logo.png', 'logo.png']);
    expect(next.overlays[1]).toMatchObject({ isLineArt: true });
  });

  it('adds nothing once the editor has closed', async () => {
    let finish!: (r: Response) => void;
    global.fetch = jest.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    const view = setup([], { type: 'canvas', index: -1 }, canvasWith([]), {
      layout: { canvas: { width: 600, height: 400 }, frames: [], vectorOutput: true },
      getImageMetadata: jest.fn(async () => ({ width: 10, height: 10 })) as never,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
    fireEvent.change(screen.getByLabelText(/Add extra image/), { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    view.unmount();
    finish(new Response('png', { status: 200 }));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(view.debouncedRender).not.toHaveBeenCalled();
  });
});

describe('CanvasEditorSidebar: a layout that limits the colours', () => {
  it('converts an icon like a picture', async () => {
    (rasterizeSvgUrl as jest.Mock).mockResolvedValue(new File(['png'], 'icon-heart.png', { type: 'image/png' }));
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ inks: [['#ff0000', 9]], art: btoa('png') }), { status: 200 }));
    const props = setup([], { type: 'canvas', index: -1 }, canvasWith([]), limited(2));
    fireEvent.click(screen.getByRole('button', { name: 'Icons' }));
    fireEvent.click(screen.getByRole('button', { name: /Add New Icon/ }));
    fireEvent.click((await screen.findAllByRole('img'))[0]);
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled(), { timeout: 4000 });
    const [added] = (props.debouncedRender as jest.Mock).mock.calls[0][0].overlays;
    expect(added).toMatchObject({ source: 'local', isLineArt: true });
    expect(added.originalFile).toBeInstanceOf(File);
    expect(screen.queryByLabelText(/opacity/i)).toBeNull();
  });

  const limited = (colours: number): Partial<CanvasEditorSidebarProps> => ({
    layout: { canvas: { width: 600, height: 400 }, frames: [], vectorOutput: true, vectorColours: colours },
    getImageMetadata: jest.fn(async () => ({ width: 10, height: 10 })) as never,
    onUploadWarning: jest.fn(),
  });
  const upload = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
    fireEvent.change(screen.getByLabelText(/Add extra image/), { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
  };

  it('adds the converted picture with no way back to the original', async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ inks: [['#ff0000', 9]], art: btoa('png') }), { status: 200 }));
    const props = setup([], { type: 'canvas', index: -1 }, canvasWith([]), limited(2));
    upload();
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const [added] = (props.debouncedRender as jest.Mock).mock.calls[0][0].overlays;
    expect(added).toMatchObject({ isLineArt: true, label: 'logo.png' });
    expect(added.altFile).toBeUndefined();
  });

  // The converter: red as ordered, black for one colour, and whatever it is recoloured to.
  const versionsServer = () => jest.fn(async (_url: string, init: RequestInit) => {
    const sent = init.body as FormData;
    const recolour = sent.get('recolour') as string | null;
    const ink = recolour ? `#${recolour.split('>')[1]}` : sent.get('colours') === '1' ? '#000000' : '#ff0000';
    return new Response(JSON.stringify({ inks: [[ink, 9]], art: btoa(ink) }), { status: 200 });
  });

  const added = (props: ReturnType<typeof setup>) => (props.debouncedRender as jest.Mock).mock.calls.at(-1)![0].overlays[0];

  it.each([
    [2, false, 'Colour'],
    [1, false, 'Black'],
    [2, true, 'Colour'],
  ])('adds a picture without asking, as the order prints it (%s colours, white product: %s)', async (limit, seeThrough, first) => {
    global.fetch = versionsServer() as never;
    const extra = limited(limit);
    if (seeThrough) extra.layout = { ...extra.layout, printSheet: { mode: 'canvas', background: 'transparent' } };
    const props = setup([], { type: 'canvas', index: -1 }, canvasWith([]), extra);
    upload();
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(added(props).versions).toContain(added(props).originalFile);
    expect(inksOf(added(props).originalFile)![0][0]).toBe(first === 'Colour' ? '#ff0000' : '#000000');
  });

  const version = async (ink: string) => {
    const file = new File([ink], `${ink}.png`);
    rememberInks(file, [[ink, 9]]);
    return file;
  };

  it('starts a black picture and new text white on a dark product', async () => {
    dark = true;
    global.fetch = versionsServer() as never;
    const extra = limited(1);
    extra.layout = { ...extra.layout, printSheet: { mode: 'canvas', background: 'transparent' } };
    const props = setup([], { type: 'canvas', index: -1 }, canvasWith([]), extra);
    upload();
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(inksOf(added(props).originalFile)![0][0]).toBe('#ffffff');
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    fireEvent.click(screen.getByRole('button', { name: /Add New Text/ }));
    expect((props.debouncedRender as jest.Mock).mock.calls.at(-1)![0].overlays.at(-1).color).toBe('#ffffff');
  });

  it('switches the selected picture to another way of printing, or to the customer\'s own colour', async () => {
    global.fetch = versionsServer() as never;
    const [black, white] = [await version('#000000'), await version('#ffffff')];
    const picture = { type: 'image', id: 'p', source: 'local', src: 'blob:x', label: 'logo', x: 50, y: 50, width: 20, height: 20, rotation: 0, opacity: 1, originalFile: black, versions: [black, white] } as unknown as Overlay;
    const extra = limited(1);
    extra.layout = { ...extra.layout, printSheet: { mode: 'canvas', background: 'transparent' } };
    const props = setup([picture], { type: 'image', index: 0 }, canvasWith([picture]), extra);
    fireEvent.click(screen.getByRole('button', { name: 'White' }));
    expect(added(props).originalFile).toBe(white);
    fireEvent.change(screen.getByLabelText('Your own colour'), { target: { value: '#00aa00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use your colour' }));
    await waitFor(() => expect(added(props).versions).toHaveLength(3));
    const sent = (global.fetch as jest.Mock).mock.calls.at(-1)![1].body as FormData;
    expect(sent.get('recolour')).toBe('000000>00aa00');
    expect(added(props).originalFile).toBe(added(props).versions.at(-1));
  });

  it('offers any text colour where one ink prints on a product that is not white', () => {
    const text = { type: 'text', id: 't', text: 'Hi', x: 50, y: 50, fontSize: 40, color: '#000000' } as Overlay;
    const extra = limited(1);
    extra.layout = { ...extra.layout, printSheet: { mode: 'canvas', background: 'transparent' } };
    const props = setup([text], { type: 'text', index: 0 }, canvasWith([text]), extra);
    fireEvent.change(screen.getByLabelText('Text colour'), { target: { value: '#ff0000' } });
    expect((props.debouncedRender as jest.Mock).mock.calls[0][0].overlays[0].color).toBe('#ff0000');
  });

  it('adds nothing, and says so, when the picture could not be converted', async () => {
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ inks: null, art: null }), { status: 200 }));
    const extra = limited(2);
    const props = setup([], { type: 'canvas', index: -1 }, canvasWith([]), extra);
    upload();
    await waitFor(() => expect(extra.onUploadWarning).toHaveBeenCalledWith(expect.stringContaining('could not be prepared')));
    expect(props.debouncedRender).not.toHaveBeenCalled();
  });

  it('offers no text colour where only black prints, unless the text is not black yet', () => {
    const text = (color: string) => ({ type: 'text', id: 't', text: 'Hi', x: 50, y: 50, fontSize: 40, color }) as Overlay;
    const first = setup([text('#000000')], { type: 'text', index: 0 }, canvasWith([text('#000000')]), limited(1));
    expect(screen.queryByLabelText('Text colour')).toBeNull();
    first.unmount();
    setup([text('#ff0000')], { type: 'text', index: 0 }, canvasWith([text('#ff0000')]), limited(1));
    expect(screen.getByLabelText('Text colour')).toBeInTheDocument();
  });
});

it('covers the editor on a phone too while a picture converts', async () => {
  window.matchMedia = jest.fn(() => ({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() })) as never;
  global.fetch = jest.fn(() => new Promise<Response>(() => {}));
  setup([], { type: 'canvas', index: -1 }, canvasWith([]), {
    layout: { canvas: { width: 600, height: 400 }, frames: [], vectorOutput: true },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Uploads' }));
  fireEvent.change(screen.getByLabelText(/Add extra image/), { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
  expect(await screen.findByRole('status')).toHaveTextContent('line art');
});

describe('CanvasEditorSidebar — curved text (the Curve section)', () => {
  const ring = (over: Record<string, unknown> = {}) => ({
    type: 'arcText', id: 'r1', text: 'HELLO', x: 50, y: 50, radius: 30, centerAngle: 0, reading: 'cw', letterSpacing: 0,
    fontSize: 60, chosenFontSize: 60, fontFamily: 'Inter', color: '#000000', ...over,
  }) as Overlay;
  const layout = { canvas: { width: 1200, height: 1800, widthMm: 101.6 }, frames: [{ x: 0, y: 0, width: 1, height: 1 }] };
  const lastRendered = (props: CanvasEditorSidebarProps) => (props.debouncedRender as jest.Mock).mock.calls.at(-1)![0] as CanvasItem;

  it('offers no Curve section until the setting, the layout and the side allow it', () => {
    setup([], { type: 'frame', index: 0 }, canvasWith([]), { layout });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    expect(screen.getByRole('button', { name: /Add New Text/ })).toBeInTheDocument();   // the Text tab is showing
    expect(screen.queryByRole('button', { name: 'Add curved text' })).toBeNull();
  });

  it('offers Add curved text beside Add text when it is allowed', () => {
    setup([], { type: 'frame', index: 0 }, canvasWith([]), { layout, curveEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    expect(screen.getByRole('button', { name: 'Add text' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add curved text' })).toBeInTheDocument();
  });

  it('Add curved text puts a ring along the top, centred, inside the sheet, and selects it', async () => {
    const props = setup([], { type: 'frame', index: 0 }, canvasWith([]), { layout, curveEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add curved text' }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const added = lastRendered(props).overlays[0] as Extract<Overlay, { type: 'arcText' }>;
    expect(added).toMatchObject({ type: 'arcText', x: 50, y: 50, reading: 'cw', centerAngle: 0 });
    expect((added.radius / 100) * 1200 + 0.73 * added.fontSize).toBeLessThan(600);
    expect(props.setSelectedLayer).toHaveBeenCalledWith({ type: 'arcText', index: 0 });
    expect(props.pushUndo).toHaveBeenCalled();
  });

  it('a selected ring shows its settings: the text, size, Shape, Position and the three sliders', () => {
    setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    expect(screen.getByLabelText('Content')).toHaveValue('HELLO');
    for (const name of ['Radius', 'Letter spacing', 'Position on ring']) expect(screen.getByLabelText(name)).toBeInTheDocument();
    for (const name of ['Arc', 'Full circle', 'Outside', 'Middle', 'Inside']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Arc' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('a ring already in the design is still editable when the setting is off', () => {
    setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: false });
    expect(screen.getByLabelText('Content')).toHaveValue('HELLO');
  });

  it('changing the text saves it through shrink-to-fit', async () => {
    const props = setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'ACME STAMP CO' } });
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(lastRendered(props).overlays[0]).toMatchObject({ type: 'arcText', text: 'ACME STAMP CO', chosenFontSize: 60 });
  });

  it('Inside turns the letters to face the centre and moves them to the bottom, keeping text and size', async () => {
    const props = setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Inside' }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(lastRendered(props).overlays[0]).toMatchObject({ reading: 'ccw', centerAngle: 180, position: 'inside', text: 'HELLO', fontSize: 60, radius: 30 });
  });

  it('Full circle spreads the letters round the whole circle, and Arc puts the spacing back', async () => {
    const props = setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Full circle' }));
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    const spread = lastRendered(props).overlays[0] as Extract<Overlay, { type: 'arcText' }>;
    expect(spread.shape).toBe('full');
    expect(spread.letterSpacing).toBeGreaterThan(0.2);
    fireEvent.click(screen.getByRole('button', { name: 'Arc' }));
    expect((lastRendered(props).overlays[0] as Extract<Overlay, { type: 'arcText' }>)).toMatchObject({ shape: 'arc', letterSpacing: 0 });
  });

  it('the radius, spacing and position fields change the ring in their own units', async () => {
    const props = setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    fireEvent.change(screen.getByLabelText('Radius'), { target: { value: '33' } });
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(lastRendered(props).overlays[0]).toMatchObject({ radius: 33 });
    fireEvent.change(screen.getByLabelText('Letter spacing'), { target: { value: '25' } });
    expect(lastRendered(props).overlays[0]).toMatchObject({ letterSpacing: 0.25 });
    fireEvent.change(screen.getByLabelText('Position on ring'), { target: { value: '-90' } });
    expect(lastRendered(props).overlays[0]).toMatchObject({ centerAngle: -90 });
  });

  it('shows what is being typed in a field even while the ring refuses it for the moment', () => {
    setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    const radius = screen.getByLabelText('Radius') as HTMLInputElement;
    fireEvent.change(radius, { target: { value: '' } });
    expect(radius.value).toBe('');
    fireEvent.change(radius, { target: { value: '2' } });
    expect(radius.value).toBe('2');
  });

  it('leaves Indian-script letters out of a ring and says why, since the print takes English letters only', async () => {
    const props = setup([ring()], { type: 'arcText', index: 0 }, canvasWith([ring()]), { layout, curveEnabled: true });
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'ACME \u0928\u092E\u0938\u094D\u0924\u0947' } });
    await waitFor(() => expect(props.debouncedRender).toHaveBeenCalled());
    expect(lastRendered(props).overlays[0]).toMatchObject({ text: 'ACME ' });
    expect(await screen.findByText(/English letters for now/)).toBeInTheDocument();
  });

  it('adds no ring to a side that already holds the most curved letters, and says so', async () => {
    const full = [0, 1, 2, 3].map(i => ring({ id: `r${i}`, text: 'A'.repeat(100) }));
    const props = setup(full, { type: 'frame', index: 0 }, canvasWith(full), { layout, curveEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'Text' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add curved text' }));
    expect(await screen.findByText(/as many curved letters as it can print/)).toBeInTheDocument();
    expect(props.debouncedRender).not.toHaveBeenCalled();
  });

  it('warns, never blocks, below 9 pt', () => {
    setup([ring({ fontSize: 20, chosenFontSize: 20 })], { type: 'arcText', index: 0 }, canvasWith([ring({ fontSize: 20, chosenFontSize: 20 })]), { layout, curveEnabled: true });
    expect(screen.getByText(/under 9 pt/)).toBeInTheDocument();
  });

  it('says the letters were made smaller when they were', () => {
    const shrunk = ring({ fontSize: 44, chosenFontSize: 60 });
    setup([shrunk], { type: 'arcText', index: 0 }, canvasWith([shrunk]), { layout, curveEnabled: true });
    expect(screen.getByText(/made smaller \(44\)/)).toBeInTheDocument();
  });
});
