import { parsePhotoCopies, serializePhotoCopies, wantsServerCopies } from '@/lib/server-copy';

const topDescriptor = Object.getOwnPropertyDescriptor(window, 'top');
afterEach(() => {
  if (topDescriptor) Object.defineProperty(window, 'top', topDescriptor);
  else delete (window as unknown as { top?: unknown }).top;
});

describe('wantsServerCopies', () => {
  it('is on for a page shown inside another page', () => {
    Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) });
    expect(wantsServerCopies()).toBe(true);
  });

  it('is on when the browser will not even let the page read the top window', () => {
    Object.defineProperty(window, 'top', { configurable: true, get: () => { throw new DOMException('blocked', 'SecurityError'); } });
    expect(wantsServerCopies()).toBe(true);
  });

  it('is off for a page of its own, the dashboard', () => {
    Object.defineProperty(window, 'top', { configurable: true, get: () => window.self });
    expect(wantsServerCopies()).toBe(false);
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
