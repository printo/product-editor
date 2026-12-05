# Data Lifecycle & Retention

What personal/customer data the Product Editor stores, where it lives, and how
it is deleted. Supports DPDP compliance (data minimisation + right to erasure).

**One retention clock.** Everything customer-facing expires on
`settings.EXPORT_RETENTION_DAYS` (env `EXPORT_RETENTION_DAYS`, default **7**;
**production currently runs 3**). Check the live value before answering a
retention question — `.env` on the prod host is authoritative, not this table.

Two things that used to be true and are worth un-learning:

- There is no separate 14-day file window and 30-day `CanvasData` window. Those
  disagreed — `expires_at` promised callers 30 days while the GC deleted at 14
  (7 under disk pressure), so a partner fetching on day 20 got a 404. All four
  sweeps now run off the single value above.
- `EXPORT_RETENTION_DAYS_UNDER_PRESSURE` **defaults to the same number**, so
  disk pressure no longer silently shortens retention below the `expires_at`
  already sent to a partner. Setting it lower re-opens that gap deliberately.

Since migration `0012`, `UploadedFile.expires_at` / `ExportedResult.expires_at`
are **stamped on the row at creation** and swept on that stored value — not
recomputed at sweep time. So lowering the env var no longer acts retroactively
on files whose expiry was already promised. **Deploy the migration before
lowering it.**

