import { isSvgFile, maskFileUrl, withPixelSize } from '../svg-mask-size';

// The Illustrator export that showed as a zoomed-in arc in the layout editor
// before it was saved: a viewBox and no width or height.
const ILLUSTRATOR_HEART = `<?xml version="1.0" encoding="UTF-8"?>
<svg id="Layer_1" xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 266.4 266.4">
  <path fill="#fff" d="M0,0v266.5h266.5V0H0ZM236.3,146.6l-102.8,112.5L30.7,146.6C-41.3,63.2,68.6-39.6,133.6,34.2c70.4-77.5,171.3,27.5,102.8,112.4h0Z"/>
</svg>`;

function root(svgText: string): Element {
  return new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
}

describe('withPixelSize', () => {
  it('gives an SVG with only a viewBox the viewBox size', () => {
    const svg = root(withPixelSize(ILLUSTRATOR_HEART));
    expect(svg.getAttribute('width')).toBe('266.4');
    expect(svg.getAttribute('height')).toBe('266.4');
    expect(svg.getAttribute('viewBox')).toBe('0 0 266.4 266.4');
    expect(svg.getElementsByTagName('path')).toHaveLength(1);
  });

  it('keeps an SVG that already has a pixel size', () => {
    const sized = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="400px" viewBox="0 0 50 40"/>';
    expect(withPixelSize(sized)).toBe(sized);
  });

  it('replaces a size the browser cannot use (percent, mm)', () => {
    const svg = root(withPixelSize('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="95mm" viewBox="0 0 120 80"/>'));
    expect(svg.getAttribute('width')).toBe('120');
    expect(svg.getAttribute('height')).toBe('80');
  });

  it('leaves text it cannot read alone', () => {
    expect(withPixelSize('not svg')).toBe('not svg');
    const noBox = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    expect(withPixelSize(noBox)).toBe(noBox);
  });
});

describe('maskFileUrl', () => {
  const created: Blob[] = [];
  const realCreate = URL.createObjectURL;
  beforeEach(() => {
    created.length = 0;
    URL.createObjectURL = ((b: Blob) => { created.push(b); return `blob:${created.length}`; }) as typeof URL.createObjectURL;
  });
  afterEach(() => { URL.createObjectURL = realCreate; });

  it('hands Fabric a sized copy of a picked SVG', async () => {
    const file = new File([ILLUSTRATOR_HEART], 'Circle .svg', { type: 'image/svg+xml' });
    expect(isSvgFile(file)).toBe(true);
    await maskFileUrl(file);
    expect(created).toHaveLength(1);
    expect(root(await created[0].text()).getAttribute('width')).toBe('266.4');
  });

  it('passes a PNG through untouched', async () => {
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'frame.png', { type: 'image/png' });
    expect(isSvgFile(file)).toBe(false);
    await maskFileUrl(file);
    expect(created[0]).toBe(file);
  });
});
