import {
  fillFrames, filesMatchCards, frameWithPhoto, framesToFill, hasOpenArea, isWaitingFrame, locateCard, photosOnCards, planPhotosOnCards, samePhotoFrame,
  withCardsSwapped, withoutCards,
} from '../card-photos';
import type { CanvasItem, FrameState } from '../types';

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const frame = (id: number, file: File | null, over: Partial<FrameState> = {}): FrameState =>
  ({ id, originalFile: file, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'cover', ...over });
const waiting = (id: number, fileId: string, name = `${fileId}.jpg`): FrameState => frame(id, null, { fileId, fileName: name, fileSize: 9 });
const card = (id: number, frames: FrameState[], over: Partial<CanvasItem> = {}): CanvasItem =>
  ({ id, frames, overlays: [], bgColor: '#ffffff', paperColor: '#ffffff', dataUrl: `data:${id}`, ...over });
/** The cards the page builds from a list: one per `perCard` photos, repeating the list to fill a card. */
const built = (files: File[], perCard = 1): CanvasItem[] =>
  Array.from({ length: Math.ceil(files.length / perCard) }, (_, c) =>
    card(c, Array.from({ length: perCard }, (_, f) => frame(f, files[(c * perCard + f) % files.length]))));

const a = photo('a.jpg');
const b = photo('b.jpg');
const c = photo('c.jpg');

describe('isWaitingFrame', () => {
  it('is a print area the design says holds a photo this device does not have', () => {
    expect(isWaitingFrame(waiting(0, 'f-1'))).toBe(true);
    expect(isWaitingFrame(frame(0, null, { fileName: 'a.jpg' }))).toBe(true);
    expect(isWaitingFrame(frame(0, a, { fileId: 'f-1' }))).toBe(false);
    expect(isWaitingFrame(frame(0, null))).toBe(false);
  });
});

describe('photosOnCards', () => {
  it('lists every photo in card and print-area order, repeats included, and nothing for a waiting print area', () => {
    const cards = [card(0, [frame(0, a), frame(1, b)]), card(1, [waiting(0, 'f-9')]), card(2, [frame(0, a)])];
    expect(photosOnCards(cards)).toEqual([a, b, a]);
    expect(photosOnCards([])).toEqual([]);
  });

  it('leaves out an automatic repeat, unless the photo it repeats has gone', () => {
    const last = card(1, [frame(0, c), frame(1, a, { autoRepeat: true })]);
    expect(photosOnCards([card(0, [frame(0, a), frame(1, b)]), last])).toEqual([a, b, c]);
    expect(photosOnCards([last])).toEqual([c, a]);
  });
});

describe('filesMatchCards', () => {
  it('holds for cards built from the list: one photo a card, a collage, a photo repeated across a sheet, repeats to fill an order', () => {
    expect(filesMatchCards([a, b, c], built([a, b, c]), 1)).toBe(true);
    expect(filesMatchCards([a, b, c, a], built([a, b, c, a], 2), 2)).toBe(true);
    expect(filesMatchCards([a], built([a], 6), 6)).toBe(true);
    expect(filesMatchCards([a, a, a], built([a, a, a]), 1)).toBe(true);
    expect(filesMatchCards([], [], 1)).toBe(true);
  });

  it('fails when a card is waiting for its photo, whatever the list holds', () => {
    const cards = [card(0, [frame(0, a)]), card(1, [waiting(0, 'f-2')]), card(2, [frame(0, c)])];
    // What a restore leaves: the photos that came back, packed together.
    expect(filesMatchCards([a, c], cards, 1)).toBe(false);
    expect(filesMatchCards([], [card(0, [waiting(0, 'f-1')])], 1)).toBe(false);
  });

  it('fails when the list and the cards differ in number, order or photo, or the list has a hole', () => {
    expect(filesMatchCards([a, b], built([a, b, c]), 1)).toBe(false);
    expect(filesMatchCards([b, a], built([a, b]), 1)).toBe(false);
    expect(filesMatchCards([a, photo('b.jpg')], built([a, b]), 1)).toBe(false);
    expect(filesMatchCards([a], [card(0, [])], 1)).toBe(false);
    const holed: File[] = [];
    holed[1] = b;
    expect(filesMatchCards(holed, [card(0, []), card(1, [frame(0, b)])], 1)).toBe(false);
  });
});

