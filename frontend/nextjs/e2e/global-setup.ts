/**
 * Fail fast with a useful message if the local stack isn't ready (not running,
 * or still on a request limit the run would trip), pick the layouts the specs
 * use, and start the list of orders to purge afterwards.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { e2eEnv } from './support/env';
import { hideLeftoverTemplates, listLayouts, MIN_RATE_LIMIT_PER_MINUTE, serverStatus } from './support/api';

export default async function globalSetup() {
  const env = e2eEnv();
  if (!env.apiKey) throw new Error('No API key: set E2E_API_KEY or provide DIRECT_API_KEY in the repo-root .env');
  const health = await fetch(`${env.apiUrl}/health`).catch(() => null);
  if (!health || health.status !== 200) {
    throw new Error(`Backend not reachable at ${env.apiUrl}/health — start the local stack (docker-compose up -d db redis backend).`);
  }
  // Before anything else is asked of the backend. Every check reaches it from
  // this one address, so a backend on production's 200 requests a minute
  // refuses part of a whole run, and what fails then is whichever check came
  // last, on something it does not check.
  const server = await serverStatus();
  const limit = server.rateLimitPerMinute;
  if (process.env.E2E_SKIP_RATE_LIMIT_CHECK !== '1' && (limit == null || limit < MIN_RATE_LIMIT_PER_MINUTE)) {
    const need = `The whole suite reaches the backend from one address and needs it to allow at least ${MIN_RATE_LIMIT_PER_MINUTE} `
      + 'requests a minute, or checks fail at random with 429.';
    const raise = `In the root .env of the TEST stack the suite runs against (never production's), put `
      + `API_RATE_LIMIT_PER_MINUTE=${MIN_RATE_LIMIT_PER_MINUTE} and recreate its backend (docker compose up -d backend).`;
    const skip = 'To run a spec or two against a backend you cannot change, set E2E_SKIP_RATE_LIMIT_CHECK=1. See e2e/README.md.';
    if (server.monitorStatus !== 200) {
      throw new Error(
        `The backend at ${env.apiUrl} answered HTTP ${server.monitorStatus} to GET celery/monitor/, so the suite cannot tell `
        + 'what request limit it runs with (401 or 403: E2E_API_KEY is not an ops key, and the purge at the end needs one too; '
        + `anything else: the backend itself is not well). ${need} ${skip}`,
      );
    }
    if (limit == null) {
      throw new Error(
        `The backend at ${env.apiUrl} does not say how many requests a minute it allows one address: it was built before `
        + `that became a setting. Build it again. ${need} ${raise} ${skip}`,
      );
    }
    throw new Error(`The backend at ${env.apiUrl} allows one address ${limit} requests a minute. ${need} ${raise} ${skip}`);
  }
  const layouts = await listLayouts();
  const plain = layouts.filter((l) => !l.productType || !['calendar', 'book'].includes(l.productType))
    .sort((a, b) => a.name.localeCompare(b.name));
  // Prefer a layout ops have put no templates on: a published template opens
  // its picker over every fresh dashboard design, which the other specs don't
  // expect. templates.spec.ts adds (and hides) its own template on this layout.
  const untemplated = plain.find((l) => !l.templateCount);
  process.env.E2E_LAYOUT = process.env.E2E_LAYOUT ?? (untemplated ?? plain[0])?.name;
  if (!process.env.E2E_LAYOUT) throw new Error('No non-calendar layout in the local catalogue to test against.');
  process.env.E2E_CALENDAR_LAYOUT = process.env.E2E_CALENDAR_LAYOUT
    ?? layouts.find((l) => l.productType === 'calendar')?.name ?? '';
  process.env.E2E_WORKERS = String(server.workers);
  // A published leftover would open the template picker on every fresh design.
  await hideLeftoverTemplates();
  process.env.E2E_ORDERS_FILE = path.join(os.tmpdir(), `pe-e2e-orders-${Date.now()}.txt`);
  fs.writeFileSync(process.env.E2E_ORDERS_FILE, '');
  console.log(`[e2e] layout=${process.env.E2E_LAYOUT} calendar=${process.env.E2E_CALENDAR_LAYOUT || '(none)'} celery workers=${process.env.E2E_WORKERS} requests/min=${limit ?? 'unknown'}`);
}
