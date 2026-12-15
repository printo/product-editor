import { renderHook, waitFor } from '@testing-library/react';

import type { CanvasItem, SurfaceState } from '../types';
import { useVectorCards } from '../useVectorCards';

const side = { key: 'default', label: 'Canvas', def: { key: 'default', frames: [{}] }, files: [], canvases: [], globalFitMode: 'contain' } as unknown as SurfaceState;

function run(layout: { vectorOutput?: boolean }, ready: boolean, canvases: CanvasItem[] = []) {
  const setCanvases = jest.fn();
  renderHook(() => useVectorCards({
    layout, ready, canvases, setCanvases, surfaceStates: [side], setSurfaceStates: jest.fn(),
    activeSurfaceKey: 'default', template: null, renderCanvas: async () => 'data:preview',
  }));
  return setCanvases;
}

describe('useVectorCards', () => {
  it('gives a vector layout with no design one blank card', async () => {
    const setCanvases = run({ vectorOutput: true }, true);
    await waitFor(() => expect(setCanvases).toHaveBeenCalled());
    const [card] = setCanvases.mock.calls[0][0] as CanvasItem[];
    expect(card.dataUrl).toBe('data:preview');
    expect(card.frames).toHaveLength(1);
    expect(card.frames[0].originalFile).toBeNull();
  });

  it('adds nothing for a photo layout, before the restore, or over a saved design', async () => {
    const calls = [
      run({}, true),
      run({ vectorOutput: true }, false),
      run({ vectorOutput: true }, true, [{ id: 0 } as CanvasItem]),
    ];
    await Promise.resolve();
    calls.forEach(setCanvases => expect(setCanvases).not.toHaveBeenCalled());
  });

  it('gives a blank back its card when only the front has one', async () => {
    const setCanvases = jest.fn();
    const setSurfaceStates = jest.fn();
    const back = { ...side, key: 'back', def: { key: 'back', frames: [{}] } } as unknown as SurfaceState;
    renderHook(() => useVectorCards({
      layout: { vectorOutput: true }, ready: true, canvases: [{ id: 0 } as CanvasItem], setCanvases,
      surfaceStates: [side, back], setSurfaceStates, activeSurfaceKey: 'default', template: null,
      renderCanvas: async () => 'data:preview',
    }));
    await waitFor(() => expect(setSurfaceStates).toHaveBeenCalled());
    const [front, seeded] = setSurfaceStates.mock.calls[0][0]([side, back]) as SurfaceState[];
    expect(front.canvases).toHaveLength(0);
    expect(seeded.canvases).toHaveLength(1);
    expect(setCanvases).not.toHaveBeenCalled();
  });
});
