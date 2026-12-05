import fs from 'node:fs';
import path from 'node:path';
import { objectForLayer } from '../fabric-selection';

type Marked = Parameters<typeof objectForLayer>[0][number] & { name: string };

// The canvas as the editor stacks it for one print area in Fit with Blur
// Effect and two added layers: everything a print area draws carries its
// index, and the fill sits directly under the photo.
const stack: Marked[] = [
  { name: 'background' },
  { name: 'fill', __fabricEditor: 'frameFill', __frameIdx: 0 },
  { name: 'photo', __fabricEditor: 'frame', __frameIdx: 0 },
  { name: 'caption', __fabricEditor: 'frameCaption', __frameIdx: 0 },
  { name: 'green guide', __frameIdx: 0 },
  { name: 'bleed strip', __frameIdx: 0 },
  { name: 'bleed line', __frameIdx: 0 },
  { name: 'second fill', __fabricEditor: 'frameFill', __frameIdx: 1 },
  { name: 'second photo', __fabricEditor: 'frame', __frameIdx: 1 },
  { name: 'paper' },
  { name: 'text', __fabricEditor: 'text', __overlayIdx: 0 },
  { name: 'extra image', __fabricEditor: 'image', __overlayIdx: 1 },
  { name: 'frame picture', __fabricEditor: 'mask' },
];

describe('objectForLayer', () => {
  it('gives a print area its photo, not the fill under it that carries the same index', () => {
    expect(objectForLayer(stack, { type: 'frame', index: 0 })?.name).toBe('photo');
    expect(objectForLayer(stack, { type: 'frame', index: 1 })?.name).toBe('second photo');
  });

  it('gives nothing for a print area whose photo is not on the canvas, even with its guides there', () => {
    const noPhoto = stack.filter(o => o.name !== 'photo');
    expect(objectForLayer(noPhoto, { type: 'frame', index: 0 })).toBeUndefined();
    expect(objectForLayer(stack, { type: 'frame', index: 2 })).toBeUndefined();
  });

  it('gives an added layer its own object', () => {
    expect(objectForLayer(stack, { type: 'text', index: 0 })?.name).toBe('text');
    expect(objectForLayer(stack, { type: 'image', index: 1 })?.name).toBe('extra image');
    expect(objectForLayer(stack, { type: 'shape', index: 5 })).toBeUndefined();
  });

  it('gives nothing when nothing, or the page itself, is selected', () => {
    expect(objectForLayer(stack, null)).toBeUndefined();
    expect(objectForLayer(stack, undefined)).toBeUndefined();
    expect(objectForLayer(stack, { type: 'canvas', index: -1 })).toBeUndefined();
    expect(objectForLayer(stack, { type: 'canvas', index: 0 })).toBeUndefined();
  });
});

// Until the editor can be mounted under Jest on main (PR 461 brings that),
// this reads the source: the selection the editor makes after it builds the
// canvas must go through objectForLayer, never a match on the index alone.
describe('FabricEditor picks its selection by the photo', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'app', 'editor', 'layout', '[name]', 'FabricEditor.tsx'), 'utf8',
  );

  it('selects through objectForLayer after a rebuild', () => {
    expect(source.match(/objectForLayer\(objs, /g)).toHaveLength(2);
  });

  it('has no lookup of a print area by its index alone', () => {
    const bare = source.split('\n').filter(line =>
      /\.find\(/.test(line) && /__frameIdx ===/.test(line)
      && !/__fabricEditor ===/.test(line) && !/frameObjs\.find\(/.test(line));
    expect(bare).toEqual([]);
  });
});
