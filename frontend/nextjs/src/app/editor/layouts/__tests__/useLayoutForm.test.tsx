import { act, renderHook } from '@testing-library/react';

import { useLayoutForm } from '../useLayoutForm';

describe('useLayoutForm updateFrame', () => {
  it('a print area as big as a 24 x 35 in canvas typed in inches raises no bounds error', () => {
    const { result } = renderHook(() => useLayoutForm());
    act(() => {
      result.current.setWidthMm(24 * 25.4);
      result.current.setHeightMm(35 * 25.4);
      result.current.setFrames([
        { id: 'a', xMm: 0, yMm: 0, widthMm: 100, heightMm: 100, bleedMm: 0, x: 0, y: 0, width: 0, height: 0 },
      ]);
    });
    act(() => result.current.updateFrame('a', 'widthMm', String(24 * 25.4)));
    act(() => result.current.updateFrame('a', 'heightMm', String(35 * 25.4)));
    expect(result.current.validationError).toBeNull();
  });
});