describe('framesToFill', () => {
  it('is the print area asked for', () => {
    expect(framesToFill(card(0, [frame(0, a), frame(1, b)]), 1)).toEqual([1]);
    expect(framesToFill(card(0, [waiting(0, 'f-1'), waiting(1, 'f-2')]), 0)).toEqual([0]);
  });

  it('and every other one on the card showing the same photo, on the device or not', () => {
    expect(framesToFill(card(0, [frame(0, a), frame(1, b), frame(2, a)]), 0)).toEqual([0, 2]);
    expect(framesToFill(card(0, [waiting(0, 'f-1'), waiting(1, 'f-2'), waiting(2, 'f-1')]), 2)).toEqual([0, 2]);
    // No stored id (the browser could not keep the photo): the name and size tell them apart.
    const noId = (id: number, name: string) => frame(id, null, { fileName: name, fileSize: 9 });
    expect(framesToFill(card(0, [noId(0, 'a.jpg'), noId(1, 'b.jpg'), noId(2, 'a.jpg')]), 0)).toEqual([0, 2]);
  });

  it('is empty when the card has no print area there', () => {
    expect(framesToFill(card(0, []), 0)).toEqual([]);
  });
});

describe('frameWithPhoto', () => {
  it('takes the new photo with its turn and crop, keeps what is the card’s, and drops the stored id', () => {
    const old = frame(1, null, { fileId: 'f-1', fileName: 'a.jpg', fileSize: 9, fitMode: 'contain', fillStyle: 'blur', offset: { x: 9, y: 9 }, scale: 2, rotation: 180 });
    const placed = frame(1, b, { fileName: 'b.jpg', fileSize: 1, fitMode: 'cover', fillStyle: undefined, offset: { x: 3, y: 4 }, rotation: 90 });
    const next = frameWithPhoto(old, placed);
    expect(next).toEqual({
      id: 1, originalFile: b, fileName: 'b.jpg', fileSize: 1, offset: { x: 3, y: 4 }, scale: 1, rotation: 90,
      fitMode: 'contain', fillStyle: 'blur',
    });
    expect('fileId' in next).toBe(false);
    expect(old.fileId).toBe('f-1');
  });
});

describe('fillFrames', () => {
  const place = jest.fn(async (slot: number, _old: FrameState | null) => frame(slot, b, { fileName: 'b.jpg', rotation: 90 }));
  beforeEach(() => place.mockClear());

  it('fills the print area and leaves the card’s others as the very objects they were', async () => {
    const before = card(0, [frame(0, a), waiting(1, 'f-2')]);
    const frames = await fillFrames(before, 1, place);
    expect(frames[0]).toBe(before.frames[0]);
    expect(frames[1]).toMatchObject({ id: 1, originalFile: b, rotation: 90 });
    expect(place).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledWith(1, before.frames[1]);
    expect(before.frames[1].originalFile).toBeNull();
  });

  it('places the photo once for each copy, in that print area’s own place', async () => {
    const frames = await fillFrames(card(0, [waiting(0, 'f-1'), frame(1, a), waiting(2, 'f-1')]), 0, place);
    expect(frames.map(f => f.originalFile)).toEqual([b, a, b]);
    expect(place.mock.calls.map(call => call[0])).toEqual([0, 2]);
  });

  it('one pick into a photo and its automatic repeat stays one photo', async () => {
    const auto = { autoRepeat: true };
    const listed = async (...frames: FrameState[]) => photosOnCards([card(0, await fillFrames(card(0, frames), 0, place))]);
    expect(await listed(frame(0, a), frame(1, a, auto))).toEqual([b]);
    expect(await listed(waiting(0, 'f-1'), { ...waiting(1, 'f-1'), ...auto })).toEqual([b]);
    // A repeat the customer chose still counts.
    expect(await listed(frame(0, a), frame(1, a))).toEqual([b, b]);
  });

  it('gives a card with no print area there its first free one', async () => {
    expect((await fillFrames(card(0, []), 0, place)).map(f => f.id)).toEqual([0]);
    expect(place).toHaveBeenLastCalledWith(0, null);
    // Print area 1 is taken: the new photo is print area 0, and the frames stay in order.
    expect((await fillFrames(card(0, [frame(1, a)]), 4, place)).map(f => [f.id, f.originalFile])).toEqual([[0, b], [1, a]]);
  });
});

