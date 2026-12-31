# printo.in storefront — `pe-callback` integration guide

**Audience:** the team owning [printo.in](https://printo.in)'s backend / storefront. **Scope:** receive the signed webhook fired by the Product Editor when a customer's render completes, then fetch the rendered ZIP and attach it to the customer's order.

**Status:** as of Aug 13, 2026 — adds `print_download_url` / `mock_download_url` / `uploads_download_url` to the webhook payload. `download_url` is unchanged and still supported. Source-of-truth: `notify_caller_webhook_task` in [`backend/django/api/tasks.py`](../backend/django/api/tasks.py). If the contract below disagrees with that task, the task wins.

This document is a complete drop-in implementation. Pick the handler that matches your stack (Node/TypeScript or Python/Django shown), wire the route, set the env vars, and you're done.

---

## Why this exists

The Product Editor is a **standalone print-file generator** — it does not push files into Printo's OMS or any other backend. When a customer in printo.in's storefront finishes designing in the embed iframe and hits **Save & Continue**:

1. Product Editor renders print PNGs (or PDFs) on Celery workers, at 300 DPI (150 for very large products).
2. When done, Product Editor POSTs a **signed webhook** to whatever URL printo.in passed in `EmbedSession.callback_url` at session creation.
3. printo.in's handler verifies the signature, fetches the ZIP from `download_url`, and attaches it to the order.

This handler is what completes step 3.

---

## Contract

### Webhook request — `POST <your callback_url>`

**Headers:**

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `X-Signature` | `sha256=<hex>` — HMAC-SHA256 of the **raw request body** with the api_key as the secret |

**Body — success:**

```json
{
  "order_id":             "PE-F5D6D769",
  "job_id":               "0c612ca1-465e-401f-9586-409f571580cd",
  "status":               "completed",
  "download_url":         "https://product-editor.printo.in/api/jobs/0c612ca1-.../download/",
  "print_download_url":   "https://product-editor.printo.in/api/jobs/0c612ca1-.../download/?content=print",
  "mock_download_url":    "https://product-editor.printo.in/api/jobs/0c612ca1-.../download/?content=mock",
  "uploads_download_url": "https://product-editor.printo.in/api/jobs/0c612ca1-.../download/?content=uploads",
  "expires_at":           "2026-06-04T14:39:11.123456+00:00",
  "file_count":           15,
  "layout_name":          "classic_4x6",
  "export_format":        "png",
  "qty_summary": {
    "ordered_qty":                     12,
    "placed_photos":                   8,
    "shortfall":                       4,
    "customer_acknowledged_shortfall": true,
    "summary":                         "Customer agreed to proceed with 8 photos instead of the 12 ordered."
  },
  "orientation": {
    "requested":   "portrait",
    "applied":     true,
    "reason":      null,
    "orientation": "portrait",
    "blocked":     null
  }
}
```

**`orientation` — whether the print was turned.** `null` for jobs submitted
before this existed. Otherwise it says what your session asked for and what we
did: `requested` is the value you sent (`null` if none or unrecognised),
`applied` is whether the layout was turned, `reason` says why not when it
wasn't, and `orientation` is the orientation of the file we printed, and `blocked` is why that layout can never be turned (same codes as `reason`), or `null` when it can. See
[section 4c](#4c-ask-for-portrait-or-landscape-optional-as-of-oct-23-2026).

**`qty_summary` — what the customer actually sent for print.** Present when the
embed session was created with `qty` on a single-surface product, and on **every
calendar** order; **`null`** otherwise (no qty sent, two-sided products, books,
vector prints, and products our ops team has marked as one design per order), so
guard for null.

**Calendars are measured against their own pages, not your `qty`.** For a
calendar, `qty` is how many calendars were bought and says nothing about photos,
so `ordered_qty` is the number of photos the calendar layout needs for every page
to have its own (12 for a month-a-page calendar, 1 for a one-page year poster,
whatever a future layout declares). Pages without their own photo repeat the
customer's photos in order. The `summary` line reads *"Customer added photos for
all 12 calendar pages."* or *"Customer agreed to proceed with 4 photos for the 12
calendar pages; the other 8 repeat those photos."*

| Field | Meaning |
|---|---|
| `ordered_qty` | How many photos the `qty` you set stands for: the same number for a product with one photo space, `qty` × spaces for one with several |
| `placed_photos` | Photos actually placed for print, counted by our server from the submission (one photo repeated into 3 slots counts as 3, also when the editor repeats it by itself to fill the last sheet) |
| `shortfall` | `ordered_qty − placed_photos`, never below 0 |
| `summary` | One ready-to-display line for your production notes. Exactly one of: *"Customer agreed to proceed with 8 photos instead of the 12 ordered."* · *"Customer submitted 8 photos instead of the 12 ordered (acknowledgement not received)."* · *"Customer submitted all 12 ordered photos."* Use the numeric fields for logic, this for humans |
| `customer_acknowledged_shortfall` | `true` when the customer was shown "You have uploaded only X out of Y photos" and chose to submit anyway. Always `false` when `shortfall` is 0 |

Use it as the production reference: e.g. *"Customer agreed to print 8 instead of
the 12 ordered."* The counts come from our server, not the browser. Only the
acknowledgement flag reflects the editor UI; a shortfall with
`customer_acknowledged_shortfall: false` means the submission didn't come
through the current editor. It is included in the signed body, so verify the
signature before trusting it like any other field.

**Which URL should you use?** All four point at the same completed job and take
the same Bearer auth. They differ only in what the ZIP contains:

| Field | ZIP contains | Use when |
|---|---|---|
| `download_url` | `1_customer_uploads/` + `2_mock/` + `3_print/`, in folders | You want one archive and will split it yourself |
| `print_download_url` | the print files (300 DPI; 150 for very large products), flat at the root | You store print files in their own field |
| `mock_download_url` | the small web preview JPEGs, flat at the root | You store mocks in their own field — this is the small, fast one |
| `uploads_download_url` | the customer's original photos, flat at the root | You need the originals |

`download_url` is unchanged from v1.8 and is **not** deprecated — if you already
read it, nothing needs to change. The three split URLs were added (Aug 2026) for
storefronts that keep mock and print in separate fields, so they can fetch each
directly instead of unpacking and sorting one archive.

`uploads_download_url` is **`null`** when the embed session was created with
`include_uploads: false` — there is nothing behind it in that case, so guard for
null rather than assuming a string.

**Vector layouts:** the print file is a vector PDF
and the webhook says `export_format: "pdf"`. The design may hold no uploaded
file at all, so `uploads_download_url` can be `null` even with
`include_uploads: true`. `qty_summary` is `null`. With no uploads there is also no
`restore.json`, so such a design cannot be brought back for a reorder yet.

Nothing is duplicated on our disk: the split is served by a `?content=` filter
over the same rendered files.

**Body — failure:** (sent best-effort if delivery fails after all retries are exhausted)

```json
{
  "order_id":    "PE-F5D6D769",
  "job_id":      "0c612ca1-465e-401f-9586-409f571580cd",
  "status":      "failed",
  "error":       "Render failed",
  "layout_name": "classic_4x6"
}
```

`error` is one of a few fixed texts and never an exception's own message: `Render failed` (the general case), `Render timed out after <n>s`, `Render exceeded … memory limit …`, or `Server storage is full …`. Treat it as a reason to show or log, not to parse. `job_id` always names the job this notice is about, **including when you submitted the same `order_id` again while the first job was still queued**: each job renders, and each notice describes, the design it was submitted with (since 2026-11-18). A notice for a job older than that change may name the order's latest job instead.

**Expected response from your handler:** `200 OK` (or any 2xx). Anything else is treated as a delivery failure — Product Editor retries up to **6 attempts total** (1 initial + 5 retries) with exponential backoff `2^n` seconds: 1, 2, 4, 8, 16 s. Per `notify_caller_webhook_task` `max_retries=5` in [`backend/django/api/tasks.py`](../backend/django/api/tasks.py).

### ZIP fetch — `GET <any of the four *_download_url values>`

**Headers:**

| Header | Value |
|---|---|
| `Authorization` | `Bearer <YOUR_PRINTO_API_KEY>` — same key your storefront uses to create embed sessions |

**Response:** `200 OK` with `Content-Type: application/zip`, body = the ZIP archive. The combined archive is typically 30–500 MB depending on canvas count; the mock archive is a small fraction of that. The download is streamed; do not buffer in memory.

**Archive layouts:**

```
download_url          →  1_customer_uploads/001_IMG_1258.jpg
                         1_customer_uploads/restore.json
                         2_mock/classic_4x6_1_preview.jpg
                         3_print/classic_4x6_1.png

print_download_url    →  classic_4x6_1.png          ← flat, no folder
mock_download_url     →  classic_4x6_1_preview.jpg  ← flat, no folder
uploads_download_url  →  001_IMG_1258.jpg           ← flat, no folder
                         restore.json
```

A single-part archive puts its files at the root, since a folder containing only
one kind of file is just an extra level to walk. The combined archive keeps its
three numbered folders exactly as before.

**The print file's pixel size follows the layout's bleed area, not the preview
canvas** (as of Oct 26, 2026). For a physical photo frame the layout prints only
the photo plus the strip the frame hides or the trimmer removes, so a file in
`3_print/` can be smaller than the canvas the customer saw. It is still one
file per printed side, however many photo windows that side has. The mock in
`2_mock/` always shows the full design the customer saw, frame picture
included, at the canvas's own proportions, so it is the right image for a cart
or order preview. `file_count` counts the same files as before. A layout that
prints its whole canvas is unchanged, byte for byte.

**A split canvas has one print file per panel (as of Dec 31, 2026).** One
photo goes across several panels, so `3_print/` holds one file for each and
`file_count` counts them all, while `2_mock/` still holds exactly one picture:
the panels pushed apart, as they will hang. The customer adds one photo,
whatever quantity is ordered.

**A print PNG can have a transparent background (as of Nov 30, 2026).** For a
product printed straight onto its material (bags, garments, many gifts) we can
switch a layout to a transparent background. Its print PNG is then RGBA and
see-through wherever the customer placed nothing, so no white box is printed;
the mock (`2_mock/`) stays an ordinary JPEG showing the design on the product.
It is set per layout by our ops team, every other layout is unchanged, and
nothing in the webhook or the URLs differs. If your pipeline flattens PNGs,
flatten these onto the product colour, not white or black. `export_format:
"pdf"` is refused with a 400 for such a layout, because a PDF page cannot be
see-through.

**The uploads part and `restore.json`** (as of Nov 2026). Product Editor keeps
nothing past its retention (`expires_at` on the webhook). If you want a customer
to reopen or reorder a design after that, keep your own copy of the uploads
archive: it now holds everything needed to bring the design back.

- **Photos are named `001_<original name>`, `002_…`.** Each distinct photo
  appears once, however many times the design uses it, and the number keeps two
  different photos with the same name apart. Besides the photos in the photo
  windows, the archive now carries the customer's own image stickers and the
  photos they placed on calendar dates. The bytes are the bytes the customer's
  browser sent: nothing is re-encoded.
- **`restore.json`** sits beside them:

```jsonc
{
  "schema_version": 1,                    // bumped on any breaking change to this file or to editor_state
  "order_id": "576621",                   // the order_id of your embed session
  "render_job_id": "<uuid>",              // the job_id of the webhook
  "layout_name": "classic_4x6",
  "layout_version": 3,                    // the layout as it was when this was rendered
  "created_at": "2026-11-05T04:45:00+00:00",   // UTC
  "editor_state": { },                    // the design exactly as at submit; null from an older editor build
  "photos": [                             // one entry per distinct photo in this archive
    {
      "file_id": "<the id editor_state refers to this photo by>",   // null when the editor sent none
      "upload_id": "<our upload id>",
      "kind": "frame",                    // frame | overlay | calendar
      "zip_entry": "001_IMG_1258.jpg",    // the exact, unique entry name in this archive
      "original_name": "IMG_1258.jpg",
      "size_bytes": 4821331,
      "content_type": "image/jpeg",
      "width": 4032, "height": 3024       // pixels, as stored
    }
  ]
}
```

Store `restore.json` unchanged and treat `editor_state` as opaque: only the
editor reads it, and it will keep reading every `schema_version` it has ever
written. A job rendered before this existed has no `restore.json` and keeps the
customer's own file names, one entry per photo window. The file is absent from
`print_download_url` and `mock_download_url`, and from any archive when the
session set `include_uploads: false`. Fetch the archive before `expires_at`:
after that it is gone from our side for good.

**Status codes worth handling:**

| Code | Meaning |
|---|---|
| `200` | ZIP follows |
| `404` on `mock_download_url` | No previews could be generated for this job. Returned deliberately instead of a valid-looking empty ZIP, so you never store a 22-byte archive against an order |
| `404` on `uploads_download_url` | The originals were not kept (or have since been swept — see `expires_at`) |
| `409` | The job is not finished. Should not happen from a `status: completed` webhook |

---

## Drop-in handler — Node.js / TypeScript (Express, NestJS, etc.)

```ts
// printo-in/src/routes/pe-callback.ts
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { Readable } from 'node:stream';
import { writeFile } from 'node:fs/promises';

const PRINTO_API_KEY = process.env.PRODUCT_EDITOR_API_KEY!; // shared secret + bearer for download

const router = Router();

// Use a body parser that gives you the RAW bytes — Express's default
// `express.json()` consumes the stream and you can't recompute the HMAC.
// Mount this route BEFORE express.json() with `express.raw()`:
//   app.use('/api/internal/pe-callback', express.raw({ type: 'application/json' }))

router.post('/api/internal/pe-callback', async (req: Request, res: Response) => {
  // 1. Verify the HMAC signature on the raw body
  const sigHeader = req.header('X-Signature') ?? '';
  const expected = sigHeader.startsWith('sha256=') ? sigHeader.slice(7) : '';
  const actual = crypto
    .createHmac('sha256', PRINTO_API_KEY)
    .update(req.body) // req.body is a Buffer when express.raw() is used
    .digest('hex');

  if (
    expected.length !== actual.length ||
    !crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))
  ) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // 2. Parse + validate the payload
  let payload: {
    order_id: string;
    job_id: string;
    status: 'completed' | 'failed';
    download_url?: string;
    // Split archives (Aug 2026). uploads_download_url is null when the
    // session opted out of shipping the customer's originals.
    print_download_url?: string;
    mock_download_url?: string;
    uploads_download_url?: string | null;
    expires_at?: string;
    file_count?: number;
    layout_name?: string;
    export_format?: 'png' | 'pdf';
    // null for jobs submitted before orientation existed. See section 4c.
    orientation?: {
      requested: 'portrait' | 'landscape' | null;
      applied: boolean;
      reason: string | null;
      orientation: 'portrait' | 'landscape' | 'square' | null;
      blocked: string | null;
    } | null;
    // null unless the session set qty on a single-surface product.
    qty_summary?: {
      ordered_qty: number;
      placed_photos: number;
      shortfall: number;
      customer_acknowledged_shortfall: boolean;
      summary: string;
    } | null;
    error?: string;
  };
  try {
    payload = JSON.parse(req.body.toString('utf-8'));
  } catch {
    return res.status(400).json({ error: 'Malformed JSON' });
  }

  // 3. Branch on status
  if (payload.status === 'failed') {
    // Surface the failure to the order — operator review.
    await markOrderRenderFailed(payload.order_id, payload.error ?? 'unknown');
    return res.status(200).json({ ok: true });
  }

  if (payload.status === 'completed' && payload.download_url) {
    // 4. Fetch the ZIP. Do this OUT-OF-BAND so this handler returns fast —
    //    Product Editor has a 10s timeout and will retry on slow responses.
    queueDownloadJob({
      orderId: payload.order_id,
      jobId: payload.job_id,
      // Prefer the split archives so mock and print land in their own
      // fields; fall back to the combined one for older jobs.
      printUrl: payload.print_download_url ?? payload.download_url,
      mockUrl: payload.mock_download_url,
      downloadUrl: payload.download_url,
      expiresAt: payload.expires_at,
      fileCount: payload.file_count,
      layoutName: payload.layout_name,
      exportFormat: payload.export_format,
    });
    return res.status(200).json({ ok: true, queued: true });
  }

  return res.status(400).json({ error: 'Unknown status' });
});

// Background fetcher (run via your existing job queue: BullMQ, Sidekiq-equivalent, etc.)
export async function fetchAndAttachRenderedFiles(args: {
  orderId: string;
  jobId: string;
  downloadUrl: string;
}): Promise<void> {
  const res = await fetch(args.downloadUrl, {
    headers: { Authorization: `Bearer ${PRINTO_API_KEY}` },
  });
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);

  // Stream to disk / S3 — don't buffer in memory; ZIP can be 500 MB+.
  const tempPath = `/tmp/pe-${args.jobId}.zip`;
  const file = Readable.fromWeb(res.body as any);
  // ... pipe to S3 via your existing uploader, OR:
  await writeFile(tempPath, file as any);

  await attachZipToOrder(args.orderId, tempPath);
}

// Stubs you'll wire to your storefront's order model:
async function markOrderRenderFailed(orderId: string, reason: string) { /* ... */ }
async function queueDownloadJob(payload: any) { /* enqueue to BullMQ etc. */ }
async function attachZipToOrder(orderId: string, zipPath: string) { /* ... */ }

export default router;
```

---

## Drop-in handler — Python / Django (DRF)

```python
# printo_in/api/views.py
import hmac
import hashlib
import json
import logging
import os

import requests
from django.http import HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

logger = logging.getLogger(__name__)
PRINTO_API_KEY = os.environ['PRODUCT_EDITOR_API_KEY']  # shared secret + bearer


@csrf_exempt
@require_POST
def pe_callback(request):
    # 1. Verify HMAC against the RAW body (request.body, not request.data)
    sig_header = request.headers.get('X-Signature', '')
    expected = sig_header.removeprefix('sha256=') if sig_header.startswith('sha256=') else ''
    actual = hmac.new(
        PRINTO_API_KEY.encode('utf-8'),
        request.body,
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected, actual):
        return JsonResponse({'error': 'Invalid signature'}, status=401)

    # 2. Parse payload
    try:
        payload = json.loads(request.body)
    except json.JSONDecodeError:
        return JsonResponse({'error': 'Malformed JSON'}, status=400)

    status = payload.get('status')
    order_id = payload.get('order_id')

    # 3. Branch on status
    if status == 'failed':
        mark_order_render_failed.delay(order_id, payload.get('error', 'unknown'))
        return JsonResponse({'ok': True}, status=200)

    if status == 'completed' and payload.get('download_url'):
        # Split archives (Aug 2026): fetch mock and print separately so each
        # lands in its own field. Falls back to the combined archive for jobs
        # rendered before this shipped. uploads_download_url may be None.
        print_url = payload.get('print_download_url') or payload['download_url']
        mock_url = payload.get('mock_download_url')
        # e.g. "Customer agreed to print 8 instead of 12" — None when no qty.
        qty_summary = payload.get('qty_summary')
        # Fetch out-of-band — Product Editor has a 10s webhook timeout.
        fetch_and_attach_rendered_files.delay(
            order_id=order_id,
            job_id=payload['job_id'],
            download_url=payload['download_url'],
            expires_at=payload.get('expires_at'),
            file_count=payload.get('file_count'),
            layout_name=payload.get('layout_name'),
            export_format=payload.get('export_format'),
        )
        return JsonResponse({'ok': True, 'queued': True}, status=200)

    return JsonResponse({'error': 'Unknown status'}, status=400)


# Celery task — fire-and-forget, retries via Celery's own machinery.
from celery import shared_task


@shared_task(bind=True, max_retries=3, default_retry_delay=30)
def fetch_and_attach_rendered_files(
    self,
    order_id: str,
    job_id: str,
    download_url: str,
    **kwargs,
):
    try:
        with requests.get(
            download_url,
            headers={'Authorization': f'Bearer {PRINTO_API_KEY}'},
            stream=True,
            timeout=600,
        ) as resp:
            resp.raise_for_status()
            tmp_path = f'/tmp/pe-{job_id}.zip'
            with open(tmp_path, 'wb') as out:
                for chunk in resp.iter_content(chunk_size=1024 * 1024):  # 1 MB
                    out.write(chunk)

        attach_zip_to_order(order_id, tmp_path)
    except requests.RequestException as exc:
        raise self.retry(exc=exc)


@shared_task
def mark_order_render_failed(order_id: str, reason: str):
    # ... your storefront's order model update ...
    pass


def attach_zip_to_order(order_id: str, zip_path: str):
    # ... your storefront's order model update ...
    pass
```

---

## Wiring

### 1. Env vars

Add to your storefront's `.env`:

```bash
# Same api_key your storefront already uses to create EmbedSessions on
# Product Editor. Used for two things:
#   (a) HMAC-SHA256 verification of incoming webhooks (shared secret)
#   (b) Bearer auth when fetching the ZIP from download_url
PRODUCT_EDITOR_API_KEY=<the api_key from your existing embed setup>
```

The api_key is the **same value** you POST to Product Editor at `POST /api/embed/session` in the `Authorization: Bearer …` header. You already have this — no new key needed.

### 2. Route registration

```ts
// Express:
import peCallback from './routes/pe-callback';
app.use(peCallback);

// or NestJS:
@Module({ controllers: [PECallbackController] })
```

```python
# Django urls.py:
from .views import pe_callback

urlpatterns = [
    path('api/internal/pe-callback', pe_callback),
    # ...
]
```

### 3. Tell Product Editor where to call you

When your storefront creates an embed session, include `callback_url`. **`order_id` is required on every session** (the call answers `400 order_id is required` without it): it ties the session to one order, and the editor reads and saves that order's design and no other.

```bash
curl -X POST https://product-editor.printo.in/api/embed/session \
  -H "Authorization: Bearer $PRODUCT_EDITOR_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "order_id": "PE-F5D6D769",
    "callback_url": "https://printo.in/api/internal/pe-callback"
  }'
```

The `callback_url` flows through the embed proxy to the backend, gets stamped onto `CanvasData`, and is the exact URL the webhook task POSTs to when render completes. No domain allowlist on Product Editor's side — auth is enforced by the api_key + HMAC. `callback_url` must be `https://` and ≤ 2000 chars.

### 4. Restrict uploads to the ordered quantity

Send `qty` in the session body — the same call as `order_id` and
`callback_url`:

```bash
curl -X POST https://product-editor.printo.in/api/embed/session \
  -H "Authorization: Bearer $PRODUCT_EDITOR_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "order_id": "PE-F5D6D769",
    "callback_url": "https://printo.in/api/internal/pe-callback",
    "qty": 12
  }'
```

`qty` is the number of items the customer ordered (prints, sheets, frames): a
whole number from 1 to 10000. **On a layout with several photo spaces it still
counts the items, not the photos**: `qty: 2` on a frame that holds 3 photos takes
up to 6 photos. Omit it and no quantity is enforced. A bad value is rejected with **400**
at session creation, so it fails at your call rather than silently at the
customer's:

| You send | Result |
|---|---|
| `12` | `qty: 12` |
| `"12"`, `" 12 "`, `12.0` | `qty: 12` — a numeric string or an integral float is accepted, so a form value or a JS client that lost the int/float distinction is fine |
| omitted, `null`, `""` | `qty: null` — "you did not specify"; nothing is enforced |
| `0`, `-5` | **400** `qty must be a positive integer.` |
| `1.5` | **400** `qty must be a whole number.` |
| `true`, `"abc"`, `[]` | **400** `qty must be a positive integer.` |
| `10001` | **400** `qty must not exceed 10000.` |

Note `0` is an error, not "unlimited" — it would otherwise cap every order at
nothing. Use omission for "no limit". `true` is rejected rather than read as
`1`, because a boolean here is a caller bug, not a one-item order.

The iframe URL stays exactly as it was — **do not put `qty` on it**:

```html
<iframe src="https://product-editor.printo.in/editor/layout/circle_48mm?token=<uuid>"></iframe>
```

That is the point of moving it. The quantity is stored on the session, injected
into every upstream call as a header the browser never sees, and re-checked when
the design is submitted. The customer cannot raise it by editing the URL.

At submit time, the cap is enforced by looking the quantity up directly from
your `EmbedSession` row (by `order_id` — not from that header), so it holds
the same way whether the customer goes through our iframe, or **your own
backend posts to `POST /api/editor/render` directly** with your api_key for
an order that has a `qty` set on its session.

"Ordered" below is `qty` × the photo spaces on one item, so plain `qty` for most products.

| Photos placed | Behaviour |
|---|---|
| More than ordered | **Blocked, twice.** A modal offers *Keep first N* (trims the selection) or *Choose again* (discards it) — there is no way to proceed with more in the editor. And `POST /api/editor/render` independently rejects an over-count submission with **400** for that order_id, whether it's called through the editor or posted to directly. |

`order_id` on `POST /api/editor/render` (header or body) and on `POST /api/layout/generate` must match `^[A-Za-z0-9_.\-]{1,64}$`, the same shape `POST /api/embed/session` has always required; anything else is a **400** (since 2026-11-18). The editor's own `PE-<hex>` ids qualify. |
| Fewer than ordered | **Allowed, with warnings.** A banner offers Auto-fill / pick-to-fill, and the pre-submit modal repeats the shortfall. The customer can still submit — they will receive fewer prints than ordered, and the server accepts it. |
| Exactly as ordered | Nothing shown. |

Under-upload is deliberately not blocked, on the server either: `qty` comes from
you, and treating it as a hard gate in both directions would let one wrong value
strand a real order at checkout. **If your storefront needs a guaranteed count,
read `qty_summary` on the completion webhook before accepting the order** —
that is still the only guarantee, and it always will be.

Applies to **single-surface products only** (photo prints, magnets, coasters).
Two-sided products, calendars and books have a surface count fixed by the
layout, which `qty` does not describe — it is ignored there.

**One design per order.** For products printed with the same design on every
piece (badges, letterheads, packaging), our ops team marks the layout and the
editor accepts one design whatever `qty` you send. You change nothing: keep
sending the real quantity. One print file comes back and `qty_summary` is
`null`; the number of copies is the quantity on your own order.

> **Migrating from the URL parameter.** `?qty=N` on the iframe URL still works
> as a fallback, so nothing breaks if you have not moved yet: the editor uses
> the session value when there is one and the URL value otherwise. But the URL
> parameter is browser-editable and **nothing server-side honours it** — only a
> `qty` sent in the session body is actually enforced. Move it and drop it from
> the URL.

### 4b. Start the customer on a template (optional, as of Oct 13, 2026)

A **template** is ready-made decoration (background, text, stickers) our ops
team builds for a layout. Customers can pick one inside the editor on their
own; the two fields below let you drive that from your side. Both are
optional and nothing changes for you if you send neither.

**Open the editor on a specific template.** Send `template_id` when you
create the session. We check that the template is published, look up the
layout it belongs to, and answer with a ready `editor_url`, so you do not
need to know the layout:

```bash
curl -X POST https://product-editor.printo.in/api/embed/session \
  -H "Authorization: Bearer $PRODUCT_EDITOR_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "order_id": "PE-F5D6D769",
    "callback_url": "https://printo.in/api/internal/pe-callback",
    "template_id": "retro-birthday"
  }'
```

```json
{
  "token": "a3f1c2d4-…",
  "editor_url": "/editor/layout/classic_4x6?token=a3f1c2d4-…&template=retro-birthday",
  "template_id": "retro-birthday",
  "template_flow": false,
  "embed_url_template": "/editor/layout/{layout_name}?token=a3f1c2d4-…"
}
```

Put `editor_url` in the iframe `src` (prefixed with our host). The customer
lands in the editor with the template chosen and is asked to add photos; each
photo becomes a card with the decoration on it. An unknown or unpublished
`template_id` is rejected with **400** at your call. If a customer comes back
to an order they already worked on, their saved design wins over the template
in the link.

**Make picking a template the first step.** Send `template_flow: true` and
build the iframe URL from `embed_url_template` as usual (it now ends in
`&template_flow=1`). The editor opens its template picker before anything
else, over the dimmed page, with a "Start blank" choice (closing the picker
is the same as choosing that). Without `template_flow` the customer is not
asked and reaches templates from the toolbar's Templates button; the empty
page itself no longer offers them. Nothing happens either way when the
layout has no templates, or when the customer comes back to a saved design.
(Our own dashboard always asks first; the switch is yours in the embed.)

**List templates on your own product pages.** `GET /api/templates?layout=<name>`
with your API key returns the layout's published templates
(`id`, `displayName`, `thumbnailUrl`, …), and `GET /api/layouts` now carries a
`templateCount` per layout. Template ids are lowercase slugs chosen by our ops
team and never change once created.

**One template, several layouts (as of Oct 28, 2026).** Our ops team can offer
a template on every layout whose print areas plus their bleed (the bleed area)
are the same size as on the layout it was designed on, for example one birthday design
for a 4x6 print inside a one-inch frame and the same print inside a half-inch
frame. Each template
carries `layoutName`, the layout it was designed on, and `alsoOn`, the other
layouts it is offered on; `GET /api/templates?layout=<name>` lists it on every
one of them and `templateCount` counts it on each. Nothing changes for the
session call: `template_id` still answers with an `editor_url` for the layout
the template was designed on. To open it on one of the `alsoOn` layouts
instead, build the iframe URL from `embed_url_template` with that layout's name
and append `&template=<template_id>`, exactly as `editor_url` does; a template
that is not offered on the layout in the URL is ignored with a notice in the
editor, never an error.

**A template faces one way (as of Oct 29, 2026).** A template is designed for
the layout in one orientation and carries it as `facing` (`portrait`,
`landscape`, or `square` when its print areas are square). It is offered only
on orders facing the same way: when your session's `orientation` turns the
layout (see "Print orientation" above), `GET /api/templates?layout=<name>`
served for that session lists the templates facing that way and none of the
others, and nothing is ever turned to fit. The template catalogue you read with
your API key (`GET /api/templates?layout=<name>` without a session) is the
layout as drawn; filter on `facing` to show your customers the ones their
orientation will offer. `GET /api/layouts` carries `templateCounts`
(`{"portrait": n, "landscape": n}`) beside `templateCount` for the same
reason. Sending a `template_id` together with an `orientation` (or none) under
which that template would not be offered is a **400** at the session call,
with the facing named, so a customer never lands in the editor without the
template you promised.

### The layout identifier in your iframe URL is a permanent, stable key (as of Sep 16, 2026)

The layout identifier in your iframe URL (`circle_48mm` above) used to be
renameable by our ops team — and a rename broke your embed outright, since a
renamed-away identifier 404'd immediately and permanently with no way for you
to know short of a customer complaint. That's closed now, in two steps taken
the same day: first an alias so a rename wouldn't break you, then removing
the ability to rename a layout's identifier at all. **`name` is immutable
once a layout is created** — nothing on our side can ever change it out from
under you again, so an iframe URL you build today is safe to hardcode
indefinitely. **You don't need to do anything.**

Cosmetic product names are now a separate field: every layout response
(`GET /api/layouts`, `GET /api/layouts/<name>`) also carries `displayName` —
the human-readable name our ops team curates, independent of `name`. It's
optional for you: `name` alone is all your iframe URL needs, but if you show
customers a product name of your own before they reach the iframe, pulling
`displayName` instead of formatting `name` yourself will match what they see
once the editor loads.

A handful of layouts were renamed before this closed — those still resolve
under their pre-rename identifier via a permanent alias, so nothing to fix on
your end even for those.

### 4c. Ask for portrait or landscape (optional, as of Oct 23, 2026)

Each layout is drawn one way round. If your CMS knows the product should print
the other way, send `orientation` when you create the session and we turn the
layout for you, so nobody has to create a second layout:

```json
POST /api/embed/session
{ "order_id": "EXT-JOB-123", "orientation": "portrait" }
```

`orientation` is `"portrait"` or `"landscape"` (case does not matter). The
iframe URL does not change. What the customer sees in the editor, the mock
files and the print files all use the same turned layout, and each photo is
re-fitted into its new frame.

**This never makes a session or an order fail.** The layout is served exactly
as it is drawn when:

| Situation | `reason` in the webhook |
|---|---|
| you send no `orientation` | `not_sent` |
| the value is not `portrait` or `landscape` | `invalid_value` |
| the layout is already that orientation | `already_that_orientation` |
| the layout is square | `square_layout` |
| the layout is switched off for turning, or is a calendar or book | `not_rotatable` |
| the layout has fixed text or sticker overlays | `has_overlays` |
| either of the layout's masks (frame picture or artwork) is an SVG | `svg_mask` |

The session response echoes `orientation` (or `null` if it was dropped). It
cannot say whether the layout will be turned, because the layout is named only
in the iframe URL; the `orientation` object on the completion webhook and on
`GET /api/editor/init` is where `applied` and `reason` appear. A turned layout
is turned a quarter turn **clockwise**. Layouts with a template picker show no
template when the layout is turned.

**Know before you ask.** `GET /api/layouts` (and its `?fields=summary` form)
carries `orientationInfo` on every layout: `{ "orientation", "blocked" }`.
`orientation` is how the layout is drawn (`portrait`, `landscape`, `square`, or
`null` when it has no readable canvas) and `blocked` is why it can never be
turned (`not_rotatable`, `has_overlays`, `svg_mask`,
`square_layout`), or `null` when it can. A layout with `blocked` set is always
served as drawn, whatever you send.

```json
{ "name": "classic_4x6", "orientationInfo": { "orientation": "landscape", "blocked": null } }
```

**Do not send `orientation` for a product until Printo has confirmed that
layout prints correctly turned.** Until then it is safe to leave out; nothing
changes without it.

### 4d. Find layouts by tag (optional, as of Oct 25, 2026)

Printo ops tag layouts (Photo Prints, Wedding, …) and a layout can carry
several tags. Each tag has a **key**, such as `photo_prints`, which never
changes, and a **name**, which ops may rename at any time. Store and match on
the key.

Every layout response (`GET /api/layouts`, `?fields=summary`,
`GET /api/layouts/<name>`, `GET /api/external/layouts/<name>`) carries both:

```json
{ "name": "classic_4x6", "tagKeys": ["photo_prints", "wedding"], "tags": ["Photo Prints", "Wedding"] }
```

`tagKeys` and `tags` are in the same order. `tags` holds names exactly as it
always has, so anything already reading it keeps working; it changes only
when ops rename a tag.

To list the tags, or to fetch only the layouts with one tag:

```
GET /api/layout-tags
→ { "tags": [ { "key": "photo_prints", "name": "Photo Prints", "isActive": true, "layoutCount": 14 }, … ] }

GET /api/layouts?tag=photo_prints          # works with &fields=summary too
```

Both use the same Bearer API key as the rest of this guide. A tag ops have
switched off shows `"isActive": false`: it is no longer offered to new
layouts but stays on the layouts that already carry it. Tags are never
deleted, so a key you stored keeps resolving. An unknown key in `?tag=`
returns an empty list, not an error.

### 4e. Let Product Editor fetch restored photos from your storage (optional, as of Nov 2026)

When a design is brought back from the copy you keep (see `restore.json` under ZIP fetch), its photos reach the editor as links to your storage. Product Editor's server fetches each photo from its link when the design is opened, shows the customer a smaller preview, and prints from the original. The customer's device never loads from your storage, so no CORS setting is needed on it.

Each photo is fetched once per order and kept for our normal retention: reopening or refreshing the same order does not fetch it again. Expect one request per photo as a design opens (about 200 within a minute for a 200-photo order), from our server, with the user agent `ProductEditor-PhotoFetch/1.0`.

This is off until you tell us which host to fetch from. We list it against your API key; a link on any other host is refused.

What the host must do:

- Serve each photo at a plain `https://` link on the standard port, with no user name or password in it.
- Answer `200` with the file itself. **Redirects are not followed**, and a login page, cookie wall or bot check will read as a failure.
- Resolve to a public address.
- Send the original file, at most `50 MB`, in a format the editor accepts (JPEG, PNG, WebP).
- Keep the link working for at least the length of an editing session.

Give us the exact host name as it appears in your links (for example `files.example.com`): no wildcard, and a link on a sub-domain you did not name is refused.

### 4f. Reopen an earlier order in the editor (optional, as of Nov 2026)

Product Editor keeps a customer's design and photos only for its retention period. If you keep the uploads ZIP of an order (it carries `restore.json`, see ZIP fetch), you can open the editor on a **new** order with that earlier design already in place. Every reorder is a new session, a new order id and a freshly rendered job.

**What you do**

1. Create the session as usual (`POST /api/embed/session` with the new `order_id`, `include_uploads: true` so the new order can be restored later too).
2. Add `restore_order_id=<your reference for the earlier order>` to the iframe address: `/editor/layout/<layout>?token=<token>&restore_order_id=<reference>`. The reference is yours (letters, digits, `_`, `.`, `-`, at most 64); Product Editor's server never receives it.
3. Listen for the editor's request and answer it from the page that holds the iframe:

```js
window.addEventListener('message', async (event) => {
  if (event.origin !== 'https://product-editor.printo.in') return;
  const msg = event.data;
  if (msg?.type === 'pe:restore_request') {
    // msg = { type, orderId, restoreOrderId }
    // YOU decide whether this signed-in customer may have restoreOrderId.
    const kept = await loadKeptOrder(msg.restoreOrderId);      // your storage
    event.source.postMessage(kept ? {
      type: 'pe:restore_data',
      orderId: msg.orderId,                 // echo it back unchanged
      schema_version: kept.restoreJson.schema_version,
      layout_version: kept.restoreJson.layout_version,   // lets the editor say "this product has changed"
      editor_state: kept.restoreJson.editor_state,
      photos: kept.restoreJson.photos.map((p) => ({
        file_id: p.file_id,                 // as in restore.json
        kind: p.kind,                       // as in restore.json: frame, overlay or calendar
        name: p.original_name,
        url: linkToYourCopyOf(p.zip_entry), // https, on the host we list for your key (4e)
      })),
    } : { type: 'pe:restore_data', orderId: msg.orderId, error: 'not_found' },
    event.origin);
  }
  if (msg?.type === 'pe:restore_result') {
    // msg = { type, orderId, restoreOrderId, status, reason?, photos: { total, loaded, failed } }
    // status: 'restored' | 'partial' | 'none'. Show your own message if you want one.
  }
});
```

**What to expect**

- The editor asks once as it opens, and waits **10 seconds**. Always answer, with the data or with `error`; silence reads as `none` / `timeout` and the customer gets an empty editor.
- The request is sent only when the new order has no design of its own yet. After the customer has edited it, their saved design is what reopens, and you are asked again only so the photos can be shown (same request, same answer).
- Photos are fetched by our server from your links (section 4e), a few at a time from the first card down; the customer sees each card fill in. Their crop, rotation, text and stickers are as they were.
- **An order with no `restore.json`** (rendered before this feature, or without `include_uploads`): send `editor_state: null` and the photos in their original order, each with `name` and `url` and no `file_id`. The editor places them again as a fresh selection and tells the customer that cropping may differ and that text and stickers were not saved. The same happens when the saved design no longer fits the product (it was changed, or you opened a different layout).
- When the design does come back but the layout has been saved since the order (`layout_version` differs), the customer sees a short notice to look the photos over.
- `pe:restore_result` carries `mode`: `design` when the whole design came back, `photos` when only the photos were placed again. Reasons when `status` is `none`: `timeout`, `declined` (you sent `error`), `invalid_reply`, `no_photos` (nothing usable in the reply), `design_in_progress` (the customer had already started adding photos).
- Only the page that directly holds the iframe is listened to. A reply from another window is ignored.

### 4g. Say how many colours the order prints in (optional, as of Dec 2026)

Only for products our ops team set up as a **colour vector print**. Send the
number in the same session call:

```json
{ "order_id": "PE-F5D6D769", "colours": 2 }
```

| You send | What happens |
|---|---|
| `colours` from 1 to 8 | The design prints in at most that many colours. `1` is one colour: black, or any one the customer picks on a product printed straight onto its material |
| nothing, `null` or an empty text | **The design prints in one colour** (black, or any one the customer picks on a product printed straight onto its material) |
| anything else (0, 9, `"two"`, 2.5) | **400** at your call |

The response echoes `colours`, or `null` when none was sent. Every other product
ignores the field, so it is safe to send always.

**Which products need it:** `GET /api/layouts/<name>` answers with
`"vectorOutput": true` and `"vectorInk": "colour"`. With `"vectorInk": "black"`
the product always prints in one colour, as with `1` above. With `vectorOutput` and no `vectorInk` it
prints in any colours, and the number is ignored.

**What the customer sees:** logos and icons become solid colours as they are
added. When the design uses more colours than the number, the closest ones become
one, and a message asks the customer to look before continuing. A shaded logo is
drawn in flat colours where it can be; photos and the rest usually become line art.
When a picture can print more than one way the customer picks: colour, black, white or their own colour. A sharp PNG gives the best result: a blurred or very
small logo can also turn into black lines.

**White** is not counted, except on a product printed straight onto its material
(a transparent background), where white is an ink of its own.

**Send it every time.** The number belongs to the session, not to the saved
design. If you open a second session for the same order, its number replaces the
first, including when you leave it out, so a design made in two colours turns
black. Reload an editor that is already open, or its order can be refused.

### 5. Firewall

Allow inbound HTTPS from Product Editor's egress IP range to your `/api/internal/pe-callback` endpoint. Confirm the IP set with infra; add to allowlist.

---

### 6. Daily request cap (optional, as of Oct 13, 2026)

Printo ops can put a daily cap on your API key. If one is set, every call
the key makes to this service counts (except health, config, render-status
polling and chunk uploads, which are not metered), and once the day's cap is
reached the API answers **`429 Too Many Requests`** with a `Retry-After`
header and a body like:

```json
{ "detail": "This API key has used its 5000 requests for today; the cap resets at midnight IST." }
```

The day rolls over at **midnight IST (18:30 UTC)**. By default no cap is set.
If you see a 429 that is not explained by the quantity rule above, ask Printo
ops to raise or clear the cap on your key rather than retrying in a loop.

## Testing locally

While developing the handler, point `callback_url` at a local tunnel (e.g. `https://<subdomain>.ngrok-free.app/api/internal/pe-callback`) and trigger an embed session + Save & Continue from your storefront. Watch your logs for the HMAC verification result.

For unit-testing the handler without Product Editor in the loop:

```ts
// Generate a valid signed payload for tests
import crypto from 'node:crypto';
const body = JSON.stringify({
  order_id: 'TEST-1',
  job_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  status: 'completed',
  download_url: 'https://product-editor.printo.in/api/jobs/aaaaaaaa-.../download/',
  print_download_url: 'https://product-editor.printo.in/api/jobs/aaaaaaaa-.../download/?content=print',
  mock_download_url: 'https://product-editor.printo.in/api/jobs/aaaaaaaa-.../download/?content=mock',
  uploads_download_url: 'https://product-editor.printo.in/api/jobs/aaaaaaaa-.../download/?content=uploads',
  expires_at: '2026-06-04T14:39:11.123456+00:00',
  file_count: 1,
  layout_name: 'classic_4x6',
  export_format: 'png',
  qty_summary: { ordered_qty: 12, placed_photos: 8, shortfall: 4, customer_acknowledged_shortfall: true, summary: 'Customer agreed to proceed with 8 photos instead of the 12 ordered.' },
  orientation: { requested: null, applied: false, reason: 'not_sent', orientation: 'landscape', blocked: null },
});
const sig = crypto
  .createHmac('sha256', process.env.PRODUCT_EDITOR_API_KEY!)
  .update(body)
  .digest('hex');

await fetch('http://localhost:3000/api/internal/pe-callback', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Signature': `sha256=${sig}`,
  },
  body,
});
```

---

## Common mistakes to avoid

| Mistake | Symptom | Fix |
|---|---|---|
| Letting `express.json()` parse the body before verification | HMAC always fails — the parsed body's stringification differs from the original bytes | Use `express.raw({ type: 'application/json' })` and verify against the raw `Buffer`, then `JSON.parse(buf.toString())` for the payload |
| Comparing HMAC with `===` instead of constant-time | Timing-attack vulnerable | Use `crypto.timingSafeEqual` (Node) / `hmac.compare_digest` (Python) |
| Using a hard-coded secret in the verification | Secret rotation breaks the integration silently | Read from env; rotate api_key on both sides simultaneously |
| Downloading the ZIP synchronously inside the webhook handler | Webhook timeouts (Product Editor's limit is 10 s); Product Editor retries up to 6 attempts; each retry creates duplicate downstream work | Enqueue a job and return 200 immediately; download in the worker |
| Storing the ZIP in memory before persisting | OOM at 500 MB renders | Stream with `iter_content` (Python) or `Readable.fromWeb` (Node) directly to S3/disk |
| Skipping the HMAC check entirely | Anyone who knows the URL can forge order completions | Don't |

---

## What also fires alongside the webhook

Inside the embed iframe, after Save & Continue, the browser posts a message to the parent:

```js
window.parent.postMessage(
  { type: 'pe:render_job', jobId: '<uuid>', orderID: '<order_id>' },
  parentOrigin // strictly locked, never '*'
);
```

This is purely for the storefront's **UX** ("your design is being prepared") — the actual file delivery happens via the webhook above. Don't rely on this message for fulfillment; it's optional and best-effort.

### `pe:back` — customer tapped the editor's Back button

```js
window.parent.postMessage(
  { type: 'pe:back', orderID: '<order_id>' },
  parentOrigin // strictly locked, never '*'
);
```

The embed editor shows a Back arrow (top-left, before the Printo logo). We deliberately do **not** use the browser's own back navigation for it: an iframe doesn't get its own back/forward stack — browsers keep one shared history per tab across the parent page and every frame in it — so calling browser-back from inside the iframe risks navigating **your** page backward unpredictably, or in the worst case taking the customer off your site entirely mid-checkout if there's nothing of yours earlier in that tab's history.

Instead we hand you the signal and let your frontend decide what "back" means in your own flow (close the step, navigate your own router, etc.) — same trust model as `pe:render_job`. **Until you add a listener for this message, the button is a safe no-op** — nothing happens, no navigation of any kind, so there's no urgency, but the Back button won't do anything for your customers until you wire it up.

---

## Reference

- Webhook fired by `notify_caller_webhook_task` in [`backend/django/api/tasks.py`](../backend/django/api/tasks.py). Task config: `max_retries=5`, retry delay `2 ** retry_number` seconds.
- Payload shape constructed in the same file (`webhook_payload = {...}`). Keep this doc in sync if the task changes.
- Embed-session creation: see `EmbedSessionView` in `backend/django/api/views/embed.py`.
- ZIP download endpoint: `RenderJobDownloadView` in `backend/django/api/views/downloads.py`. Streams via `StreamingHttpResponse`; safe for 500 MB+ payloads.
- Layout list, detail and tag filter: `ListLayoutsView` / `GetLayoutView` in `backend/django/api/views/layouts.py`; the tag list is `LayoutTagsView` in `backend/django/api/views/layout_tags.py`.
- Every endpoint above is also described in the API reference at `/docs/api/` (Scalar).
- Embed proxy path allowlist + token cache: [`frontend/nextjs/src/app/api/embed/proxy/[...path]/route.ts`](../frontend/nextjs/src/app/api/embed/proxy/[...path]/route.ts).
