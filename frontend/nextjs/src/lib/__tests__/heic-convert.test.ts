/**
 * The report sent when no decoder could read an iPhone photo. It used to say
 * "[object Object]" (heic2any rejects with a plain object) and never named
 * the server step's reason, so a dropped upload, an expired session and a bad
 * photo all looked the same in the team's Chat (2026-12-06 to 08).
 */
import {
  convertHeicFileIfNeeded,
  createServerHeicConverter,
  describeHeicAttempts,
  HeicConversionError,
  type ServerHeicConverter,
} from '@/lib/heic-convert';
import { reportClientError } from '@/lib/client-error-report';

jest.mock('heic2any', () => ({
  __esModule: true,
  default: jest.fn(() => Promise.reject({ code: 2, message: 'ERR_LIBHEIF format not supported' })),
}));

jest.mock('@/lib/client-error-report', () => ({
  ...jest.requireActual('@/lib/client-error-report'),
  reportClientError: jest.fn(),
}));

const heicFile = () => new File([new Uint8Array(2048)], 'IMG_0001.HEIC', { type: 'image/heic' });
const reported = () => (reportClientError as jest.Mock).mock.calls.map(([r]) => r.message as string);

describe('the HEIC failure report', () => {
  beforeEach(() => {
    (reportClientError as jest.Mock).mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.createImageBitmap = jest.fn(() => Promise.reject(new DOMException('no codec', 'InvalidStateError'))) as never;
  });

  it("names each decoder's reason, the server's status included", async () => {
    const server = jest.fn(() => Promise.reject(new Error('server HEIC convert failed: 401')));
    await expect(convertHeicFileIfNeeded(heicFile(), server)).rejects.toBeInstanceOf(HeicConversionError);
    const [message] = reported();
    expect(message).toContain('heic2any: {"code":2,"message":"ERR_LIBHEIF format not supported"}');
    expect(message).toContain('browser: InvalidStateError: no codec');
    expect(message).toContain('server: Error: server HEIC convert failed: 401');
    expect(message).not.toContain('[object Object]');
    expect(message).not.toContain('IMG_0001');
  });

  it('tells a dropped upload apart from a server answer', async () => {
    const server = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(convertHeicFileIfNeeded(heicFile(), server)).rejects.toBeInstanceOf(HeicConversionError);
    expect(reported()[0]).toContain('server: TypeError: Failed to fetch');
  });

  it('says when the server step was not available', () => {
    expect(describeHeicAttempts({ heic2any: new Error('x') })).toBe('heic2any: Error: x; server: not tried');
  });

  it('sends no report when the server rescues the photo', async () => {
    const jpeg = new File([new Uint8Array(10)], 'IMG_0001.jpg', { type: 'image/jpeg' });
    await expect(convertHeicFileIfNeeded(heicFile(), jest.fn(() => Promise.resolve(jpeg)))).resolves.toBe(jpeg);
    expect(reportClientError).not.toHaveBeenCalled();
  });
});

describe('what the customer is told', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.createImageBitmap = jest.fn(() => Promise.reject(new Error('no codec'))) as never;
  });

  const messageFor = async (server: ServerHeicConverter) => {
    try {
      await convertHeicFileIfNeeded(heicFile(), server);
    } catch (err) {
      return (err as Error).message;
    }
    throw new Error('expected the conversion to fail');
  };

  it('asks for a reload when the page has been open too long', async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response('', { status: 401 }))) as never;
    const message = await messageFor(createServerHeicConverter('/api/embed/proxy', () => ({})));
    expect(message).toContain('open too long');
    expect(message).toContain('reload the page');
    expect(message).not.toContain('JPEG');
  });

  it('asks to check the connection when the upload dropped', async () => {
    global.fetch = jest.fn(() => Promise.reject(new TypeError('Failed to fetch'))) as never;
    const message = await messageFor(createServerHeicConverter('/api/embed/proxy', () => ({})));
    expect(message).toContain('connection dropped');
    expect(message).not.toContain('JPEG');
  });

  it('still asks for a JPEG when the server could not read the photo', async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response('', { status: 400 }))) as never;
    const message = await messageFor(createServerHeicConverter('/api/embed/proxy', () => ({})));
    expect(message).toContain('re-export it as JPEG');
  });
});

describe('a dropped server conversion', () => {
  const convert = () => createServerHeicConverter('/api/embed/proxy', () => ({}))(heicFile());
  const ok = () => Promise.resolve(new Response(new Uint8Array(10)));

  it('asks again when the JPEG does not arrive', async () => {
    const cutOff = { ok: true, blob: () => Promise.reject(new TypeError('Failed to fetch')) };
    global.fetch = jest.fn().mockResolvedValueOnce(cutOff).mockImplementation(ok) as never;
    await expect(convert()).resolves.toMatchObject({ name: 'IMG_0001.jpg' });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('asks again when a try runs out of time', async () => {
    global.fetch = jest.fn()
      .mockRejectedValueOnce(new DOMException('took too long', 'TimeoutError'))
      .mockImplementation(ok) as never;
    await expect(convert()).resolves.toMatchObject({ name: 'IMG_0001.jpg' });
    expect((global.fetch as jest.Mock).mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('asks again when the limit cuts off the reply, however the browser names it', async () => {
    const spy = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort());
    const stalled = { ok: true, blob: () => Promise.reject(new DOMException('aborted', 'AbortError')) };
    global.fetch = jest.fn().mockResolvedValueOnce(stalled).mockImplementation(ok) as never;
    await expect(convert()).resolves.toMatchObject({ name: 'IMG_0001.jpg' });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it('gives up after three tries', async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response('', { status: 502 }))) as never;
    await expect(convert()).rejects.toThrow('502');
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('does not ask again when the server refused the photo', async () => {
    global.fetch = jest.fn(() => Promise.resolve(new Response('', { status: 400 }))) as never;
    await expect(convert()).rejects.toThrow('400');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('a HEIC photo named .jpeg', () => {
  const named = (head: string) =>
    new File([`\0\0\0 ${head}`, new Uint8Array(64)], 'IMG_1182_Original.jpeg', { type: 'image/jpeg' });

  it('is converted by what is inside it', async () => {
    global.createImageBitmap = jest.fn(() => Promise.reject(new Error('no codec'))) as never;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const server: ServerHeicConverter = jest.fn(async () => new File(['jpg'], 'IMG_1182_Original.jpg'));
    const out = await convertHeicFileIfNeeded(named('ftypheic'), server);
    expect(server).toHaveBeenCalled();
    expect(out.name).toBe('IMG_1182_Original.jpg');
  });

  it('passes a photo that cannot be read on unchanged', async () => {
    const file = named('ftypheic');
    file.slice = () => { throw new Error('unreadable'); };
    await expect(convertHeicFileIfNeeded(file)).resolves.toBe(file);
  });

  it('leaves a real JPEG alone', async () => {
    const file = named('JFIF');
    await expect(convertHeicFileIfNeeded(file)).resolves.toBe(file);
  });
});
