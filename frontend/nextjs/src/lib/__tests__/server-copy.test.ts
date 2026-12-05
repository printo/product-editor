import { isWebKit, parsePhotoCopies, parseServerCopyMode, serializePhotoCopies, wantsServerCopies } from '@/lib/server-copy';

const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
afterEach(() => {
  if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
  else delete (window as unknown as { top?: unknown }).top;
});

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
  ipadDesktopMode: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0',
};

describe('isWebKit', () => {
  it('is true for Safari and for every browser on an iPhone', () => {
    expect(isWebKit({ userAgent: UA.iphoneSafari })).toBe(true);
    expect(isWebKit({ userAgent: UA.iphoneChrome })).toBe(true);
    expect(isWebKit({ userAgent: UA.macSafari, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(true);
  });

  it('is true for an iPad that asks for the desktop site, and false for a Mac without a touch screen running Chrome', () => {
    expect(isWebKit({ userAgent: UA.ipadDesktopMode.replace('Safari/605', 'Mobile/15E148'), platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isWebKit({ userAgent: UA.macChrome, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
  });

  it('is false for the other engines', () => {
    expect(isWebKit({ userAgent: UA.androidChrome })).toBe(false);
    expect(isWebKit({ userAgent: UA.edge })).toBe(false);
    expect(isWebKit({ userAgent: UA.firefox })).toBe(false);
    expect(isWebKit({ userAgent: '' })).toBe(false);
  });
});

describe('parseServerCopyMode', () => {
  it('takes the three modes and anything else is the narrow default', () => {
    expect(parseServerCopyMode('webkit')).toBe('webkit');
    expect(parseServerCopyMode('all')).toBe('all');
    expect(parseServerCopyMode('off')).toBe('off');
    for (const junk of [undefined, null, '', 'ALL', 'on', 'true', 1, {}]) {
      expect(parseServerCopyMode(junk)).toBe('webkit');
    }
  });
});

describe('wantsServerCopies', () => {
  const userAgent = (ua: string) => Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => ua });
  const framed = () => Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) });
  const alone = () => Object.defineProperty(window, 'top', { configurable: true, get: () => window.self });
  const originalUserAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent') ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'userAgent');
  afterEach(() => {
    if (originalUserAgent) Object.defineProperty(navigator, 'userAgent', originalUserAgent);
  });

  it('webkit mode: on for a framed iPhone or Safari page, off for a framed Chrome or Firefox page', () => {
    framed();
    userAgent(UA.iphoneSafari);
    expect(wantsServerCopies('webkit')).toBe(true);
    userAgent(UA.iphoneChrome);
    expect(wantsServerCopies('webkit')).toBe(true);
    userAgent(UA.androidChrome);
    expect(wantsServerCopies('webkit')).toBe(false);
    userAgent(UA.firefox);
    expect(wantsServerCopies('webkit')).toBe(false);
  });

  it('all mode: on for every framed page, whatever the browser', () => {
    framed();
    for (const ua of Object.values(UA)) {
      userAgent(ua);
      expect(wantsServerCopies('all')).toBe(true);
    }
  });

  it('off mode: off everywhere, even where it would otherwise be on', () => {
    framed();
    userAgent(UA.iphoneSafari);
    expect(wantsServerCopies('off')).toBe(false);
  });

  it('never for a page of its own, the dashboard, in any mode', () => {
    alone();
    userAgent(UA.iphoneSafari);
    expect(wantsServerCopies('webkit')).toBe(false);
    expect(wantsServerCopies('all')).toBe(false);
  });

  it('a browser that will not let the page read the top window counts as framed', () => {
    Object.defineProperty(window, 'top', { configurable: true, get: () => { throw new DOMException('blocked', 'SecurityError'); } });
    userAgent(UA.iphoneSafari);
    expect(wantsServerCopies('webkit')).toBe(true);
  });
});

describe('parsePhotoCopies', () => {
  const id = '00000000-0000-4000-8000-000000000001';

  it('reads well-formed copies', () => {
    const copies = parsePhotoCopies({ 'u-1': { uploadId: id, width: 4032, height: 3024.4 } });
    expect([...copies]).toEqual([['u-1', { uploadId: id, width: 4032, height: 3024 }]]);
  });

  it('leaves out anything that is not an upload id with a size, and tolerates junk', () => {
    const copies = parsePhotoCopies({
      ok: { uploadId: id, width: 10, height: 10 },
      noId: { width: 10, height: 10 },
      badId: { uploadId: '../../etc/passwd', width: 10, height: 10 },
      notV4: { uploadId: '00000000-0000-1000-8000-000000000001', width: 10, height: 10 },
      zero: { uploadId: id, width: 0, height: 10 },
      huge: { uploadId: id, width: 1e9, height: 10 },
      text: { uploadId: id, width: '10', height: 10 },
      nul: null,
      str: 'x',
    });
    expect([...copies.keys()]).toEqual(['ok']);
    for (const junk of [null, undefined, 3, 'x', [], [{ uploadId: id }]]) {
      expect(parsePhotoCopies(junk).size).toBe(0);
    }
  });

  it('is bounded', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 2500; i++) many[`f-${i}`] = { uploadId: id, width: 1, height: 1 };
    expect(parsePhotoCopies(many).size).toBe(2000);
  });
});

describe('serializePhotoCopies', () => {
  it('keeps only the copies of photos the design still names', () => {
    const copies = new Map([
      ['a', { uploadId: '1', width: 1, height: 2 }],
      ['b', { uploadId: '2', width: 3, height: 4 }],
    ]);
    expect(serializePhotoCopies(copies, new Set(['b']))).toEqual({ b: { uploadId: '2', width: 3, height: 4 } });
    expect(serializePhotoCopies(copies, new Set())).toEqual({});
  });
});
