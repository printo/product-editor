/**
 * Shared steps for driving the editor page in a real browser.
 */
import http from 'node:http';
import path from 'node:path';
import { expect, type Frame, type FrameLocator, type Page, type Request } from '@playwright/test';
import { PARENT_ORIGIN } from './env';

export const PHOTOS = {
  portrait: path.join(__dirname, '..', 'fixtures', 'portrait-3000x4000.jpg'),
  landscape: path.join(__dirname, '..', 'fixtures', 'landscape-4000x3000.jpg'),
  square: path.join(__dirname, '..', 'fixtures', 'square-2400x2400.jpg'),
  heic: path.join(__dirname, '..', 'fixtures', 'iphone-3000x4000.heic'),
};

type Surface = Page | Frame | FrameLocator;

/** The layout most specs run against (resolved by global-setup). */
export const layoutName = () => process.env.E2E_LAYOUT as string;

export function cards(surface: Surface) {
  return surface.getByRole('button', { name: /^Edit canvas \d+/ });
}

/** The multi-photo picker (the single-file input is the per-frame replace). */
export async function addPhotos(surface: Surface, files: string[]) {
  await surface.locator('input[type="file"][multiple]').setInputFiles(files);
}

/** Where the editor toolbar sits: found through its Blur Effect button, which
 *  both the embed and the dashboard toolbar carry. */
export function toolbarPlacement(surface: Page) {
  return surface.getByRole('button', { name: 'Toggle blur effect' }).evaluate((button) => {
    const bar = button.closest('.backdrop-blur-3xl') as HTMLElement;
    return { position: getComputedStyle(bar).position, top: Math.round(bar.getBoundingClientRect().top) };
  });
}

/** What `toolbarFaults` should hold the product name to. */
export type NameRule = 'any' | 'shown' | 'whole' | 'whole-or-hidden';

/**
 * What is wrong with the editor toolbar at the window's current width, in
 * words; empty when it fits. Looks for a control that should be there and is
 * not, two controls on top of each other, a control cut by the toolbar's edge,
 * the Add Photos box's own contents outside its frame, a product name in a
 * state the caller does not allow, and a sideways scroll. The toolbar is found
 * through its Save / Download button, which every product has, and the Add
 * Photos box through its label, the toolbar's only paragraph, so this reads
 * the same on any version of the toolbar's markup.
 */
