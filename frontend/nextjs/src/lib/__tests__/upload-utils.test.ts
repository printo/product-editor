/**
 * Tests for chunked-upload byte progress and in-session resume (Phase 3).
 * fetch is fully mocked; each test uses fresh File objects (sessions are
 * WeakMap-keyed by File identity).
 */
import { uploadFile, uploadFiles } from '@/lib/upload-utils';

const CHUNK = 2 * 1024 * 1024;

function makeFile(name: string, bytes: number): File {
  return new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' });
}

type Route = (url: string, init: RequestInit) => { status: number; body?: unknown } | undefined;

function mockFetch(route: Route) {
  const calls: { url: string; method: string }[] = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method || 'GET' });
    const out = route(u, init || {}) || { status: 500 };
    return {
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      json: async () => out.body ?? {},
      arrayBuffer: async () => new ArrayBuffer(0),
    } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

const happyRoute = (uploadId: string): Route => (url) => {
  if (url.endsWith('/upload/init')) return { status: 200, body: { upload_id: uploadId, chunk_size: CHUNK } };
  if (url.includes('/chunk?index=')) return { status: 200, body: { received: 1, total: 1 } };
  if (url.endsWith('/complete')) return { status: 200, body: { file_path: `/u/${uploadId}.jpg`, filename: 'f.jpg' } };
  return undefined;
};

afterEach(() => jest.restoreAllMocks());

describe('uploadFiles byte-weighted progress', () => {
  it('emits monotonically increasing byte totals ending at the full size', async () => {
    const files = [makeFile('a.jpg', CHUNK + 100), makeFile('b.jpg', 500)];
    mockFetch(happyRoute('u1'));
    const events: Array<[number, number]> = [];
    await uploadFiles(files, '/api', () => ({}), (done, total) => events.push([done, total]));

    const total = files[0].size + files[1].size;
    expect(events.length).toBeGreaterThan(0);
    expect(events.every(([, t]) => t === total)).toBe(true);
    for (let i = 1; i < events.length; i++) {
      expect(events[i][0]).toBeGreaterThanOrEqual(events[i - 1][0]);
    }
    expect(events[events.length - 1][0]).toBe(total);
  });
});

describe('in-session resume', () => {
  it('a failed file resumes from the failed chunk; init is not repeated', async () => {
    const file = makeFile('big.jpg', CHUNK * 3);  // 3 chunks
    let failSecondChunk = true;
    const calls = mockFetch((url) => {
      if (url.endsWith('/upload/init')) return { status: 200, body: { upload_id: 'u-res', chunk_size: CHUNK } };
      if (url.includes('/chunk?index=1') && failSecondChunk) return { status: 400, body: { detail: 'boom' } };
      if (url.includes('/chunk?index=')) return { status: 200, body: {} };
      if (url.endsWith('/complete')) return { status: 200, body: { file_path: '/u/x.jpg', filename: 'big.jpg' } };
      return undefined;
    });

    await expect(uploadFile(file, '/api', () => ({}))).rejects.toThrow(/Chunk 1/);
    const initsBefore = calls.filter(c => c.url.endsWith('/upload/init')).length;
    expect(initsBefore).toBe(1);
    expect(calls.some(c => c.url.includes('/chunk?index=0'))).toBe(true);

    // Second attempt: chunk 1 now succeeds. init must NOT be re-called and
    // chunk 0 must NOT be re-sent (already acked).
    failSecondChunk = false;
    calls.length = 0;
    const result = await uploadFile(file, '/api', () => ({}));
    expect(result.uploadId).toBe('u-res');
    expect(calls.filter(c => c.url.endsWith('/upload/init'))).toHaveLength(0);
    expect(calls.some(c => c.url.includes('/chunk?index=0'))).toBe(false);
    expect(calls.some(c => c.url.includes('/chunk?index=1'))).toBe(true);
    expect(calls.some(c => c.url.includes('/chunk?index=2'))).toBe(true);
  });

  it('a fully-uploaded file is not re-sent on the next batch', async () => {
    const file = makeFile('done.jpg', 100);
    mockFetch(happyRoute('u-done'));
    await uploadFile(file, '/api', () => ({}));

    const calls = mockFetch(happyRoute('u-should-not-be-used'));
    const result = await uploadFile(file, '/api', () => ({}));
    expect(result.uploadId).toBe('u-done');
    expect(calls).toHaveLength(0);
  });

  it('a GC-d session (404 on resumed chunk) restarts cleanly from init once', async () => {
    const file = makeFile('gc.jpg', CHUNK * 2);
    let mode: 'fail-late' | 'gone' | 'fresh' = 'fail-late';
    const calls = mockFetch((url) => {
      if (url.endsWith('/upload/init')) {
        return { status: 200, body: { upload_id: mode === 'fresh' ? 'u-new' : 'u-old', chunk_size: CHUNK } };
      }
      if (url.includes('/chunk?index=')) {
        if (mode === 'fail-late' && url.includes('index=1')) return { status: 400, body: { detail: 'transient' } };
        if (mode === 'gone') { mode = 'fresh'; return { status: 404, body: { detail: 'Upload session not found' } }; }
        return { status: 200, body: {} };
      }
      if (url.endsWith('/complete')) return { status: 200, body: { file_path: '/u/gc.jpg', filename: 'gc.jpg' } };
      return undefined;
    });

    await expect(uploadFile(file, '/api', () => ({}))).rejects.toThrow(/Chunk 1/);
    // Server GC'd the staging dir between attempts:
    mode = 'gone';
    calls.length = 0;
    const result = await uploadFile(file, '/api', () => ({}));
    expect(result.uploadId).toBe('u-new');
    // A fresh init happened and chunk 0 was re-sent for the new session.
    expect(calls.filter(c => c.url.endsWith('/upload/init'))).toHaveLength(1);
    expect(calls.some(c => c.url.includes('/chunk?index=0'))).toBe(true);
  });

  it('uploadFiles aggregates failures and names the files', async () => {
    const good = makeFile('good.jpg', 100);
    const bad = makeFile('bad.jpg', 100);
    mockFetch((url, init) => {
      if (url.endsWith('/upload/init')) {
        const body = JSON.parse(String((init as { body?: string }).body || '{}'));
        if (body.filename === 'bad.jpg') return { status: 400, body: { detail: 'nope' } };
        return { status: 200, body: { upload_id: 'u-good', chunk_size: CHUNK } };
      }
      if (url.includes('/chunk?index=')) return { status: 200, body: {} };
      if (url.endsWith('/complete')) return { status: 200, body: { file_path: '/u/g.jpg', filename: 'good.jpg' } };
      return undefined;
    });

    await expect(uploadFiles([good, bad], '/api', () => ({}))).rejects.toThrow(/bad\.jpg/);
  });
});

