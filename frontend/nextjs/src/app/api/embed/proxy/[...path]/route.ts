/**
 * /api/embed/proxy/[...path]
 *
 * Server-side proxy for the embed editor.  The browser never holds the real
 * API key — it only has the short-lived embed token (a UUID).
 *
 * Flow:
 *   1. Browser sends request with header `X-Embed-Token: <uuid>`
 *   2. This handler calls Django's internal validate endpoint to exchange the
 *      token for the real API key (server → server, never client-visible).
 *   3. The real request is forwarded to Django with `Authorization: Bearer <key>`.
 *   4. The response is streamed back to the browser.
 *
 * Token cache:
 *   Embed sessions live for 2 hours.  Without caching, every proxied request
 *   (including canvas-state auto-saves every 2 s) hits the Django validate
 *   endpoint and therefore the DB.  The in-process Map below makes that a
 *   single DB round-trip per session instead of one per request.
 *
 *   TTL is set to 110 minutes so we re-validate 10 minutes before the session
 *   would naturally expire, preventing stale cache entries serving a revoked token.
 *   Expired entries are lazily evicted on each cache miss to keep memory bounded.
 */

import { isSafeProxyPath } from '@/lib/proxy-path';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const INTERNAL_API =
  process.env.INTERNAL_API_URL ||
  (process.env.NEXT_PUBLIC_API_BASE_URL
    ? process.env.NEXT_PUBLIC_API_BASE_URL
    : 'http://backend:8000/api');

const INTERNAL_SECRET = process.env.EMBED_INTERNAL_SECRET || '';

// ── In-process token → API key cache ─────────────────────────────────────────
// Module-level so it persists across requests within the same Next.js worker
// process (Node.js keeps module scope alive between hot invocations).
interface CacheEntry { apiKey: string; orderId: string | null; callbackUrl: string | null; includeUploads: boolean; qty: number | null; orientation: string | null; exp: number }
const tokenCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 110 * 60 * 1000; // 110 minutes (session TTL is 120 min)
// Hard cap to prevent unbounded growth in pathological scenarios
// (e.g. an attacker spraying random tokens — each miss creates no entry,
// but legitimate concurrent embeds across many tenants could still accumulate).
const CACHE_MAX_ENTRIES = 10_000;

/** Remove all entries whose TTL has elapsed — called on every cache miss. */
function evictExpired(): void {
  const now = Date.now();
  for (const [token, entry] of tokenCache) {
    if (entry.exp <= now) tokenCache.delete(token);
  }
  // If still over the cap after expiry sweep, drop oldest insertion order
  // entries (Map preserves insertion order in JS) until we're back under.
  if (tokenCache.size > CACHE_MAX_ENTRIES) {
    const overflow = tokenCache.size - CACHE_MAX_ENTRIES;
    let removed = 0;
    for (const token of tokenCache.keys()) {
      tokenCache.delete(token);
      if (++removed >= overflow) break;
    }
  }
}

interface SessionInfo { apiKey: string; orderId: string | null; callbackUrl: string | null; includeUploads: boolean; qty: number | null; orientation: string | null }

/**
 * Exchange an embed token for the real API key, order_id, callback_url and
 * ordered quantity. Returns the cached value if still valid; otherwise hits
 * Django's internal validate endpoint and stores the result.
 *
 * Everything the proxy later injects as a header has to live in the cache
 * entry — an entry missing a field would serve `null` for the whole 110-minute
 * TTL, so the first request would enforce a quantity and the rest would not.
 */