export function toolbarFaults(surface: Page, want: { name?: NameRule; addBox?: boolean } = {}): Promise<string[]> {
  const submit = surface.locator('button[aria-label="Save and continue"], button[aria-label="Download"]').first();
  return submit.evaluate((button, { nameRule, wantAddBox }) => {
    const bar = button.closest('.backdrop-blur-3xl') as HTMLElement;
    const box = (el: Element | null | undefined) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && style.display !== 'none' && style.visibility !== 'hidden' ? r : null;
    };
    const faults: string[] = [];

    // The product name is hidden when it is not drawn, has no width, or sits
    // on its slot's clipped second line; cut when its text overflows its box.
    const heading = bar.querySelector('h1');
    const headingBox = box(heading);
    let name: 'hidden' | 'cut' | 'whole' = 'hidden';
    if (heading && headingBox) {
      const clip = (heading.closest('.toolbar-title-slot') ?? heading).getBoundingClientRect();
      const inView = clip.width > 1 && headingBox.top < clip.bottom - 1 && headingBox.left < clip.right - 1;
      if (inView) name = heading.scrollWidth > heading.clientWidth ? 'cut' : 'whole';
    }
    if (nameRule === 'shown' && name === 'hidden') faults.push('the product name is hidden');
    if (nameRule === 'whole' && name !== 'whole') faults.push(`the product name is ${name}, not whole`);
    if (nameRule === 'whole-or-hidden' && name === 'cut') faults.push('the product name is cut short');

    const addBox = bar.querySelector('p')?.parentElement;
    const parts = Object.entries({
      'Back': bar.querySelector('button[aria-label="Back"]'),
      'the logo': bar.querySelector('img[alt="Printo"]'),
      'the product name': name === 'hidden' ? null : heading,
      'the Add Photos box': addBox,
      'Fit / Cover': [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Fit')?.parentElement,
      'Blur Effect': bar.querySelector('button[aria-label="Toggle blur effect"]'),
      'Templates': bar.querySelector('button[aria-label="Templates"]'),
      'Save / Download': button,
    }).flatMap(([label, el]) => { const r = box(el); return r ? [{ label, r }] : []; });

    // Nothing overlapping is no proof if the thing was never measured.
    const measured = new Set(parts.map((part) => part.label));
    const expected = ['the logo', 'Fit / Cover', 'Save / Download', ...(wantAddBox ? ['the Add Photos box'] : [])];
    for (const label of expected) if (!measured.has(label)) faults.push(`${label} is not shown`);

    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i].r, b = parts[j].r;
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 1 && down > 1) faults.push(`${parts[i].label} and ${parts[j].label} overlap by ${Math.round(across)}px`);
      }
    }
    const edge = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    const left = edge.left + parseFloat(style.paddingLeft), right = edge.right - parseFloat(style.paddingRight);
    for (const { label, r } of parts) {
      if (r.left < left - 1 || r.right > right + 1) faults.push(`${label} is cut by the toolbar's edge`);
    }
    const frame = box(addBox);
    if (addBox && frame) {
      for (const child of addBox.children) {
        const r = box(child);
        if (r && (r.left < frame.left - 1 || r.right > frame.right + 1)) faults.push('the Add Photos box spills out of its frame');
      }
    }
    const sideways = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (sideways > 0) faults.push(`the page scrolls sideways by ${sideways}px`);
    return [...new Set(faults)];
  }, { nameRule: want.name ?? 'any', wantAddBox: want.addBox ?? true });
}

/** Tablet and narrow-desktop widths the one-row toolbar has to hold at: the
 *  iPad sizes (768, 820, 834, 1024, 1180), the two sides of the `lg` step where
 *  Blur Effect and Templates gain their labels, and the storefront's 1300. */
export const TOOLBAR_WIDTHS = [1300, 1180, 1100, 1024, 1023, 1000, 900, 834, 820, 768];

/** A real product's name, long enough (27 letters) to fill the row. */
export const LONG_PRODUCT_NAME = 'Retro Polaroid - 4.2x3.5 In';

/** Serve the editor its layout under another product name, so a toolbar check
 *  does not turn on which layout the local catalogue happens to list first (a
 *  short name leaves the row so much room that the old overlap never showed).
 *  Call it before the page loads. */
export async function withProductName(page: Page, name: string) {
  await page.route(/\/api\/(embed|internal)\/proxy\/editor\/init(\?|$)/, async (route) => {
    const response = await route.fetch();
    const body = await response.json().catch(() => null);
    if (!body?.layout) return route.fulfill({ response });
    body.layout.displayName = name;
    return route.fulfill({ response, json: body });
  });
}

/** The toolbar fits at every width given, with a photo already on the page:
 *  the Add Photos box is there and nothing overlaps or is cut. By default the
 *  product name must also be on screen at 1300 px and wider. Polled, because
 *  the Add Photos box animates between its forms. */
export async function expectToolbarFits(
  page: Page,
  { widths = TOOLBAR_WIDTHS, name = (width: number): NameRule => (width >= 1300 ? 'shown' : 'any') }: {
    widths?: number[]; name?: (width: number) => NameRule;
  } = {},
) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => toolbarFaults(page, { name: name(width) }), { message: `the toolbar at ${width} px`, timeout: 5_000 }).toEqual([]);
  }
}

/** Scrolls to the bottom (or top) and checks the page can actually scroll. */
export async function scrollPage(page: Page, to: 'bottom' | 'top') {
  const scrolled = await page.evaluate((where) => {
    window.scrollTo(0, where === 'bottom' ? document.documentElement.scrollHeight : 0);
    return window.scrollY;
  }, to);
  if (to === 'bottom') expect(scrolled).toBeGreaterThan(20);
}