describe('samePhotoFrame', () => {
  it('is the same file, or the same missing photo by stored id, else by name and size', () => {
    expect(samePhotoFrame(frame(0, a), frame(1, a))).toBe(true);
    expect(samePhotoFrame(frame(0, a), frame(1, b))).toBe(false);
    expect(samePhotoFrame(waiting(0, 'f-1'), waiting(3, 'f-1'))).toBe(true);
    expect(samePhotoFrame(waiting(0, 'f-1'), waiting(0, 'f-2'))).toBe(false);
    expect(samePhotoFrame(frame(0, null, { fileName: 'a.jpg', fileSize: 9 }), frame(1, null, { fileName: 'a.jpg', fileSize: 9 }))).toBe(true);
    expect(samePhotoFrame(frame(0, null, { fileName: 'a.jpg', fileSize: 9 }), frame(1, null, { fileName: 'a.jpg', fileSize: 10 }))).toBe(false);
  });

  it('is never true for a photo on this device against one that is not, or for two empty print areas', () => {
    expect(samePhotoFrame(frame(0, a, { fileId: 'f-1' }), waiting(0, 'f-1'))).toBe(false);
    expect(samePhotoFrame(frame(0, null), frame(1, null))).toBe(false);
  });
});

describe('locateCard', () => {
  const cards = () => [card(0, [frame(0, a)]), card(1, [waiting(0, 'f-2')]), card(2, [frame(0, c)])];

  it('is the card itself, where it was or where it has moved to', () => {
    const list = cards();
    expect(locateCard(list, list[1], 1, list[1].frames[0])).toBe(1);
    expect(locateCard(withCardsSwapped(list, 1, 2), list[1], 1, list[1].frames[0])).toBe(2);
    expect(locateCard(withoutCards(list, new Set([0])), list[1], 1, list[1].frames[0])).toBe(0);
  });

  it('is found by the photo it was asked for when the card object has been replaced (a thumbnail put on)', () => {
    const list = cards();
    const asked = list[1];
    const redrawn = list.map(x => ({ ...x, dataUrl: 'data:new' }));
    expect(locateCard(redrawn, asked, 1, asked.frames[0])).toBe(1);
    expect(locateCard(withoutCards(redrawn, new Set([0])), asked, 1, asked.frames[0])).toBe(0);
  });

  it('picks the nearest of several cards showing the same photo, and -1 when none does', () => {
    const twin = (id: number) => card(id, [waiting(0, 'f-2')]);
    const list = [twin(0), twin(1), twin(2), twin(3)];
    const asked = card(9, [waiting(0, 'f-2')]);
    expect(locateCard(list, asked, 3, asked.frames[0])).toBe(3);
    expect(locateCard(list, asked, 0, asked.frames[0])).toBe(0);
    expect(locateCard([card(0, [frame(0, a)])], asked, 0, asked.frames[0])).toBe(-1);
    expect(locateCard([], asked, 0, asked.frames[0])).toBe(-1);
  });

  it('finds a card that has no print area to match by only where it was, if it is still blank', () => {
    const blank = card(0, []);
    const list = [card(0, [frame(0, a)]), card(1, [])];
    expect(locateCard(list, blank, 1, undefined)).toBe(1);
    expect(locateCard(list, blank, 0, undefined)).toBe(-1);
  });
});

