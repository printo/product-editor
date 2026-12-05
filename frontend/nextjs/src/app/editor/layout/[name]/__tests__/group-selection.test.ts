import {
  GROUP_REFUSED_TEXT, groupAlignShift, groupAlignments, groupIndices, groupRefusal, placesOf, shiftOverlays, splitGroupMembers,
} from '../group-selection';
import type { Overlay } from '../types';

const text = (id: string, x: number, y: number): Overlay => ({
  type: 'text', id, text: id, x, y, fontSize: 60, color: '#000000', fontFamily: 'Inter', textAlign: 'center', rotation: 12,
});
const image = (id: string, x: number, y: number, label = `${id}.png`): Extract<Overlay, { type: 'image' }> => ({
  type: 'image', id, source: 'local', src: `blob:${id}`, label, x, y, width: 20, height: 10, rotation: 0, opacity: 1,
});
const shape = (id: string, x: number, y: number): Overlay => ({
  type: 'shape', id, shapeType: 'rect', x, y, width: 20, height: 10, rotation: 0, fill: '#ff0000', stroke: '#000000', strokeWidth: 0, opacity: 1,
});

// A card with a template's full-page artwork under the customer's own items.
const overlays: Overlay[] = [
  { ...image('art', 0, 0, 'Artwork'), source: 'clipart', width: 100, height: 100 },
  text('hello', 50, 20),
  image('logo', 10.5, 60),
  shape('box', 30, 30),
];

describe('who may be selected together', () => {
  it('text, extra images, icons and shapes may', () => {
    expect(groupRefusal({ __fabricEditor: 'text', __overlayIdx: 1 }, overlays)).toBeNull();
    expect(groupRefusal({ __fabricEditor: 'image', __overlayIdx: 2 }, overlays)).toBeNull();
    expect(groupRefusal({ __fabricEditor: 'shape', __overlayIdx: 3 }, overlays)).toBeNull();
  });

  it('the main photo may not: it slides inside its print area, not across the page', () => {
    expect(groupRefusal({ __fabricEditor: 'frame' }, overlays)).toBe('mainPhoto');
  });

  it('a template’s full-page artwork may not: every drag box would pick it up', () => {
    expect(groupRefusal({ __fabricEditor: 'image', __overlayIdx: 0 }, overlays)).toBe('artwork');
  });

  it('nothing the editor draws for itself may (a fill, a guide, an item that is gone)', () => {
    expect(groupRefusal({ __fabricEditor: 'frameFill' }, overlays)).toBe('other');
    expect(groupRefusal({}, overlays)).toBe('other');
    expect(groupRefusal({ __fabricEditor: 'text', __overlayIdx: 9 }, overlays)).toBe('other');
  });

  it('splits a selection into what stays together and what is left out', () => {
    const photo = { __fabricEditor: 'frame' as const, name: 'photo' };
    const art = { __fabricEditor: 'image' as const, __overlayIdx: 0, name: 'art' };
    const hello = { __fabricEditor: 'text' as const, __overlayIdx: 1, name: 'hello' };
    const logo = { __fabricEditor: 'image' as const, __overlayIdx: 2, name: 'logo' };
    const { keep, drop } = splitGroupMembers([photo, art, hello, logo], overlays);
    expect(keep.map(o => o.name)).toEqual(['hello', 'logo']);
    expect(drop.map(o => o.name)).toEqual(['photo', 'art']);
  });

  it('says what cannot join and what still can, in the customer’s words', () => {
    for (const message of Object.values(GROUP_REFUSED_TEXT)) {
      expect(message).toMatch(/^Select the (main photo|artwork) on its own\. /);
      expect(message).toMatch(/Text, extra images and icons can be selected together\.$/);
      expect(message.split(' ').length).toBeLessThanOrEqual(16);
      expect(message).not.toMatch(/overlay|print area/i);
    }
  });
});

describe('a group is held by its items’ ids', () => {
  it('finds them wherever they are in the list now, bottom to top', () => {
    expect(groupIndices(overlays, ['box', 'hello'])).toEqual([1, 3]);
    const reordered = [overlays[3], overlays[0], overlays[2], overlays[1]];
    expect(groupIndices(reordered, ['box', 'hello'])).toEqual([0, 3]);
  });

  it('is no group once fewer than two of them are left', () => {
    expect(groupIndices(overlays, ['box', 'deleted'])).toEqual([]);
    expect(groupIndices(overlays, ['box'])).toEqual([]);
    expect(groupIndices(overlays, ['box', 'box'])).toEqual([]);
    expect(groupIndices(overlays, [])).toEqual([]);
  });
});

describe('a group moves as one block', () => {
  it('adds the same distance to each member and leaves everything else as it was', () => {
    const moved = shiftOverlays(overlays, placesOf(overlays, [1, 2]), 4.2, -7.5);
    expect(moved[1]).toEqual({ ...overlays[1], x: 54.2, y: 12.5 });
    expect(moved[2]).toEqual({ ...overlays[2], x: 14.7, y: 52.5 });
    // Not in the group: the very same objects.
    expect(moved[0]).toBe(overlays[0]);
    expect(moved[3]).toBe(overlays[3]);
  });

  it('keeps the arrangement exactly: the shift is rounded once, not each member’s place', () => {
    const odd = [text('a', 12.34, 40.06), text('b', 47.91, 70.02)];
    const moved = shiftOverlays(odd, placesOf(odd, [0, 1]), 3.14159, 2.71828);
    expect(moved[0].x).toBe(15.48);
    expect(moved[1].x).toBe(51.05);
    expect(moved[1].x - moved[0].x).toBeCloseTo(47.91 - 12.34, 10);
    expect(moved[1].y - moved[0].y).toBeCloseTo(70.02 - 40.06, 10);
  });

  it('moves from where the group was formed, so a second move before the design lands is not lost', () => {
    const formedAt = placesOf(overlays, [1, 3]);
    const first = shiftOverlays(overlays, formedAt, 5, 0);
    // The second release reads the first move's design or the one before it: the answer is the same.
    expect(shiftOverlays(first, formedAt, 12, 3)[1]).toEqual(shiftOverlays(overlays, formedAt, 12, 3)[1]);
  });

  it('a shift too small to save changes nothing', () => {
    const moved = shiftOverlays(overlays, placesOf(overlays, [1, 2]), 0.004, -0.004);
    expect(moved[1].x).toBe(overlays[1].x);
    expect(moved[2].y).toBe(overlays[2].y);
  });
});

describe('a Position button moves the group’s box to that edge of the page, or its middle', () => {
  const box = { left: 20, top: 30, width: 40, height: 10 };

  it.each([
    ['left', { dx: -20, dy: 0 }],
    ['center', { dx: 10, dy: 0 }],
    ['right', { dx: 40, dy: 0 }],
    ['top', { dx: 0, dy: -30 }],
    ['middle', { dx: 0, dy: 15 }],
    ['bottom', { dx: 0, dy: 60 }],
  ] as const)('%s', (key, shift) => {
    expect(groupAlignShift(box, key)).toEqual(shift);
  });
});

describe('which Position buttons a group offers', () => {
  it('all six for images, icons and shapes', () => {
    expect(groupAlignments(overlays, [2, 3])).toEqual(['left', 'center', 'right', 'top', 'middle', 'bottom']);
  });
  it('centre and middle only once a text is in it, as for a single text', () => {
    expect(groupAlignments(overlays, [1, 2])).toEqual(['center', 'middle']);
  });
});