// ─── order_id propagation on /complete ──────────────────────────────────────
// Regression coverage for the dashboard-uploads-land-in-_no_order bug: the
// dashboard/editor flow has no server-injected X-Order-ID header (only the
// embed proxy adds one — see route.ts), so the /complete call must carry
// order_id in its JSON body, which ChunkedUploadCompleteView falls back to.
// See services/tests/test_erasure_contract.py for the backend half.
describe('order_id propagation on complete', () => {
  it('includes order_id in the complete request body when provided', async () => {
    const file = makeFile('a.jpg', 100);
    const completeBodies: unknown[] = [];
    mockFetch((url, init) => {
      const out = happyRoute('u1')(url, init);
      if (url.endsWith('/complete')) {
        completeBodies.push(JSON.parse(String((init as { body?: string }).body || '{}')));
      }
      return out;
    });

    await uploadFile(file, '/api', () => ({}), undefined, 'PE-ABC123');
    expect(completeBodies).toEqual([{ order_id: 'PE-ABC123' }]);
  });

  it('uploadFiles forwards orderId to every complete call', async () => {
    const files = [makeFile('a.jpg', 50), makeFile('b.jpg', 50)];
    const completeBodies: unknown[] = [];
    mockFetch((url, init) => {
      const out = happyRoute('u2')(url, init);
      if (url.endsWith('/complete')) {
        completeBodies.push(JSON.parse(String((init as { body?: string }).body || '{}')));
      }
      return out;
    });

    await uploadFiles(files, '/api', () => ({}), undefined, 'PE-XYZ');
    expect(completeBodies).toHaveLength(2);
    completeBodies.forEach(b => expect(b).toEqual({ order_id: 'PE-XYZ' }));
  });

  it('omits order_id from the body when the caller does not supply one', async () => {
    const file = makeFile('a.jpg', 50);
    const completeBodies: unknown[] = [];
    mockFetch((url, init) => {
      const out = happyRoute('u3')(url, init);
      if (url.endsWith('/complete')) {
        completeBodies.push(JSON.parse(String((init as { body?: string }).body || '{}')));
      }
      return out;
    });

    await uploadFile(file, '/api', () => ({}));
    expect(completeBodies).toEqual([{}]);
  });
});

describe('a photo uploaded in the background and asked for again', () => {
  it('a second call while the first is running joins it: one init, one result, progress ends at 1', async () => {
    const file = makeFile('joined.jpg', CHUNK * 2);
    const calls = mockFetch(happyRoute('u-join'));
    const progress: number[] = [];

    const first = uploadFile(file, '/api', () => ({}));
    const second = uploadFile(file, '/api', () => ({}), (f) => progress.push(f));
    const [a, b] = await Promise.all([first, second]);

    expect(a).toEqual(b);
    expect(a.uploadId).toBe('u-join');
    expect(calls.filter(c => c.url.endsWith('/upload/init'))).toHaveLength(1);
    expect(calls.filter(c => c.url.endsWith('/complete'))).toHaveLength(1);
    expect(progress[progress.length - 1]).toBe(1);
  });

  it('when the shared upload fails both calls fail, and a later call starts again from where it stopped', async () => {
    const file = makeFile('shared-fail.jpg', CHUNK * 2);
    let fail = true;
    const calls = mockFetch((url) => {
      if (url.endsWith('/upload/init')) return { status: 200, body: { upload_id: 'u-sf', chunk_size: CHUNK } };
      if (url.includes('/chunk?index=1') && fail) return { status: 400, body: { detail: 'boom' } };
      if (url.includes('/chunk?index=')) return { status: 200, body: {} };
      if (url.endsWith('/complete')) return { status: 200, body: { file_path: '/u/sf.jpg', filename: 'shared-fail.jpg' } };
      return undefined;
    });

    const results = await Promise.allSettled([
      uploadFile(file, '/api', () => ({})),
      uploadFile(file, '/api', () => ({})),
    ]);
    expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);

    fail = false;
    calls.length = 0;
    const result = await uploadFile(file, '/api', () => ({}));
    expect(result.uploadId).toBe('u-sf');
    expect(calls.filter(c => c.url.endsWith('/upload/init'))).toHaveLength(0);
    expect(calls.some(c => c.url.includes('/chunk?index=0'))).toBe(false);
  });
});
