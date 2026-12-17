import { fetchLineArt } from '../line-art';

const file = new File(['x'], 'logo.jpg', { type: 'image/jpeg' });
const answer = (status: number) => {
  global.fetch = jest.fn().mockResolvedValue(new Response(status === 204 ? null : 'png', { status }));
};

it('takes the line art, and keeps the picture on any other answer', async () => {
  answer(200);
  expect((await fetchLineArt(file, '/api'))?.name).toBe('logo-line-art.png');
  for (const status of [204, 429, 500]) {
    answer(status);
    expect(await fetchLineArt(file, '/api')).toBeNull();
  }
  global.fetch = jest.fn().mockRejectedValue(new Error('offline'));
  expect(await fetchLineArt(file, '/api')).toBeNull();
});