async function resolveSession(embedToken: string): Promise<SessionInfo | null> {
  const now = Date.now();

  // Fast path: valid cached entry.
  const cached = tokenCache.get(embedToken);
  if (cached && cached.exp > now) {
    return {
      apiKey: cached.apiKey, orderId: cached.orderId, callbackUrl: cached.callbackUrl,
      includeUploads: cached.includeUploads, qty: cached.qty, orientation: cached.orientation,
    };
  }

  // Cache miss — purge stale entries then fetch from Django.
  evictExpired();

  const url = `${INTERNAL_API}/embed/session/validate?token=${encodeURIComponent(embedToken)}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (INTERNAL_SECRET) headers['X-Internal-Secret'] = INTERNAL_SECRET;

  try {
    const res = await fetch(url, { headers, cache: 'no-store' });
    if (!res.ok) {
      // Token is invalid or revoked — remove any stale cache entry.
      tokenCache.delete(embedToken);
      return null;
    }
    const data = await res.json();
    const apiKey: string | null = data.api_key ?? null;
    if (apiKey) {
      const orderId: string | null = data.order_id || null;
      const callbackUrl: string | null = data.callback_url || null;
      // Defaults true when absent so older Django builds / existing sessions
      // keep including uploads (backward-compatible).
      const includeUploads: boolean = data.include_uploads !== false;
      // Ordered quantity. Null unless the caller set one, and only a clean
      // positive integer counts — a malformed value must read as "no quantity"
      // rather than reach Django as a cap nobody asked for.
      const rawQty = data.qty;
      const qty: number | null =
        typeof rawQty === 'number' && Number.isInteger(rawQty) && rawQty > 0 ? rawQty : null;
      // Print orientation the caller's CMS chose. Only the two known words
      // count; anything else reads as "serve the layout as authored".
      const orientation: string | null =
        data.orientation === 'portrait' || data.orientation === 'landscape' ? data.orientation : null;
      tokenCache.set(embedToken, { apiKey, orderId, callbackUrl, includeUploads, qty, orientation, exp: now + CACHE_TTL_MS });
      return { apiKey, orderId, callbackUrl, includeUploads, qty, orientation };
    }
    return null;
  } catch {
    return null;
  }
}

// ── Path allowlist ───────────────────────────────────────────────────────────
// Embed sessions are scoped to customer-facing endpoints only. This guards
// against a stolen / replayed embed token being used to call ops or admin
// surfaces with the upstream API key.
type ProxyMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const GET_ONLY: readonly ProxyMethod[] = ['GET'];

// Prefix → the methods an embed session may use on it. Anything not listed is
// rejected, and a listed prefix rejects every method it does not name.
//
// The methods matter as much as the paths. This list used to be prefix-only,
// so "GET only" was a comment rather than a rule: `holidays`, `calendar-styles`
// and `fonts` all accept ops writes upstream, and the proxy injects the
// SESSION'S REAL API KEY. With an ops-flagged key behind the session (DIRECT is
// one, and it is what the documented local embed recipe uses) an embed token —
// which lives in a URL in the customer's browser — could PUT holiday data.
// Backend `_gate_ops` was the only thing standing in the way, and it passes for
// an ops key. Ops writes reach these same endpoints through the INTERNAL proxy
// with a PIA session, so restricting the embed side costs the ops UI nothing.
const ALLOWED_PATH_METHODS: Record<string, readonly ProxyMethod[]> = {
  'layouts': GET_ONLY,              // layout details (no list/manage)
  'layouts/masks': GET_ONLY,        // layout mask assets (calendar month artwork, backgrounds)
  // Layout templates: the customer picker lists a layout's published
  // templates and reads one; stickers are served at templates/assets/<file>.
  // The ops writes live under ops/templates and are never allowed here.
  'templates': GET_ONLY,
  'canvas-state': ['GET', 'PUT'],   // editor auto-save / restore
  'editor/render': ['POST'],        // server-side render submission
  'editor/init': GET_ONLY,          // batched layout + fonts on editor mount (C6)
  'render-status': GET_ONLY,        // poll render status
  'jobs': GET_ONLY,                 // download completed render
  'upload': ['POST', 'PUT'],        // init + complete are POST, chunk is PUT
  // A restored design's photos are held on the server; the editor shows a
  // preview of each, and the full photo when the customer zooms in. Read
  // only, and the upstream serves a photo only to the session's own order.
  'photos': GET_ONLY,
  'fonts': GET_ONLY,                // list fonts — PUT is ops-only, not via embed
  'embed/session': GET_ONLY,        // self-validate (rare; mostly internal)
  // P7.4 (PRD §5 Phase 7) — calendar customer-facing reads. Required for the
  // product preview to load holiday badges + Gen-Z palette swatches inside the
  // iframe. Reads only; the ops mutation routes live under /api/ops/*.
  'holidays': GET_ONLY,             // holidays for locale + year
  'calendar-styles': GET_ONLY,      // style presets + Gen-Z palettes
  // v1.11 auto-orientation. Customer-facing; POST-only stateless inference that
  // reads the uploaded image and returns {rotation, confidence, source}.
  // Persists nothing. Returns 503 when AUTO_ORIENTATION_MODE=off.
  'orientation': ['POST'],
  // A picture on a vector layout turned into what it prints as. Stateless.
  'vector/line-art': ['POST'],
  // Public (AllowAny) read-only flags the editor reads on mount to decide
  // whether to call orientation/detect at all. Carries no secrets by contract
  // — see ConfigView's docstring before adding fields to it.
  'config': GET_ONLY,
  // iPhone HEIC fallback. The in-browser decoder (heic2any, a 2021 libheif)
  // cannot read the tmap gain-map HDR format current iPhones write, and
  // Chrome/Firefox have no HEIC codec of their own — without this the
  // customer's photo is unusable inside the iframe. POST-only, stateless.
  'heic': ['POST'],
  // Which characters of a text box the print can't draw in its font (an
  // emoji in a script font), so the editor can warn before submit. POST-only,
  // stateless, reads no customer data.
  'text/printable': ['POST'],
  // The Icons tab's search, answered from our own cache of the Iconify
  // library. The icon pictures themselves are public at /api/icons/ and do
  // not come through this proxy.
  'icon-search': GET_ONLY,
};

export const ALLOWED_PATH_PREFIXES = Object.keys(ALLOWED_PATH_METHODS) as readonly string[];

export function isPathAllowed(p: string, method: string): boolean {
  if (!p) return false;
  // Longest match wins, so a more specific prefix ("editor/render") is not
  // shadowed by a broader one that happens to be checked first.
  let matched: readonly ProxyMethod[] | undefined;
  let matchedLen = -1;
  for (const [allowed, methods] of Object.entries(ALLOWED_PATH_METHODS)) {
    if ((p === allowed || p.startsWith(`${allowed}/`)) && allowed.length > matchedLen) {
      matched = methods;
      matchedLen = allowed.length;
    }
  }
  if (!matched) return false;
  // HEAD rides along with GET, the way the upstream treats it.
  const m = method.toUpperCase();
  return matched.includes((m === 'HEAD' ? 'GET' : m) as ProxyMethod);
}

async function handler(
  req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  const embedToken = req.headers.get('X-Embed-Token');
  if (!embedToken) {
    return NextResponse.json({ detail: 'X-Embed-Token header required' }, { status: 401 });
  }

  // Build the upstream URL — join the path segments
  const { path } = await params;
  if (!isSafeProxyPath(path)) {
    return NextResponse.json({ detail: 'Invalid path' }, { status: 400 });
  }
  const upstreamPath = (path || []).join('/');

  // Next's catch-all segments drop a trailing slash, but Django runs with
  // APPEND_SLASH. On GET that only costs a 301 (which fetch follows), but on
  // PUT/POST Django refuses to redirect — it cannot re-send the body — and
  // raises RuntimeError, surfacing as a 500. Autosave (PUT canvas-state/<id>/)
  // hit exactly that. Preserve whatever the caller sent.
  const trailingSlash = req.nextUrl.pathname.endsWith('/') ? '/' : '';

  // Path allowlist — reject ops/admin/anything not customer-facing BEFORE
  // we even validate the token, so attackers can't probe Django auth surfaces.
  if (!isPathAllowed(upstreamPath, req.method)) {
    return NextResponse.json(
      { detail: 'Path or method not permitted via embed proxy' },
      { status: 403 },
    );
  }

  const session = await resolveSession(embedToken);
  if (!session) {
    return NextResponse.json({ detail: 'Invalid or expired embed token' }, { status: 401 });
  }
  const { apiKey, orderId, callbackUrl, includeUploads, qty, orientation } = session;

  const upstreamUrl = `${INTERNAL_API}/${upstreamPath}${trailingSlash}${req.nextUrl.search}`;

  // Forward only safe, non-hop-by-hop headers. Accept-Encoding: identity
  // — see the matching note in /api/internal/proxy/[...path]/route.ts —
  // prevents the gzip-on-streaming-chunked truncation when nginx gzips the
  // browser-facing response.
  const contentType = req.headers.get('Content-Type');
  const forwardHeaders: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: req.headers.get('Accept') || 'application/json',
    'Accept-Encoding': 'identity',
  };
  // Inject the caller's order_id for the render endpoint so Django can track the job
  if (orderId) forwardHeaders['X-Order-ID'] = orderId;
  // Callback URL flows through the same header pattern. EditorRenderView reads
  // it and stamps onto CanvasData.callback_url; the Celery task POSTs the
  // completion payload to it. The customer in the iframe never sees this.
  if (callbackUrl) forwardHeaders['X-Callback-URL'] = callbackUrl;
  // Caller's session-time choice for whether the download ZIP includes the
  // customer's original uploads. Always sent so EditorRenderView snapshots it.
  forwardHeaders['X-Include-Uploads'] = includeUploads ? '1' : '0';
  // Ordered quantity, same pattern as X-Order-ID: the browser never sees a
  // number it could edit. editor/init echoes it so the editor caps against it,
  // and editor/render re-checks the submission against it. Omitted entirely
  // when the session carries none, which means "do not enforce".
  if (qty !== null) forwardHeaders['X-Order-Qty'] = String(qty);
  // Orientation, same pattern: editor/init turns the layout with it. The
  // render does not read this header; it looks the session up itself.
  if (orientation !== null) forwardHeaders['X-Order-Orientation'] = orientation;
  // The real client address, as nginx set it (it overwrites any value the
  // browser sent). Without this every customer reaches Django from the
  // frontend container's one address and shares a single per-IP rate-limit
  // bucket.
  const clientIp = req.headers.get('x-real-ip');
  if (clientIp) forwardHeaders['X-Real-IP'] = clientIp;
  // Only set Content-Type when we'll actually have a body — for GET/HEAD
  // it's meaningless and some upstreams reject the combination.
  if (contentType && req.method !== 'GET' && req.method !== 'HEAD') {
    forwardHeaders['Content-Type'] = contentType;
  }

  let body: BodyInit | null = null;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // For multipart/form-data (file uploads) stream the raw body bytes so the
    // multipart boundary is preserved exactly as the browser sent it.
    //
    // Wrap in a Blob (re-readable) instead of using the ArrayBuffer directly:
    // Node's undici-based fetch DETACHES an ArrayBuffer when it's transferred
    // to the network layer, so any 3xx redirect from the upstream (e.g.
    // Django's 301 to add a trailing slash on /api/canvas-state/<id>/) fails
    // the body re-send with "Cannot perform ArrayBuffer.prototype.slice on a
    // detached ArrayBuffer". A Blob owns its bytes and can be read again on
    // each retry, so redirects flow through transparently.
    const arrayBuf = await req.arrayBuffer();
    body = arrayBuf.byteLength > 0 ? new Blob([arrayBuf]) : null;
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers: forwardHeaders,
      body,
    });

    // Stream the response body through unbuffered. The previous
    // `await upstream.arrayBuffer()` pinned the entire ZIP (up to ~500 MB
    // for a 200-photo render) in the Next.js worker on every download.
    // Forward content-relevant response headers verbatim so the browser
    // sees the right filename (Content-Disposition) and progress
    // indicator (Content-Length).
    const passthroughHeaders = new Headers();
    const upstreamCT = upstream.headers.get('Content-Type');
    passthroughHeaders.set('Content-Type', upstreamCT || 'application/json');
    const upstreamCL = upstream.headers.get('Content-Length');
    if (upstreamCL) passthroughHeaders.set('Content-Length', upstreamCL);
    const upstreamCD = upstream.headers.get('Content-Disposition');
    if (upstreamCD) passthroughHeaders.set('Content-Disposition', upstreamCD);

    const responseStream = upstream.status === 204 || upstream.status === 304
      ? null
      : upstream.body;

    return new NextResponse(responseStream, {
      status: upstream.status,
      headers: passthroughHeaders,
    });
  } catch (err: any) {
    console.error('[embed-proxy] upstream error:', err);
    return NextResponse.json({ detail: 'Proxy error' }, { status: 502 });
  }
}

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