| Artifact | Where | Personal data? | Created by | Retention | Deleted by |
|---|---|---|---|---|---|
| Uploaded photos | `UPLOADS_DIR/<order_id>/` + `UploadedFile` rows | **Yes** — customer photos + `original_filename` | Chunked upload API (at Save & Continue; **and, since 2026-12-05, as each photo is added** on pages shown inside another site's page in Safari or any iPhone browser (`SERVER_PHOTO_COPIES=webkit`, the default; `all` widens it to every browser, `off` stops it), and wherever the browser will not keep photos, so a customer who adds photos and never submits also leaves them here until the clock runs out; a photo they remove from the design stays too), or `POST /api/upload/from-url` (a restored design's photo fetched from the embedding company's storage when the design is opened, so also for a reorder the customer opens and abandons; the same row and the same clock) | `EXPORT_RETENTION_DAYS`, stamped on the row | `garbage_collector_task` (every 6 h — 00:00/06:00/12:00/18:00 UTC); immediately by order purge |
| Chunk staging | `UPLOADS_DIR/.chunks/<upload_id>/` | Yes (partial photo bytes) | Chunked upload (in progress) | 24 h if never completed | GC stale-chunk sweep; order purge |
| Async render output | `EXPORTS_DIR/<job_id>/` + `RenderJob.output_paths` | Yes (composited photos) | `render_canvas_task` | `CanvasData.expires_at` = `created_at + EXPORT_RETENTION_DAYS` — the same value sent as webhook `expires_at` | GC; order purge |
| Manual-review hold | `CanvasData.requires_manual_review`, set when a webhook fails for good | Yes (holds the design and the output files past expiry) | `notify_caller_webhook_task` | `expires_at` + `MANUAL_REVIEW_GRACE_DAYS` (default 14); nothing clears the flag, so the hold is bounded by age | GC, once the grace has passed |
| Orphaned export dirs | `EXPORTS_DIR/<uuid>/` with no DB row | Yes (composited photos) | Renders killed mid-flight (OOM/SIGKILL) whose rows later cascaded away | retention + 1 day | `services/orphan_exports.py`, gated by `GC_ORPHAN_SWEEP` (`off`/`dry_run`/`delete`; **armed to `delete` in production since 2026-09-10** — see "Closed" below) |
| Sync render output | `ExportedResult` rows + files | Yes | `GenerateLayoutView` | `expires_at` stamped on the row (`is_deleted` soft-delete, tombstone dropped later) | GC; order purge (hard-delete) |
| Job design snapshot | `RenderJob.render_state` (the render contract as submitted with that job: frame transforms, text, photo paths and, when the caller wanted uploads, the `restore` block) | Yes (typed text, photo file names) | `EditorRenderView` via `RenderSubmissionService` | Same row lifetime as the job: deleted when its `CanvasData` expires | GC row delete (cascade from `CanvasData`); order purge (which also erases photos only an earlier job's snapshot names). In `render_jobs`, already schema-only in the weekly backups |
| Restore manifest | `RenderJob.restore_manifest` (the `restore.json` served in the uploads ZIP: the design as at submit, photo file names and pixel sizes) | Yes (typed text, file names) | `render_canvas_task`, only when the caller wants the uploads | Same row lifetime as the job: deleted when its `CanvasData` expires | GC row delete (cascade from `CanvasData`); order purge. In `render_jobs`, already schema-only in the weekly backups |
| Design state | `CanvasData` (incl. `editor_state` dataURL previews, `render_state`) | Yes (photo thumbnails, transforms) | Autosave + submit | `EXPORT_RETENTION_DAYS` | GC row delete; order purge |
| Embed sessions | `EmbedSession` rows (`order_id`, `callback_url`) | Partial (order id, caller URL) | `POST /api/embed/session` | 2 h token validity (sliding, extended while editing); **rows expire at `expires_at`, swept by GC** (2026-09-10, commit `56a2136`) | Order purge; `garbage_collector_task` deletes rows older than 30 days |
| API audit trail | `APIRequest` rows (`ip_address`, `user_agent`) | **Yes** (IP) | `APIRequestLoggingMiddleware` (one row per non-exempt API call) | `API_AUDIT_RETENTION_DAYS`, default **90** — deliberately outlives the data it describes, so "who touched this order" is still answerable | `garbage_collector_task`, independent of file retention |
| Database backups | `backups/daily/` (full) and `backups/weekly/` (PII-free) on the prod host (`scripts/backup.sh`) | **Daily: yes** — every Postgres table above, including `canvas_data.editor_state` and audit IPs. **Weekly: no** — the customer tables are dumped empty and the storage archive has no `uploads/` | Cron, 03:15 UTC | Daily **7 sets (7 days)**; weekly 4 sets, config only | `scripts/backup.sh` prune. An order purged after a dump is erased again on restore (purge ledger, below) |
| Client file cache | Browser IndexedDB (`file-store.ts`) | Yes (original photos) | Editor (B1 persistence) | Device-local; stale orders pruned after 7 days, evicted under quota pressure | Client-side prune (Phase 3); never leaves the device |
| Orientation detection | — | Yes (transient image bytes) | `POST /api/orientation/detect` | **Nothing persisted** — inference is stateless | n/a |
| HEIC conversion | — | Yes (transient image bytes) | `POST /api/heic/convert` | **Nothing persisted** — decode-and-return | n/a |

## On-demand erasure — `DELETE /api/ops/orders/<order_id>/purge`

Ops-only (Phase 4). Hard-deletes everything above tied to an `order_id` —
uploads, exports, `CanvasData` (cascades `RenderJob`), and `EmbedSession` —
**rows and files**, immediately, without waiting for the retention timer.

- Needs `?all_tenants=true` (every API key holding this order id) or
  `?api_key=<name>` (one tenant); without either it answers 400. Order ids are
  unique only per key, so two tenants can share one. `?force=true` overrides
  the guard that blocks purge while a render is still queued/processing.
- An order counts as found if anything exists for it: a saved design, an embed
  session, an upload row, or (all-tenant purges only) its upload folder. Until
  2026-10-07 only the first two counted, so an order holding only photos
  answered "No data found" with the photos still on disk; and `matched` counted
  designs only, so the endpoint answered 404 for an order it had just erased.
- Shared upload files still referenced by another surviving order are kept.
- Returns per-artifact counts, the API keys touched, and any best-effort file
  errors. Never on the embed-proxy allowlist (ops surface only).

**How the purge finds a customer's files** (fixed 2026-07-26, migration `0011` —
history in [`DPDP_ERASURE_GAP_PRD.md`](DPDP_ERASURE_GAP_PRD.md)):

- Primarily via **`UploadedFile.order_id`**, recorded at upload time from the
  `X-Order-ID` header or the request. This is the linkage that makes erasure
  provable — it does not depend on canvas state surviving.
- Plus `CanvasData.image_paths` / `render_state['image_paths']` for export
  files and older rows.

Previously only the second route existed, and autosave overwrote `image_paths`
with `[]` every 2 seconds, so the purge deleted the rows, reported
`files_deleted: 0` and left the photographs on disk. Autosave no longer writes
that field unless the caller actually supplies paths.

The response now reports **`erasure_complete`** and **`unlocated_upload_rows`**;
an incomplete erasure also logs a warning. A bare `files_deleted: 0` is no
longer indistinguishable from success.

**Uploads are stored per order** — `UPLOADS_DIR/<order_id>/` — so ownership is
visible in the path. An all-tenant purge deletes that directory outright, which
means it erases what is actually on disk rather than only what the database can
enumerate: a file whose row was lost is still found. A purge scoped to one key
deletes only that key's uploads, found through their rows, and leaves the folder
alone: the folder is per order id, not per key, so sweeping it would also erase
another tenant's photos for the same order id (it did, until 2026-10-07). Use
`?all_tenants=true` when the erasure must be complete. Direct partner API uploads
have no order and go to a shared `_no_order/` bucket, excluded from the
directory delete and cleaned by the GC on age.

**Verification sweep.** After the deletes commit, the purge re-checks every path
and directory it tried to remove, retries once, and returns anything still there
as `residual_files` / `residual_dirs`. Those feed `erasure_complete`, so a
deletion that silently failed (permission error, lock) can no longer report
success.

No legacy rows remain: the instance was reset to a fresh start before `0011`
landed, so there was nothing to backfill.

> **Careful:** `order_id=''` is the legitimate value for direct partner API
> uploads, which have no order context. Never write a cleanup that deletes rows
> by blank `order_id` — it would destroy valid current uploads.

## Backups and erasure

A database dump is a copy of data a customer may later ask us to erase. Two
controls keep that copy from outliving an erasure (closed 2026-10-13):

1. **The long-lived tier holds no customer data.** The weekly set
   (`pe-db-nopii-<ts>.dump`) is a `pg_dump --exclude-table-data` of
   `canvas_data`, `embed_sessions`, `uploaded_files`, `render_jobs`,
   `exported_results` and `api_requests`; its storage archive never contains
   `uploads/`. Customer data therefore sits in backups at most **7 days** (the
   daily tier). A new table that holds customer content or IPs must be added to
   `PII_TABLES` in `scripts/backup.sh` and to `test-backup-restore.sh`.
2. **A restore re-erases what was purged after the dump.** Every successful
   purge appends `{HMAC(order id, key or "*"), timestamp}` to
   `storage/purge_ledger.jsonl` (`services/purge_ledger.py`), outside Postgres so
   a restore cannot roll it back and with no order id in it. `scripts/restore.sh`
   runs `manage.py reapply_purges --since <dump time>` straight after
   `pg_restore`, which runs the normal purge for each match. A key-scoped entry
   matches only its own key; entries older than the dump are ignored, so an
   order id reused after its erasure survives. The GC trims entries older than
   `PURGE_LEDGER_RETENTION_DAYS` (default 45).

Limits worth knowing:

- **Rotating `SECRET_KEY` orphans the ledger** (the HMAC key derives from it): a
  restore would no longer re-erase older orders. Re-purge them first, or keep
  the old key until the daily sets from before the rotation have aged out (7 days).
- The ledger lives only on the prod host, as the backups do. Moving backups
  off-box means moving the ledger with them.
- A failed ledger write does not fail the erasure; the purge response says
  `ledger_recorded: false`. Re-run the purge or add the entry by hand.
- The `pe-opsconfig` archive (S3 `ops-config/`) holds holidays, styles, palettes
  and fonts, never personal data.
- Restore has not been rehearsed end to end against a real stack as of
  2026-10-13; run `scripts/test-backup-restore.sh` on prod after the first deploy.

## Known gaps (recommended follow-ups)

None currently open. See "Closed" below.

### Closed

- **Erased orders survived in database backups** — closed 2026-10-13. Dumps were
  kept up to ~28 days and a purge did not reach them. See "Backups and erasure".

- **Order purge skipped upload-only orders and over-reached when scoped** —
  closed 2026-10-07. An order holding only uploaded photos (no saved design, no
  embed session) answered "No data found" and kept the photos; a purge scoped to
  one key swept the order's whole upload folder and every upload row for the
  order id, another key's included; and `matched` counted designs only, so the
  endpoint answered 404 for orders it had just erased. Pinned by
  `api/tests/test_order_purge.py`, which runs the purge against Postgres and
  real files.
- **`GC_ORPHAN_SWEEP` was `dry_run` in production** — closed 2026-09-10.
  `GC_ORPHAN_SWEEP=delete` now runs on production; five independent safety
  guards must all hold before a directory is deleted (UUID-format name, not in
  live `RenderJob`/`ExportedResult`/`CanvasData`, age > retention + 1 day).
  Latest health check: 244 dirs scanned, 0 orphans. It is the one sweep that
  deletes on the *absence* of a DB row, which is why it shipped disarmed by
  default and needed a deliberate arm.
- **`EmbedSession` rows** accumulating after 2 h token expiry — closed 2026-09-10,
  commit `56a2136`. GC sweep now deletes rows with `expires_at < (now - 30 days)`,
  integrated into `garbage_collector_task`. Runs every 6 hours; results reported
  under `garbage_collector.embed_sessions_deleted` on `GET /api/celery/monitor/`.
  The rows hold `order_id` and caller `callback_url` (not customer photos), so the
  exposure was low, but the growth was unbounded.
- **`APIRequest` unbounded growth** — closed by migration `0014`. The rows are
  now swept on `API_AUDIT_RETENTION_DAYS` (90). Note the table was also *empty*
  until `0014`: the model shipped in the initial commit with nothing writing to
  it, so `APIRequest.objects.count()` read 0 for every key forever. During a
  leaked-key investigation that reads as proof a credential was never used, when
  it is only proof nothing was recorded.
- **Retention clock disagreement** (14 d files vs 30 d `expires_at`) — closed by
  migration `0012`. See the note at the top.

> **Audit blind spots are deliberate but load-bearing.** `/api/health`,
> `/api/config`, `/api/render-status/` and chunk `PUT`s are exempt from audit
> logging (`AUDIT_EXEMPT_PREFIXES` in `api/middleware.py`) — render-status alone
> produced ~1,500 rows/hour during one large job. The `/complete` call that
> finalises a stored file *is* recorded. If you add an endpoint that touches
> customer data, make sure no exemption matches it, or you create a silent gap
> in the erasure trail. `services/tests/test_audit_middleware.py` pins both
> directions.