describe('planPhotosOnCards', () => {
  const [n, m] = [photo('n.jpg'), photo('m.jpg')];
  const never = () => false;
  const plan = (cards: CanvasItem[], photos: File[], isArriving: (f: FrameState) => boolean = never) => {
    const { placed, rest } = planPhotosOnCards(cards, photos, isArriving);
    return { placed: placed.map(p => [...p].map(([i, f]) => `${i}:${f.name}`)), rest: rest.map(f => f.name) };
  };

  it('fills an empty area first, then takes a repeat’s place, and leaves the rest for new cards', () => {
    const cards = [card(0, [frame(0, a), frame(1, a)]), card(1, [frame(0, null), frame(1, b)])];
    expect(plan(cards, [n, m, c])).toEqual({ placed: [['1:m.jpg'], ['0:n.jpg']], rest: ['c.jpg'] });
  });

  it('fills a card with none of its photos here, every copy of the lost photo with one pick', () => {
    expect(plan([card(0, [waiting(0, 'f-1'), waiting(1, 'f-1')])], [n])).toEqual({ placed: [['0:n.jpg', '1:n.jpg']], rest: [] });
  });

  it('takes the place of an automatic repeat of a lost photo, not the lost photo’s own, nor one on its way', () => {
    const cards = [card(0, [waiting(0, 'f-1'), frame(1, b)]), card(1, [frame(0, c), { ...waiting(1, 'f-1'), autoRepeat: true }])];
    expect(plan(cards, [n, m])).toEqual({ placed: [[], ['1:n.jpg']], rest: ['m.jpg'] });
    expect(plan(cards, [n], () => true)).toEqual({ placed: [[], []], rest: ['n.jpg'] });
  });

  it('leaves an area waiting beside a photo, and one whose photo is on its way', () => {
    const cards = [card(0, [frame(0, a), waiting(1, 'f-1')]), card(1, [waiting(0, 'f-2')])];
    expect(plan(cards, [n], f => f.fileId === 'f-2')).toEqual({ placed: [[], []], rest: ['n.jpg'] });
  });

  it('is for cards with an area the list cannot name, not for a blank design', () => {
    expect(hasOpenArea([card(0, [frame(0, a), frame(1, null)])])).toBe(true);
    expect(hasOpenArea([card(0, [waiting(0, 'f-1')])])).toBe(true);
    expect(hasOpenArea([card(0, [frame(0, null), frame(1, null)])])).toBe(false);
    expect(hasOpenArea(built([a, b]))).toBe(false);
  });
});

describe('withoutCards and withCardsSwapped', () => {
  const cards = () => [card(0, [frame(0, a)]), card(1, [waiting(0, 'f-2')], { overlays: ['text' as never] }), card(2, [frame(0, c)])];

  it('takes one card away; the others are the very objects they were', () => {
    const before = cards();
    const after = withoutCards(before, new Set([1]));
    expect(after).toEqual([before[0], before[2]]);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[2]);
    expect(before).toHaveLength(3);
  });

  it('changes two cards’ places, each whole and unchanged', () => {
    const before = cards();
    const after = withCardsSwapped(before, 0, 1);
    expect(after[0]).toBe(before[1]);
    expect(after[1]).toBe(before[0]);
    expect(after[2]).toBe(before[2]);
    expect(after[0]).toMatchObject({ overlays: ['text'], dataUrl: 'data:1', frames: [{ fileId: 'f-2' }] });
  });

  it('leaves the cards alone for a card that is not there, or the same card twice', () => {
    const before = cards();
    expect(withCardsSwapped(before, 0, 7)).toEqual(before);
    expect(withCardsSwapped(before, 1, 1)).toEqual(before);
  });
});
