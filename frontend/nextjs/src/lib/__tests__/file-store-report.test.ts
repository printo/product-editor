/**
 * With no IndexedDB (as in this test environment) a saved photo is kept in
 * memory only. That fallback must now be reported, with the error's name and
 * nothing about the photo.
 */
import { saveFile } from '../file-store';

describe('photo kept in memory only', () => {
  it('is reported to the Chat alerts without the file name', async () => {
    const fetchSpy = jest.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const original = global.fetch;
    global.fetch = fetchSpy as unknown as typeof fetch;
    try {
      await saveFile('ORD-REPORT-1', new File(['x'], 'secret-holiday.jpg', { type: 'image/jpeg' }));
      expect(fetchSpy).toHaveBeenCalled();
      const body = JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
      expect(body.kind).toBe('photo-save');
      expect(body.level).toBe('warning');
      expect(body.message).toMatch(/kept in memory only/);
      expect(JSON.stringify(body)).not.toMatch(/secret-holiday|ORD-REPORT-1/);
    } finally {
      global.fetch = original;
    }
  });
});
