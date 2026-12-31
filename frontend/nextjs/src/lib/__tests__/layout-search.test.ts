import { matchesLayoutSearch } from '../layout-search';

const card = ['circle_2x2_in', 'Circle 2x2 in', 'Stickers'];

it.each(['', 'circle ', 'Circle 2x2', 'circle_2x2', 'circle-2x2', 'stick'])('finds %j', q => {
  expect(matchesLayoutSearch(q, card)).toBe(true);
});

it('matches the display name when the id differs, and rejects the rest', () => {
  expect(matchesLayoutSearch('round badge', ['zz_1', 'Round Badge'])).toBe(true);
  expect(matchesLayoutSearch('square', card)).toBe(false);
});
