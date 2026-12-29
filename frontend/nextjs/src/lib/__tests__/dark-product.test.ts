import { isDarkArea } from '../dark-product';

const whole = [{ x: 0, y: 0, width: 1, height: 1 }];
const flat = (...rgba: number[]) => new Uint8ClampedArray(Array(16).fill(rgba).flat());

test('black and navy are dark; yellow, bright red and a see-through picture are not', () => {
  const dark = (...rgba: number[]) => isDarkArea(flat(...rgba), 4, 4, whole);
  expect(dark(0, 0, 0, 255)).toBe(true);
  expect(dark(10, 20, 80, 255)).toBe(true);
  expect(dark(240, 200, 30, 255)).toBe(false);
  expect(dark(255, 0, 0, 255)).toBe(false);
  expect(dark(0, 0, 0, 0)).toBe(false);
});

test('only the part that is printed on counts', () => {
  const half = flat(255, 255, 255, 255);
  for (let i = 0; i < half.length; i += 4) if ((i / 4) % 4 < 2) half.set([0, 0, 0, 255], i);
  expect(isDarkArea(half, 4, 4, [{ x: 0, y: 0, width: 0.5, height: 1 }])).toBe(true);
  expect(isDarkArea(half, 4, 4, [{ x: 0.5, y: 0, width: 0.5, height: 1 }])).toBe(false);
});
