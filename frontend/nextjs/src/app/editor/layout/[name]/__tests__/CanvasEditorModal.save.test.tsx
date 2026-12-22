/**
 * Save changes redraws the card the way every other card is drawn.
 *
 * Until 2026-11-22 it asked for an export-style render without masks, so on a
 * mug or a photo frame the frame picture vanished from the card after a save
 * and only came back on a refresh or a quick action.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CanvasEditorModal, type CanvasEditorModalProps } from '../CanvasEditorModal';
import { renderCanvas } from '../fabric-renderer';
import type { CanvasItem } from '../types';

jest.mock('../fabric-renderer', () => ({
  renderCanvas: jest.fn(async () => 'data:image/png;base64,U0FWRUQ='),
  calculateSmartCropOffsets: jest.fn(async () => ({ x: 0, y: 0 })),
}));
jest.mock('next/dynamic', () => () => () => null);
jest.mock('@/lib/use-is-phone', () => ({ useIsPhone: () => false }));
jest.mock('../CanvasEditorSidebar', () => ({
  CanvasEditorSidebar: ({ handleSaveChanges, onUploadWarning }: {
    handleSaveChanges: () => void; onUploadWarning: (message: string) => void;
  }) => (
    <>
      <button onClick={handleSaveChanges}>Save changes</button>
      <button onClick={() => onUploadWarning('IMG_1.HEIC was not added')}>Fail an upload</button>
    </>
  ),
}));

const layout = { name: 'mug', frameMaskUrl: '/api/layouts/masks/mug_mask_abc.png' };
const card = { frames: [], overlays: [], dataUrl: 'data:old' } as unknown as CanvasItem;

function props(over: Partial<CanvasEditorModalProps> = {}): CanvasEditorModalProps {
  return {
    activeCanvasIdx: 0,
    editingCanvas: card,
    canvases: [card],
    layout,
    globalFitMode: 'contain' as CanvasEditorModalProps['globalFitMode'],
    selectedFonts: [],
    apiBase: '/api',
    getAuthHeaders: () => ({}),
    setEditingCanvas: jest.fn(),
    setCanvases: jest.fn(),
    setFiles: jest.fn(),
    setError: jest.fn(),
    onClose: jest.fn(),
    onOpenCanvas: jest.fn(),
    getFileUrl: () => 'blob:x',
    loadGoogleFont: jest.fn(),
    skipNextGenerateRef: { current: false },
    expandPdfPages: async files => files,
    ...over,
  };
}

describe('CanvasEditorModal: Save changes', () => {
  it('redraws the card as a thumbnail, with the frame picture', async () => {
    const p = props();
    render(<CanvasEditorModal {...p} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
    expect(renderCanvas).toHaveBeenCalledTimes(1);
    const [item, usedLayout, , options] = (renderCanvas as jest.Mock).mock.calls[0];
    expect(item).toBe(card);
    expect(usedLayout).toBe(layout);
    // No isExport and no includeMask:false: either one drops the frame picture.
    expect(options).toEqual({ thumbnail: true });
    expect(p.setCanvases).toHaveBeenCalledWith([
      expect.objectContaining({ dataUrl: 'data:image/png;base64,U0FWRUQ=' }),
    ]);
  });
});

describe('CanvasEditorModal: a picked file that could not be added', () => {
  it('puts the reason in the middle of the screen', async () => {
    render(<CanvasEditorModal {...props()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Fail an upload' }));
    const toast = screen.getByTestId('toast');
    expect(toast).toHaveTextContent('IMG_1.HEIC was not added');
    expect(toast.parentElement).toHaveClass('top-1/2', 'left-1/2', '-translate-x-1/2', '-translate-y-1/2');
  });
});

describe('pictures drawn on an editor canvas', () => {
  // A picture loaded without crossOrigin from another address (the mask CDN)
  // taints the canvas: every toDataURL then throws a SecurityError, which is
  // what production alerted on for every mug and photo-frame edit.
  it.each(['FabricEditor.tsx', 'fabric-renderer.ts', 'CanvasEditorModal.tsx'])(
    '%s loads every picture with crossOrigin',
    file => {
      const source = readFileSync(join(__dirname, '..', file), 'utf8');
      const loads = source.split('\n').filter(line => /\.fromURL\(|\.setSrc\(/.test(line));
      expect(loads.length).toBeGreaterThan(0);
      for (const line of loads) expect(line).toContain("crossOrigin: 'anonymous'");
    },
  );
});

describe('CanvasEditorModal: two curved texts that run into each other', () => {
  const ring = (over: Record<string, unknown>) => ({
    type: 'arcText', id: 'a', text: 'ACME STAMP COMPANY', x: 50, y: 50, radius: 30, centerAngle: 0, reading: 'cw',
    letterSpacing: 0, fontSize: 60, chosenFontSize: 60, fontFamily: 'Inter', color: '#000000', ...over,
  });
  const ringLayout = { name: 'stamp', canvas: { width: 1000, height: 1000, widthMm: 84.67 } };
  const withRings = (rings: Array<Record<string, unknown>>) =>
    ({ frames: [], overlays: rings, dataUrl: 'data:old' } as unknown as CanvasItem);

  it('warns, and still saves and closes (it never blocks)', async () => {
    // Two lines on the same circle and band, both reading round the top, their angles overlapping.
    const colliding = withRings([ring({ id: 'a' }), ring({ id: 'b', centerAngle: 20, text: 'SECOND LINE' })]);
    const p = props({ editingCanvas: colliding, canvases: [colliding], layout: ringLayout, onWarn: jest.fn() });
    render(<CanvasEditorModal {...p} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
    expect(p.onWarn).toHaveBeenCalledWith(expect.stringMatching(/run into each other/));
    expect(p.setCanvases).toHaveBeenCalled();
  });

  it('says nothing for a top line and a bottom line that only stop next to each other', async () => {
    const apart = withRings([
      ring({ id: 'a', text: 'TOP' }),
      ring({ id: 'b', text: 'BOTTOM', centerAngle: 180, reading: 'ccw', radius: 30 + (0.73 * 60 / 1000) * 100 }),
    ]);
    const p = props({ editingCanvas: apart, canvases: [apart], layout: ringLayout, onWarn: jest.fn() });
    render(<CanvasEditorModal {...p} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
    expect(p.onWarn).not.toHaveBeenCalled();
  });

  it('says nothing for one ring, or for none', async () => {
    const one = withRings([ring({})]);
    const p = props({ editingCanvas: one, canvases: [one], layout: ringLayout, onWarn: jest.fn() });
    render(<CanvasEditorModal {...p} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
    expect(p.onWarn).not.toHaveBeenCalled();
  });
});