export async function openEmbedEditor(page: Page, token: string, layout = layoutName()) {
  await page.goto(`/editor/layout/${encodeURIComponent(layout)}?token=${encodeURIComponent(token)}`);
  await expect(page.locator('input[type="file"][multiple]')).toBeAttached();
}

export type Recorded = { method: string; url: string; at: number; body: string | null };

/** Record API requests the page issues (any frame), in order, with when they were issued. */
export function recordApi(page: Page): Recorded[] {
  const log: Recorded[] = [];
  page.on('request', (r: Request) => {
    if (r.url().includes('/api/')) log.push({ method: r.method(), url: r.url(), at: Date.now(), body: r.postData() });
  });
  return log;
}

export type Autosave = {
  layout_name: string;
  editor_state: { surfaces: Array<{ canvases: Array<{ frames: Array<{ fileName?: string; rotation?: number }> }> }> };
};

/** Collect every successful canvas-state autosave (any frame), in order. */
export function recordAutosaves(page: Page): Autosave[] {
  const saves: Autosave[] = [];
  page.on('response', (r) => {
    if (r.request().method() === 'PUT' && /\/canvas-state\/[^/]+\/$/.test(new URL(r.url()).pathname) && r.ok()) {
      saves.push(JSON.parse(r.request().postData() || '{}'));
    }
  });
  return saves;
}

export const canvasCount = (s: Autosave | undefined) => s?.editor_state.surfaces[0]?.canvases.length ?? -1;
export const photoOrder = (s: Autosave | undefined) =>
  s?.editor_state.surfaces[0]?.canvases.map((c) => c.frames[0]?.fileName) ?? [];

/**
 * Record, inside the page, when each canvas-state fetch was *issued* and when it
 * settled. Chrome can hold a same-URL PUT behind an in-flight GET, which hides
 * an early write at the network layer; the page's own clock does not.
 */
export async function logCanvasStateFetches(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __peFetchLog: Array<{ method: string; url: string; start: number; end: number | null }> };
    w.__peFetchLog = [];
    const orig = window.fetch;
    window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const entry = { method: (init?.method || 'GET').toUpperCase(), url, start: Date.now(), end: null as number | null };
      if (url.includes('/canvas-state/')) w.__peFetchLog.push(entry);
      try {
        return await orig.call(this, input, init);
      } finally {
        entry.end = Date.now();
      }
    };
  });
}

export async function canvasStateFetches(page: Page) {
  return page.evaluate(() => (window as unknown as { __peFetchLog: Array<{ method: string; url: string; start: number; end: number | null }> }).__peFetchLog);
}

/**
 * A fake parent page (like printo.in's storefront) that iframes the editor and
 * records the messages it posts. Served by a real local HTTP server rather than
 * page.route(): Chrome treats a route-fulfilled document as public and its
 * Local Network Access checks then refuse to frame localhost.
 */
export async function startParentServer(port: number): Promise<() => Promise<void>> {
  const server = http.createServer((req, res) => {
    const src = new URL(req.url || '/', `http://localhost:${port}`).searchParams.get('src') || '';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body style="margin:0">
      <iframe id="pe" src="${src.replace(/"/g, '&quot;')}" style="width:1300px;height:880px;border:0"></iframe>
      <script>window.__messages=[];addEventListener('message',e=>window.__messages.push({origin:e.origin,data:e.data}));</script>
    </body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(port, resolve));
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}

export function parentPageUrl(origin: string, editorUrl: string) {
  return `${origin}/checkout?src=${encodeURIComponent(editorUrl)}`;
}

export async function openInParentPage(page: Page, editorUrl: string) {
  await page.goto(parentPageUrl(PARENT_ORIGIN, editorUrl));
  const frame = page.frameLocator('#pe');
  await expect(frame.locator('input[type="file"][multiple]')).toBeAttached();
  return frame;
}

export async function parentMessages(page: Page): Promise<Array<{ origin: string; data: Record<string, unknown> }>> {
  return page.evaluate(() => (window as unknown as { __messages: Array<{ origin: string; data: Record<string, unknown> }> }).__messages);
}
