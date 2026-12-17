import { cardForSide, hasWaitingPhoto, sideFilesFor, sidesShareGeometry } from '../side-cards';
import { filesAreOnCards } from '../files-on-cards';
import type { LayoutTemplate } from '../layout-template';
import type { CanvasItem, FrameState, Overlay } from '../types';

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const frame = (over: Partial<FrameState> = {}): FrameState => ({
  id: 0, originalFile: null, fileName: '', fileSize: 0, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', ...over,
} as FrameState);
const card = (...frames: FrameState[]): CanvasItem => ({
  id: 0, frames, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null,
} as CanvasItem);

describe('sideFilesFor', () => {
  it('lists the photos in card and print-area order', () => {
    const [a, b, c] = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')];
    const cards = [card(frame({ originalFile: a }), frame({ id: 1, originalFile: b })), card(frame({ originalFile: c }))];
    expect(sideFilesFor(cards)).toEqual([a, b, c]);
  });

  it('lists a photo once however many print areas show it', () => {
    const a = photo('a.jpg');
    const cards = [card(frame({ originalFile: a }), frame({ id: 1, originalFile: a })), card(frame({ originalFile: a }))];
    expect(sideFilesFor(cards)).toEqual([a]);
  });

  it('leaves out a print area still waiting for its photo', () => {
    const a = photo('a.jpg');
    const cards = [card(frame({ fileId: 'f-1', fileName: 'x.jpg' }), frame({ id: 1, originalFile: a }))];
    expect(sideFilesFor(cards)).toEqual([a]);
  });

  it('is empty for a side with no cards', () => {
    expect(sideFilesFor([])).toEqual([]);
  });

  // The page builds cards from its photo list unless the list is marked as
  // already on them. A side set to an unmarked list is rebuilt from it on the
  // next switch to that side, and a card still waiting for a photo (it has no
  // entry in the list) is dropped, with the print area after it moved up.
  it('marks the list as already on the cards, so setting it never rebuilds them', () => {
    const cards = [card(frame({ fileId: 'f-1', fileName: 'x.jpg' }), frame({ id: 1, originalFile: photo('a.jpg') }))];
    expect(filesAreOnCards(sideFilesFor(cards))).toBe(true);
    expect(filesAreOnCards([...sideFilesFor(cards)])).toBe(false);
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

describe('cardForSide', () => {
  const front = { key: 'front', def: {} };
  const back = { key: 'back', def: {} };
  const text = (id: string, over: Record<string, unknown> = {}): Overlay => ({
    type: 'text', id, text: id, x: 50, y: 10, fontSize: 40, color: '#000000', fontFamily: 'Inter', textAlign: 'center', rotation: 0, ...over,
  } as Overlay);
  const template: LayoutTemplate = {
    id: 'tpl-1', layoutName: 'two_sided', displayName: 'Two sided', thumbnailUrl: null,
    decoration: { surfaces: {
      front: { bgColor: '#ffe0e0', paperColor: '#fff0f0', overlays: [text('FRONT DECOR')] },
      back: { bgColor: '#e0e0ff', paperColor: '#f0f0ff', overlays: [text('BACK DECOR')] },
    } },
  };
  // A card as the front of a customer's design has it: the template's front
  // decoration and colours, plus what the customer added.
  const frontCard = (over: Partial<CanvasItem> = {}): CanvasItem => ({
    ...card(frame({ originalFile: photo('a.jpg') })),
    overlays: [text('FRONT DECOR', { templateId: 'tpl-1' }), text('Happy birthday')],
    bgColor: '#ffe0e0', paperColor: '#fff0f0', ...over,
  });
  const texts = (c: CanvasItem) => c.overlays.map(o => (o.type === 'text' ? o.text : o.id));

  it('is the card itself when there is no template', () => {
    const c = frontCard();
    expect(cardForSide(c, front, back, null)).toBe(c);
  });

  it('leaves the side\'s own decoration behind and takes the other side\'s', () => {
    const moved = cardForSide(frontCard(), front, back, template);
    expect(texts(moved)).toEqual(['BACK DECOR', 'Happy birthday']);
    expect(moved.overlays[0].templateId).toBe('tpl-1');
    expect(moved.bgColor).toBe('#e0e0ff');
    expect(moved.paperColor).toBe('#f0f0ff');
  });

  it('keeps the photo and its edits', () => {
    const c = frontCard();
    const moved = cardForSide(c, front, back, template);
    expect(moved.frames).toBe(c.frames);
  });

  it('keeps a colour the customer chose', () => {
    const moved = cardForSide(frontCard({ bgColor: '#123456' }), front, back, template);
    expect(moved.bgColor).toBe('#123456');
    expect(moved.paperColor).toBe('#f0f0ff');
  });

  it('keeps a template overlay the customer edited', () => {
    const edited = text('FRONT DECOR', { templateId: 'tpl-1', templateEdited: true });
    const moved = cardForSide(frontCard({ overlays: [edited, text('Happy birthday')] }), front, back, template);
    expect(texts(moved)).toEqual(['BACK DECOR', 'FRONT DECOR', 'Happy birthday']);
  });

  it('moves both ways: what the back brings goes to the front', () => {
    const moved = cardForSide({ ...frontCard(), overlays: [text('BACK DECOR', { templateId: 'tpl-1' })], bgColor: '#e0e0ff', paperColor: '#f0f0ff' }, back, front, template);
    expect(texts(moved)).toEqual(['FRONT DECOR']);
    expect(moved.bgColor).toBe('#ffe0e0');
  });
});

describe('cardForSide — onto a page of another shape', () => {
  const side = (key: string, width: number, height: number) => ({ key, def: { canvas: { width, height }, frames: [] } }) as never;
  // A 2:3 picture 360×540 px on a square page.
  const picture = { id: 'i', type: 'image', x: 50, y: 50, width: 30, height: 45 };
  const words = { id: 't', type: 'text', text: 'Hi', x: 50, y: 50, fontSize: 60 };
  const card = { id: 0, frames: [], overlays: [picture, words], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: null } as never;
  const moved = (w: number, h: number) => cardForSide(card, side('a', 1200, 1200), side('b', w, h), null).overlays as never as Array<{ width: number; height: number }>;

  it.each([[1800, 1200], [1200, 1800], [600, 400]])('keeps a picture’s shape on %s×%s, and swapping back gives its size back', (w, h) => {
    const [o, t] = moved(w, h);
    expect((o.width * w) / (o.height * h)).toBeCloseTo(360 / 540, 3);
    expect(t).toBe(words);
    const [back] = cardForSide({ id: 0, overlays: [o] } as never, side('b', w, h), side('a', 1200, 1200), null).overlays as never as Array<{ width: number; height: number }>;
    expect(back.width).toBeCloseTo(picture.width, 2);
    expect(back.height).toBeCloseTo(picture.height, 2);
  });

  it('leaves the card alone on a page of the same size', () => {
    expect(cardForSide(card, side('a', 1200, 1200), side('b', 1200, 1200), null)).toBe(card);
  });
});
