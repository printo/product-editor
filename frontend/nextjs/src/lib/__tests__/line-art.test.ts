import { fetchColourArt, fetchLineArt, inksOf } from '../line-art';

const file = new File(['x'], 'logo.jpg', { type: 'image/jpeg' });
const answer = (status: number, body: BodyInit | null = status === 204 ? null : 'png') => {
  global.fetch = jest.fn(async () => new Response(body, { status }));
};
const sent = () => (global.fetch as jest.Mock).mock.calls.at(-1)[1].body as FormData;
const limit = { colours: 3, white: false };

it('takes the line art, and keeps the picture on any other answer', async () => {
  answer(200);
  expect((await fetchLineArt(file, '/api'))?.name).toBe('logo-line-art.png');
  expect(sent().has('colours')).toBe(false);
  for (const status of [204, 429, 500]) {
    answer(status);
    expect(await fetchLineArt(file, '/api')).toBeNull();
  }
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
  expect(await fetchLineArt(file, '/api')).toBeNull();
});

it('takes the art in exact colours and remembers them', async () => {
  answer(200, JSON.stringify({ inks: [['#ff0000', 9]], art: btoa('png') }));
  const art = await fetchColourArt(file, '/api', undefined, limit);
  expect(art).not.toBe(file);
  expect(inksOf(art!)).toEqual([['#ff0000', 9]]);
  expect([sent().get('colours'), sent().has('white'), sent().has('recolour')]).toEqual(['3', false, false]);

  answer(200, JSON.stringify({ inks: [['#0000ff', 9]], art: null }));      // already right
  expect(await fetchColourArt(file, '/api', undefined, { ...limit, white: true, recolour: new Map([['#ff0000', '#0000ff'], ['#00ff00', '#0000ff']]) })).toBe(file);
  expect([sent().get('white'), sent().get('recolour')]).toEqual(['1', 'ff0000>0000ff,00ff00>0000ff']);

  answer(200, JSON.stringify({ inks: null, art: null }));
  expect(await fetchColourArt(file, '/api', undefined, limit)).toBeNull();
  answer(500);
  expect(await fetchColourArt(file, '/api', undefined, limit)).toBeNull();
});
