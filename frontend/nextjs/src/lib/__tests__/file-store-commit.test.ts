/**
 * The durable path of file-store, against a hand-made IndexedDB that fires its
 * events in the order a real browser does (measured in Chrome 156, 2026-11-30):
 *
 *  - a write that fails: the request's error event reaches the transaction
 *    while `transaction.error` is still null, and only then does the
 *    transaction abort with that error;
 *  - a write that "succeeds" and whose transaction then aborts: `onsuccess`,
 *    then `onabort`, and nothing is stored.
 *
 * The test environment has no IndexedDB of its own, so without this file only
 * the in-memory fallback is ever exercised.
 */

type Outcome =
  | { kind: 'commit' }
  | { kind: 'request-fails'; errorName: string }
  | { kind: 'aborts-after-success'; errorName?: string };

interface FakeRequest {
  result: unknown;
  error: unknown;
  onsuccess: null | (() => void);
  onerror: null | (() => void);
  onupgradeneeded: null | (() => void);
}

interface FakeTransaction {
  error: unknown;
  oncomplete: null | (() => void);
  onerror: null | ((event: { target: unknown }) => void);
  onabort: null | (() => void);
  objectStore: () => unknown;
}

function fakeIndexedDb(outcomes: Outcome[]) {
  const puts: unknown[] = [];
  const later = (fn: () => void) => { void Promise.resolve().then(fn); };
  const named = (name: string) => Object.assign(new Error(name), { name });
  const request = (result: unknown = undefined): FakeRequest => ({
    result, error: null, onsuccess: null, onerror: null, onupgradeneeded: null,
  });

  const transaction = (): FakeTransaction => {
    const txn: FakeTransaction = {
      error: null,
      oncomplete: null,
      onerror: null,
      onabort: null,
      objectStore: () => ({
        put(record: unknown) {
          const outcome = outcomes.shift() ?? { kind: 'commit' as const };
          const req = request();
          later(() => {
            if (outcome.kind === 'request-fails') {
              req.error = named(outcome.errorName);
              req.onerror?.();
              // The transaction has no error of its own yet: only the request does.
              txn.onerror?.({ target: req });
              txn.error = req.error;
              txn.onabort?.();
              return;
            }
            req.onsuccess?.();
            if (outcome.kind === 'aborts-after-success') {
              txn.error = outcome.errorName ? named(outcome.errorName) : null;
              txn.onabort?.();
              return;
            }
            puts.push(record);
            txn.oncomplete?.();
          });
          return req;
        },
        // pruneStaleOrders walks the store before a retry: here, an empty one.
        openCursor() {
          const req = request(null);
          later(() => req.onsuccess?.());
          return req;
        },
      }),
    };
    return txn;
  };

  const db = { objectStoreNames: { contains: () => true }, transaction };
  return {
    puts,
    factory: {
      open() {
        const req = request(db);
        later(() => req.onsuccess?.());
        return req;
      },
    },
  };
}

const photo = () => new File(['x'], 'holiday.jpg', { type: 'image/jpeg', lastModified: 1 });

async function storeWith(outcomes: Outcome[]) {
  const fake = fakeIndexedDb(outcomes);
  Object.defineProperty(window, 'indexedDB', { value: fake.factory, configurable: true });
  jest.resetModules();
  const store = await import('../file-store');
  return { store, fake };
}

describe('saving a photo to the device store', () => {
  const realFetch = global.fetch;
  let reports: Array<{ kind: string; message: string }>;

  beforeEach(() => {
    reports = [];
    global.fetch = jest.fn((_url: unknown, init?: RequestInit) => {
      reports.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response(null, { status: 204 }));
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = realFetch;
    Reflect.deleteProperty(window, 'indexedDB');
  });

  it('counts as saved once the transaction commits, and reports nothing', async () => {
    const { store, fake } = await storeWith([{ kind: 'commit' }]);

    await expect(store.saveFile('ORD-1', photo())).resolves.toEqual(expect.any(String));

    expect(fake.puts).toHaveLength(1);
    expect(store.getPersistenceMode()).toBe('durable');
    expect(reports).toHaveLength(0);
  });

  it('does not count a write as saved when its transaction aborts afterwards', async () => {
    const { store, fake } = await storeWith([{ kind: 'aborts-after-success' }]);

    await store.saveFile('ORD-1', photo());

    expect(fake.puts).toHaveLength(0);
    expect(store.getPersistenceMode()).toBe('memory');
    expect(reports).toEqual([expect.objectContaining({ kind: 'photo-save' })]);
  });

  it('names the real error when the write itself fails', async () => {
    const { store } = await storeWith([{ kind: 'request-fails', errorName: 'UnknownError' }]);

    await store.saveFile('ORD-1', photo());

    expect(reports).toHaveLength(1);
    expect(reports[0].message).toContain('(error: UnknownError)');
  });

  it('still treats a full device as full when the write itself reports it', async () => {
    const { store } = await storeWith([
      { kind: 'request-fails', errorName: 'QuotaExceededError' },
      { kind: 'request-fails', errorName: 'QuotaExceededError' },
    ]);

    await expect(store.saveFile('ORD-1', photo())).rejects.toMatchObject({ name: 'FileStoreQuotaError' });
    expect(reports).toHaveLength(0);
  });

  it('treats a full device as full when the commit reports it', async () => {
    const { store } = await storeWith([
      { kind: 'aborts-after-success', errorName: 'QuotaExceededError' },
      { kind: 'aborts-after-success', errorName: 'QuotaExceededError' },
    ]);

    await expect(store.saveFile('ORD-1', photo())).rejects.toMatchObject({ name: 'FileStoreQuotaError' });
    expect(reports).toHaveLength(0);
  });
});
