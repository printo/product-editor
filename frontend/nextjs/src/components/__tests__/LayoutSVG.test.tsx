import { render } from '@testing-library/react';
import { LayoutSVG } from '../LayoutSVG';

describe('LayoutSVG', () => {
  it('renders a single-canvas layout from its root canvas/frames', () => {
    const layout = {
      canvas: { width: 1200, height: 1800 },
      frames: [{ x: 0.1, y: 0.1, width: 0.8, height: 0.8 }],
    };
    const { container } = render(<LayoutSVG layout={layout} />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 1200 1800');
    expect(container.querySelectorAll('rect')).toHaveLength(2); // background + one print area
  });

  it('renders a multi-surface layout from the matched surface', () => {
    const layout = {
      surfaces: [
        { key: 'front', canvas: { width: 900, height: 600 }, frames: [] },
        { key: 'back', canvas: { width: 700, height: 500 }, frames: [] },
      ],
    };
    const { container } = render(<LayoutSVG layout={layout} surfaceKey="back" />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 700 500');
  });

  it('falls back to the front cover for a book layout, which has no root canvas', () => {
    // Book layouts carry no top-level canvas/frames by design (D7) — each
    // role authors its own under book.cover / book.innerPage / book.backCover.
    // Before this fix, a book fell through to the generic 1200x1800 default.
    const layout = {
      productType: 'book',
      book: {
        cover: {
          canvas: { width: 1240, height: 1748 },
          frames: [{ x: 0.05, y: 0.05, width: 0.9, height: 0.9 }],
        },
        innerPage: {
          canvas: { width: 1240, height: 1748 },
          frames: [{ x: 0.05, y: 0.05, width: 0.9, height: 0.9 }],
        },
      },
    };
    const { container } = render(<LayoutSVG layout={layout} />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 1240 1748');
    expect(container.querySelectorAll('rect')).toHaveLength(2);
  });

  it('still falls back to the generic default for a layout with no canvas anywhere', () => {
    const { container } = render(<LayoutSVG layout={{}} />);
    expect(container.querySelector('svg')).toHaveAttribute('viewBox', '0 0 1200 1800');
  });

  it('renders nothing for a null layout', () => {
    const { container } = render(<LayoutSVG layout={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('draws the artwork mask under the frame picture', () => {
    const layout = {
      canvas: { width: 1000, height: 1500 },
      frames: [],
      frameMaskUrl: '/api/layouts/masks/frame.png',
      artworkMaskUrl: '/api/layouts/masks/art.png',
    };
    const { container } = render(<LayoutSVG layout={layout} />);
    const images = Array.from(container.querySelectorAll('image'));
    expect(images.map(i => i.getAttribute('data-mask'))).toEqual(['artwork', 'frame']);
    expect(images[1].getAttribute('href')).toBe('/api/layouts/masks/frame.png');
  });

  it('reads a legacy mask into the right slot', () => {
    const { container } = render(<LayoutSVG layout={{ canvas: { width: 10, height: 10 }, frames: [], maskUrl: '/m.png', maskOnExport: true }} />);
    expect(container.querySelector('image')).toHaveAttribute('data-mask', 'artwork');
  });

  it('draws the bleed area as one dashed rectangle when the layout prints it', () => {
    const layout = {
      canvas: { width: 1000, height: 1500, widthMm: 100, heightMm: 150 },
      frames: [{ x: 0.17, y: 0.18, width: 0.66, height: 0.64, bleedMm: 3 }],
      printSheet: { mode: 'bleed' },
    };
    const { container } = render(<LayoutSVG layout={layout} />);
    const sheet = container.querySelector('[data-print-sheet]');
    expect(sheet).not.toBeNull();
    const rects = Array.from(sheet!.querySelectorAll('rect'));
    expect(rects).toHaveLength(1);
    expect(rects[0]).toHaveAttribute('x', '170');
    expect(rects[0]).toHaveAttribute('width', '660');
    expect(rects[0]).toHaveAttribute('stroke', '#f43f5e');
  });

  it('draws no sheet for a whole-canvas layout', () => {
    const { container } = render(<LayoutSVG layout={{ canvas: { width: 10, height: 10 }, frames: [], printSheet: { mode: 'canvas' } }} />);
    expect(container.querySelector('[data-print-sheet]')).toBeNull();
  });
  describe('corners', () => {
    // 10 px per mm. A frame is the print area (50 mm) plus its 2 mm bleed: 54 mm = 540 px.
    const frame = (extra: object) => ({ x: 0.2, y: 0.2, width: 0.54, height: 0.54, bleedMm: 2, ...extra });
    const render1 = (layout: object) => render(<LayoutSVG layout={layout} />).container.querySelectorAll('rect');
    const canvas = { width: 1000, height: 1000, widthMm: 100, heightMm: 100, dpi: 254 };

    it('the bleed outline carries the frame corner and the print area inside it the corner less the bleed', () => {
      const rects = render1({ canvas, frames: [frame({ borderRadiusMm: 6 })] });
      expect(Number(rects[1].getAttribute('rx'))).toBeCloseTo(60, 3);
      expect(Number(rects[2].getAttribute('rx'))).toBeCloseTo(40, 3);
    });

    it('a corner larger than half the box is held to it, as the print does', () => {
      const rects = render1({ canvas, frames: [frame({ borderRadiusMm: 99 })] });
      expect(Number(rects[1].getAttribute('rx'))).toBeCloseTo(270, 3);
      expect(Number(rects[2].getAttribute('rx'))).toBeCloseTo(250, 3);
    });

    it('a corner on the layout itself is not drawn: the print never uses one', () => {
      const rects = render1({ canvas, borderRadiusMm: 8, frames: [frame({})] });
      expect(Array.from(rects).map(r => Number(r.getAttribute('rx') || 0))).toEqual([0, 0, 0]);
    });
  });
});
