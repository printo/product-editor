/**
 * Purge every order the run created — rows, uploads and exports — through the
 * same ops erasure endpoint the DPDP purge uses. The endpoint answers 409 while
 * an order's render is still running, so those are retried for up to a minute
 * and only then forced.
 *
 * A 429 is the backend's per-address request limit. global-setup refuses to
 * start against a backend whose limit the run would trip, so this is for a run
 * started with that check skipped: the refusal is waited out, a window at a
 * time, instead of leaving the orders behind.
 *
 * An order that still could not be purged fails the run. It would otherwise
 * stay in the test database with its uploads and exports, under a line nobody
 * reads.
 */
import fs from 'node:fs';
import { purgeOrder } from './support/api';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The limiter counts per minute from an address's first request. */
const RATE_WINDOW_MS = 61_000;

export default async function globalTeardown() {
  const file = process.env.E2E_ORDERS_FILE;
  if (!file || !fs.existsSync(file)) return;
  const orders = [...new Set(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean))];
  const status = new Map<string, number>();
  const count = (code: number) => [...status.values()].filter((s) => s === code).length;
  const retry = async (code: number, opts: { force?: boolean } = {}) => {
    for (const [o, s] of status) if (s === code) status.set(o, await purgeOrder(o, opts));
  };
  const waitOutRateLimit = async () => {
    for (let i = 0; i < 3 && count(429); i++) {
      console.log(`[e2e] the backend refused ${count(429)} purge(s) as too many requests (429); trying again in a minute`);
      await sleep(RATE_WINDOW_MS);
      await retry(429);
    }
  };

  for (const o of orders) status.set(o, await purgeOrder(o));
  await waitOutRateLimit();
  for (let i = 0; i < 20 && count(409); i++) {
    await sleep(3000);
    await retry(409);
  }
  await retry(409, { force: true });
  await waitOutRateLimit();
  await retry(409, { force: true });

  const failed = [...status].filter(([, s]) => ![200, 404].includes(s));
  console.log(`[e2e] purged ${orders.length - failed.length}/${orders.length} test orders${failed.length ? `; failed: ${failed.map(([o, s]) => `${o}=${s}`).join(', ')}` : ''}`);
  fs.unlinkSync(file);
  if (failed.length) {
    throw new Error(
      `[e2e] ${failed.length} of ${orders.length} test orders could not be purged and are still in the test database `
      + `with their uploads and exports: ${failed.map(([o, s]) => `${o} (HTTP ${s})`).join(', ')}. `
      + 'Purge them with DELETE /api/ops/orders/<id>/purge?all_tenants=true once the cause is fixed.',
    );
  }
}
