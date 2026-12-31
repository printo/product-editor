import { drawPanelLines, panelsApartDataUrl, withOnePrintArea, type SplitPanel } from '../split-canvas';

const PANELS: SplitPanel[] = [
  { from: { x: 0.1, y: 0.2, width: 0.4, height: 0.6 }, to: { x: 0.05, y: 0.2, width: 0.4, height: 0.6 } },
  { from: { x: 0.5, y: 0.2, width: 0.4, height: 0.6 }, to: { x: 0.55, y: 0.2, width: 0.4, height: 0.6 } },
];

it('draws each panel face at its own place on a white page', () => {
  const ctx = { fillRect: jest.fn(), drawImage: jest.fn(), fillStyle: '' };
  const getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never);
  const toDataURL = jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:apart');
  const source = document.createElement('canvas');
  source.width = 1000;
  source.height = 500;

  expect(panelsApartDataUrl(source, PANELS)).toBe('data:apart');
  expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 1000, 500);
  expect(ctx.drawImage.mock.calls).toEqual([
    [source, 100, 100, 400, 300, 50, 100, 400, 300],
    [source, 500, 100, 400, 300, 550, 100, 400, 300],
  ]);
  getContext.mockRestore();
  toDataURL.mockRestore();
});

it('outlines the faces at any zoom, and draws nothing on an ordinary layout', () => {
  const ctx = { save: jest.fn(), restore: jest.fn(), transform: jest.fn(), strokeRect: jest.fn(), setLineDash: jest.fn() };
  drawPanelLines(ctx as never, [2, 0, 0, 2, 10, 20], [], 1000, 500);
  expect(ctx.save).not.toHaveBeenCalled();

  drawPanelLines(ctx as never, [2, 0, 0, 2, 10, 20], PANELS, 1000, 500);
  expect(ctx.transform).toHaveBeenCalledWith(2, 0, 0, 2, 10, 20);
  expect(ctx.strokeRect).toHaveBeenCalledWith(500, 100, 400, 300);
  expect(ctx.strokeRect).toHaveBeenCalledTimes(4);
});

it('keeps one print area of a design saved before the layout was split', () => {
  const saved = { layoutName: 'x', surfaces: [{ key: 'default', canvases: [{ id: 0, frames: ['left', 'right'] }] }] };
  expect(withOnePrintArea(saved)).toEqual({ layoutName: 'x', surfaces: [{ key: 'default', canvases: [{ id: 0, frames: ['left'] }] }] });
});
