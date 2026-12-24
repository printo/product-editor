import { act, renderHook } from '@testing-library/react';
import { useBackCloses } from '../use-back-closes';

let pushState: jest.SpyInstance;
let back: jest.SpyInstance;
beforeEach(() => {
  pushState = jest.spyOn(window.history, 'pushState');
  back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
});
afterEach(() => { pushState.mockRestore(); back.mockRestore(); });

const pressBack = () => act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });

it('one step per opening, taken off once when a button closes it', () => {
  const { result } = renderHook(() => useBackCloses(() => true));
  result.current.leave();
  expect(back).not.toHaveBeenCalled();
  result.current.enter();
  result.current.enter();
  expect(pushState).toHaveBeenCalledTimes(1);
  result.current.leave();
  result.current.leave();
  expect(back).toHaveBeenCalledTimes(1);
});

it('Back asks the editor, and makes the step again when it stays open', () => {
  let closes = false;
  const onBack = jest.fn(() => closes);
  const { result } = renderHook(() => useBackCloses(onBack));
  pressBack();
  expect(onBack).not.toHaveBeenCalled();
  result.current.enter();
  pressBack();
  expect(pushState).toHaveBeenCalledTimes(2);
  closes = true;
  pressBack();
  expect(onBack).toHaveBeenCalledTimes(2);
  expect(pushState).toHaveBeenCalledTimes(2);
  result.current.leave();
  expect(back).not.toHaveBeenCalled();
});

it('a save or a load that finishes after the page was left moves nothing', () => {
  const { result, unmount } = renderHook(() => useBackCloses(() => true));
  result.current.enter();
  unmount();
  result.current.leave();
  result.current.enter();
  expect(back).not.toHaveBeenCalled();
  expect(pushState).toHaveBeenCalledTimes(1);
});
