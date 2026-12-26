import { hexColour, matchColours, type UsedColour } from '../colour-match';

const design = (...colours: Array<[string, number, boolean?]>) =>
  new Map<string, UsedColour>(colours.map(([c, amount, inPicture = false]) => [c, { amount, inPicture }]));

it('changes nothing while the design is within the number', () => {
  expect(matchColours(design(['#ff0000', 1], ['#0000ff', 1]), 2, true).size).toBe(0);
});

it('moves text to the closest colour of the logo, and leaves the logo alone', () => {
  // The two reds of the logo are the closest pair of all; the text still gives way.
  const used = design(['#ff0000', 900, true], ['#e01010', 100, true], ['#10206a', 1], ['#1e3cc8', 500, true]);
  expect([...matchColours(used, 3, true)]).toEqual([['#10206a', '#1e3cc8']]);
});

it('merges the closest colours of the pictures, the smaller into the larger', () => {
  const used = design(['#ff0000', 100, true], ['#e01010', 900, true], ['#1e3cc8', 5, true]);
  expect([...matchColours(used, 2, true)]).toEqual([['#ff0000', '#e01010']]);
});

it('follows a colour through more than one merge', () => {
  const used = design(['#000000', 1], ['#101010', 2], ['#202020', 3], ['#ffff00', 9, true]);
  const changes = matchColours(used, 1, true);
  expect([...changes.values()]).toEqual(['#ffff00', '#ffff00', '#ffff00']);
});

it('never turns an item white where white is the bare paper', () => {
  const used = design(['#ffffff', 900, true], ['#eeeeee', 1], ['#1e3cc8', 5, true]);
  expect(matchColours(used, 2, true).get('#eeeeee')).toBe('#ffffff');
  expect(matchColours(used, 2, false).get('#eeeeee')).toBe('#1e3cc8');
});

it('always gets down to the number, however the colours are spread', () => {
  const shades = ['#ffffff', '#fefefe', '#123456', '#654321', '#00ff00', '#0f0f0f', '#c0ffee', '#bada55'];
  for (const white of [true, false]) for (let limit = 2; limit < 8; limit++) for (const inPicture of [true, false]) {
    const used = design(...shades.map((c, i): [string, number, boolean] => [c, i + 1, inPicture && i % 2 === 0]));
    const changes = matchColours(used, limit, white);
    expect(new Set(shades.map(c => changes.get(c) ?? c)).size).toBe(limit);
  }
});

it('reads the ways a colour is written', () => {
  expect(['#FFF', '#C81E28', 'transparent', '', undefined].map(hexColour)).toEqual(['#ffffff', '#c81e28', null, null, null]);
});
