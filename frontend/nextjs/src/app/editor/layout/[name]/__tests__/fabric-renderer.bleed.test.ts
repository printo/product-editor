import { Canvas, type FabricObject } from 'fabric';
import { renderCanvas } from '../fabric-renderer';
import type { CanvasItem } from '../types';

/** A card shows the finished piece, without its bleed. The real Fabric,
 *  drawing nothing. A 100 mm canvas of 1000 px, so 10 px to the mm. */

const layout = (extra: object = {}) => ({
  name: 'circle', canvas: { width: 1000, height: 1000, widthMm: 100 },
  frames: [{ x: 0, y: 0, width: 1, height: 1, bleedMm: 10, borderRadiusMm: 254 }],
  ...extra,
});
const card = { id: 1, frames: [], overlays: [], dataUrl: null } as unknown as CanvasItem;

let drawn: FabricObject[];

beforeEach(() => {
  const nothing = new Proxy({}, { get: () => () => ({}), set: () => true });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(nothing as never);
  jest.spyOn(Canvas.prototype, 'renderAll').mockImplementation(function (this: Canvas) { drawn = this.getObjects(); });
  jest.spyOn(Canvas.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
});
afterEach(() => jest.restoreAllMocks());

const multiplier = Math.min(0.25 * (window.devicePixelRatio || 1), 0.75);
const isOutline = (o: FabricObject) => o.stroke === 'rgba(0,0,0,0.18)';
/** The finished shape's outline: 800 of the 1000 px, a bleed in from the box. */
const outlined = (px: number) => drawn.some(o => isOutline(o) && Math.abs(o.width - px * multiplier) < 1);
const trimmed = () => outlined(800);
const inset = { frames: [{ x: 0.1, y: 0.1, width: 0.8, height: 0.8, bleedMm: 10 }] };
const draw = (extra: object = {}, item = card) => renderCanvas(item, layout(extra), () => '', { thumbnail: true });

test('a card cuts the bleed away, overlays in it too, and outlines the finished shape', async () => {
  const shape = { type: 'shape', id: 's', shapeType: 'rect', x: 1, y: 1, width: 5, height: 5, rotation: 0, fill: '#ff0000', stroke: '#000000', strokeWidth: 0, opacity: 1 };
  await draw({}, { ...card, overlays: [shape] } as unknown as CanvasItem);
  const outline = drawn[drawn.length - 1];
  expect(isOutline(outline)).toBe(true);
  expect(outline.left).toBeCloseTo(100 * multiplier);
  const cut = drawn[drawn.length - 2];
  expect(cut.globalCompositeOperation).toBe('destination-out');
  expect(drawn.findIndex(o => o.fill === '#ff0000')).toBeLessThan(drawn.length - 2);
  expect(trimmed()).toBe(true);
});

test('a margin that is never printed is cut with the bleed', async () => {
  await draw({ ...inset, printSheet: { mode: 'bleed' } });
  expect(outlined(600)).toBe(true);
});

test('several print areas each lose their own bleed', async () => {
  const half = (x: number) => ({ x, y: 0, width: 0.5, height: 1, bleedMm: 5 });
  await draw({ frames: [half(0), half(0.5)] });
  const shapes = drawn.filter(isOutline);
  expect(shapes).toHaveLength(2);
  expect(shapes.map(o => Math.round(o.left))).toEqual([50, 550].map(px => Math.round(px * multiplier)));
  expect(shapes[0].width).toBeCloseTo(400 * multiplier);
  expect(drawn.some(o => o.globalCompositeOperation === 'destination-out')).toBe(false);
});

test('a printed margin stays, and the paper closes over the bleed', async () => {
  await draw(inset);
  expect(outlined(600)).toBe(true);
  // The hole in the paper is the finished shape, a bleed inside the saved box.
  const paper = drawn.find(o => o.type === 'path' && o.globalCompositeOperation === 'source-over') as unknown as { path: Array<Array<string | number>> };
  expect(paper.path).toContainEqual(['M', 200 * multiplier, 200 * multiplier]);
  expect(drawn.some(o => o.globalCompositeOperation === 'destination-out' && o.width === 1000 * multiplier)).toBe(false);
});

test('a canvas wrap shows its front face only', async () => {
  await draw({ printSheet: { mode: 'bleed', bleedFill: 'blur' } });
  expect(trimmed()).toBe(true);
});

test.each([
  ['a frame picture', { frameMaskUrl: '/m.png' }],
  ['a see-through layout', { printSheet: { mode: 'bleed', background: 'transparent' } }],
])('%s is left as it is', async (_name, extra) => {
  await renderCanvas(card, layout(extra), () => '', { thumbnail: true, includeMask: false });
  expect(trimmed()).toBe(false);
});

test.each([['an export', { isExport: true }], ['the canvas editor\'s own picture', {}]])('%s keeps the bleed', async (_name, options) => {
  await renderCanvas(card, layout(), () => '', options);
  expect(drawn.some(o => isOutline(o) && o.width === 800)).toBe(false);
});
