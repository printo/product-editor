import { hasWaitingPhoto, photosOnSide, sidesShareGeometry } from '../side-cards';
import type { CanvasItem, FrameState } from '../types';

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const frame = (over: Partial<FrameState> = {}): FrameState => ({
  id: 0, originalFile: null, fileName: '', fileSize: 0, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', ...over,
} as FrameState);
const card = (...frames: FrameState[]): CanvasItem => ({
  id: 0, frames, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
} as CanvasItem);

describe('photosOnSide', () => {
  it('lists the photos in card and print-area order', () => {
    const [a, b, c] = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
    const cards = [card(frame({ originalFile: a }), frame({ id: 1, originalFile: b })), card(frame({ originalFile: c }))];
    expect(photosOnSide(cards)).toEqual([a, b, c]);
  });

  it('leaves out a print area still waiting for its photo', () => {
    const a = photo('a.jpg');
    const cards = [card(frame({ fileId: 'f-1', fileName: 'x.jpg' }), frame({ id: 1, originalFile: a }))];
    expect(photosOnSide(cards)).toEqual([a]);
  });

  it('is empty for a side with no cards', () => {
    expect(photosOnSide([])).toEqual([]);
  });
});

describe('hasWaitingPhoto', () => {
  it('is true when a print area names a photo this device does not have', () => {
    expect(hasWaitingPhoto([card(frame({ fileId: 'f-1' }))])).toBe(true);
    expect(hasWaitingPhoto([card(frame({ fileName: 'x.jpg' }))])).toBe(true);
  });

  it('is false for photos that are here and for a blank print area', () => {
    expect(hasWaitingPhoto([card(frame({ originalFile: photo('a.jpg') }))])).toBe(false);
    expect(hasWaitingPhoto([card(frame())])).toBe(false);
    expect(hasWaitingPhoto([])).toBe(false);
  });
});

describe('sidesShareGeometry', () => {
  const canvas = { width: 1500, height: 1500, widthMm: 127, heightMm: 127, dpi: 300 };
  const frames = (id: string) => [{ id, x: 0, y: 0, width: 1, height: 1 }];

  it('is true for the same canvas and print areas, whatever the frames are named', () => {
    expect(sidesShareGeometry({ canvas, frames: frames('front') }, { canvas, frames: frames('back') })).toBe(true);
  });

  it('is true however the keys are ordered', () => {
    expect(sidesShareGeometry(
      { canvas, frames: [{ id: 'a', x: 0, y: 0, width: 1, height: 1 }] },
      { canvas: { dpi: 300, heightMm: 127, widthMm: 127, height: 1500, width: 1500 }, frames: [{ height: 1, width: 1, y: 0, x: 0 }] },
    )).toBe(true);
  });

  it('is false for another canvas size', () => {
    expect(sidesShareGeometry({ canvas, frames: frames('a') }, { canvas: { ...canvas, width: 1200, height: 900 }, frames: frames('a') })).toBe(false);
  });

  it('is false for print areas in other places or in another number', () => {
    expect(sidesShareGeometry({ canvas, frames: frames('a') }, { canvas, frames: [{ id: 'a', x: 0.1, y: 0, width: 0.9, height: 1 }] })).toBe(false);
    expect(sidesShareGeometry({ canvas, frames: frames('a') }, { canvas, frames: [...frames('a'), ...frames('b')] })).toBe(false);
  });

  it('is false for another print file or bleed', () => {
    expect(sidesShareGeometry({ canvas, frames: frames('a'), printSheet: { mode: 'canvas' } }, { canvas, frames: frames('a'), printSheet: { mode: 'bleed' } })).toBe(false);
    expect(sidesShareGeometry({ canvas, frames: [{ x: 0, y: 0, width: 1, height: 1, bleedMm: 0 }] }, { canvas, frames: [{ x: 0, y: 0, width: 1, height: 1, bleedMm: 3 }] })).toBe(false);
  });
});
