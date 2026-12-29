import { Canvas, FabricImage, type FabricObject } from 'fabric';
import { renderCanvas } from '../fabric-renderer';
import type { CanvasItem } from '../types';

/** The first page's card of a vector layout: the product picture with the
 *  design in the customer's own colours. The real Fabric, drawing nothing. */

const PICTURE = '/api/layouts/masks/tumbler.png';
const layout = (printSheet?: object) => ({
  name: 'tumbler', vectorOutput: true, frameMaskUrl: PICTURE, printSheet,
  canvas: { width: 1000, height: 2000, widthMm: 100 },
  frames: [{ x: 0.4, y: 0.4, width: 0.2, height: 0.2 }],
});
const card = {
  id: 1, bgColor: '#00ff00', paperColor: '#00ff00', dataUrl: null,
  frames: [{ id: 1, originalFile: null, offset: { x: 0, y: 0 }, scale: 1, rotation: 0, fitMode: 'contain' }],
  overlays: [{
    type: 'shape', id: 'box', shapeType: 'rect', x: 45, y: 45, width: 5, height: 5,
    rotation: 0, fill: '#ffff00', stroke: '#000000', strokeWidth: 0, opacity: 1,
  }],
} as unknown as CanvasItem;

let drawn: string[];
let background: unknown;

beforeEach(() => {
  const nothing = new Proxy({}, { get: () => () => ({}), set: () => true });
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(nothing as never);
  jest.spyOn(FabricImage, 'fromURL').mockImplementation(async src => {
    const picture = new FabricImage(document.createElement('canvas'));
    Object.assign(picture, { width: 1000, height: 2000, testSrc: src });
    return picture;
  });
  jest.spyOn(Canvas.prototype, 'renderAll').mockImplementation(function (this: Canvas) {
    background = this.backgroundColor;
    drawn = this.getObjects().map((o: FabricObject) => {
      if (o instanceof FabricImage) return o.clipPath ? 'picture round the print' : 'picture';
      return String(o.fill);
    });
  });
  jest.spyOn(Canvas.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,');
});
afterEach(() => jest.restoreAllMocks());

const draw = (printSheet?: object) => renderCanvas(card, layout(printSheet), () => '', { thumbnail: true });

test('on a see-through layout the design sits on the product picture in its own colour', async () => {
  await draw({ mode: 'bleed', background: 'transparent' });
  expect(drawn).toEqual(['picture', '#ffff00', 'picture round the print']);
  expect(background).toBe('#ffffff');
});

test('on any other vector layout the product picture is on top, and no background colour is drawn', async () => {
  await draw();
  expect(drawn).toEqual(['#ffffff', '#ffff00', 'picture']);
  expect(background).toBe('#ffffff');
});

test('a tiny stamp\'s card is drawn above its print size, so it is not stretched into jagged edges', async () => {
  let width = 0;
  jest.spyOn(Canvas.prototype, 'toDataURL').mockImplementation(function (this: Canvas) {
    width = this.width;
    return 'data:image/png;base64,';
  });
  const tiny = { ...layout(), canvas: { width: 300, height: 200, widthMm: 25 } };
  await renderCanvas(card, tiny, () => '', { thumbnail: true });
  expect(width).toBe(1200);
});
