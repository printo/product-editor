import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "dev-secret-key")
DEBUG = os.getenv("DEBUG", "0") == "1"  # default off so production-safe by absence

# Fail-fast (Phase 4): a predictable signing key in production silently
# forges sessions/CSRF/tokens. Under DEBUG=0 the key MUST be set to a real
# value — mirrors the EMBED_INTERNAL_SECRET fail-closed pattern.
if not DEBUG and (not SECRET_KEY or SECRET_KEY == "dev-secret-key"):
    from django.core.exceptions import ImproperlyConfigured
    raise ImproperlyConfigured(
        "DJANGO_SECRET_KEY must be set to a strong unique value in production "
        "(DEBUG=0). Refusing to boot with the development default."
    )
ALLOWED_HOSTS = [h.strip() for h in os.getenv("ALLOWED_HOSTS", "*").split(",") if h.strip()]
# Fail-fast: an unset ALLOWED_HOSTS falls back to "*", which turns off Django's
# Host-header check. Same pattern as the DJANGO_SECRET_KEY guard above.
if not DEBUG and "*" in ALLOWED_HOSTS:
    from django.core.exceptions import ImproperlyConfigured
    raise ImproperlyConfigured(
        "ALLOWED_HOSTS must list the real host names in production (DEBUG=0); "
        "refusing to boot with the wildcard."
    )
if "backend" not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append("backend")

# PUBLIC_HOST is the customer-facing hostname (no scheme). Used by webhook
# payloads to construct absolute `download_url` values the caller can fetch
# over the public internet — see `notify_caller_webhook_task` in api/tasks.py.
PUBLIC_HOST = os.getenv("PUBLIC_HOST", "")

# Static files (CSS, JavaScript, Images)
# https://docs.djangoproject.com/en/5.0/howto/static-files/

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "drf_spectacular",
    "corsheaders",
    "csp",
    "django_celery_beat",
    "django_celery_results",
    "api",
    "layout_engine",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "csp.middleware.CSPMiddleware",
    # GZipMiddleware compresses application/json + text responses (skipped for
    # already-encoded bodies and responses < 200 B). 70-80% bandwidth saving on
    # JSON-heavy endpoints (layouts, render-status, canvas-state). BREACH risk
    # is N/A here — no per-user secrets are reflected in JSON responses.
    "django.middleware.gzip.GZipMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "product_editor.middleware.ProxyAuthenticationMiddleware",
    # Signs the operator into /django-admin/ from the PIA session nginx already
    # verified, so the admin needs no second password. Must come after
    # SessionMiddleware + AuthenticationMiddleware (it logs into the session and
    # reads request.user), and after the proxy-bypass guard above.
    "product_editor.admin_sso.DjangoAdminSSOMiddleware",
    "api.middleware.APIRequestLoggingMiddleware",  # API request logging
    "api.middleware.RateLimitMiddleware",  # Rate limiting
]

ROOT_URLCONF = "product_editor.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "api" / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "product_editor.wsgi.application"

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": os.getenv("POSTGRES_DB"),
        "USER": os.getenv("POSTGRES_USER"),
        "PASSWORD": os.getenv("POSTGRES_PASSWORD"),
        "HOST": os.getenv("POSTGRES_HOST", "localhost"),
        "PORT": os.getenv("POSTGRES_PORT", "5432"),
        "CONN_MAX_AGE": int(os.getenv("DB_CONN_MAX_AGE", "600")),  # 10-min persistent connections — keep low only if PgBouncer is in front
        # Verify a pooled connection is alive before reusing it, instead of
        # discovering it is dead by having the query raise.
        #
        # CONN_MAX_AGE alone does not cover Celery. Django enforces it from its
        # request_started/request_finished signals, and a worker has no
        # requests — so a connection there lives for the whole process, however
        # long it sits idle, and Postgres or Docker eventually drops it.
        #
        # Hardening rather than a fix for an observed failure — see the
        # task_prerun/task_postrun hooks in product_editor/celery.py, which are
        # the other half, and the note there about a wrong diagnosis this
        # guarded code was once credited with fixing.
        "CONN_HEALTH_CHECKS": True,
        "OPTIONS": {
            "connect_timeout": 10,
        },
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

# WhiteNoise serves /static/* in production (Django admin, DRF browsable
# API, Scalar API docs). Compressed-manifest storage adds a content hash
# to every filename — `base.css` becomes `base.a1b2c3d4.css` — so changing
# the file changes its URL. Combined with the 1-year max-age below, the
# browser caches assets indefinitely without ever serving stale content.
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {
        "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage",
    },
}
WHITENOISE_MAX_AGE = 60 * 60 * 24 * 365  # 1 year for hashed filenames
# `MANIFEST_STRICT = False`: a stale runtime reference to a no-longer-hashed
# asset returns the un-hashed file rather than 500-ing. Tolerant during
# upgrades when admin templates briefly mismatch the manifest.
WHITENOISE_MANIFEST_STRICT = False

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "api.authentication.BearerTokenAuthentication",  # Static keys
        "api.authentication.PIAAuthentication",         # PIA tokens
    ),
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 100,
    # Subclass, not the stock AutoSchema — see api/schema.py for why the
    # collection/detail operationId collision needs handling.
    "DEFAULT_SCHEMA_CLASS": "api.schema.ProductEditorAutoSchema",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Product Editor API",
    "DESCRIPTION": (
        "REST API for the Printo Product Editor.\n\n"
        "## Authentication\n\n"
        "All endpoints (except `/api/health`) require one of:\n\n"
        "- **Bearer API Key** — `Authorization: Bearer <api-key>` — for server-to-server and embed flows\n"
        "- **PIA Session Token** — `Authorization: Bearer <pia-token>` — for internal dashboard users\n\n"
        "## Embed Flow\n\n"
        "The embed system lets external sites display the full canvas editor inside an iframe "
        "without exposing a real API key in the URL.\n\n"
        "```\n"
        "1. Your server  → POST /api/embed/session  (with real API key and your\n"
        "                   order_id, which is required; optionally callback_url\n"
        "                   for the completion webhook)\n"
        "                ← { token: '<uuid>', expires_at: '...' }\n\n"
        "2. Your frontend → open iframe:\n"
        "   https://product-editor.printo.in/editor/layout/<name>?token=<uuid>\n\n"
        "3. Customer edits in canvas, clicks Save & Continue\n\n"
        "4. Product Editor renders the print files on Celery workers, then:\n"
        "   • posts a UX ping to your page (design is being prepared):\n"
        "     window.postMessage({ type: 'pe:render_job', jobId, orderID })\n"
        "   • POSTs a signed webhook to your callback_url with a download_url for\n"
        "     the rendered ZIP (see docs/INTEGRATION.md for the full contract).\n\n"
        "5. If the customer taps the editor's Back button, posts:\n"
        "     window.postMessage({ type: 'pe:back', orderID })\n"
        "   Not browser-history navigation — an iframe shares its tab's back/forward\n"
        "   stack with the parent page, so history.back() from inside it could\n"
        "   navigate your page, or carry the customer off your site entirely. This\n"
        "   message hands you the signal instead; no-op until you add a listener\n"
        "   (see docs/INTEGRATION.md).\n"
        "```\n\n"
        "Token TTL is **2 hours**. Generate a fresh token per customer session.\n\n"
        "**One session, one order.** Every session is created for one `order_id`, and "
        "inside the embed the editor reads and saves that order's design and no other. "
        "The order id that shows in the editor's address is not trusted: your customers "
        "all share your API key, so only the session says whose order it is. Create the "
        "session only after you have checked that the customer owns the order."
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "COMPONENT_SPLIT_REQUEST": True,
    # Scalar renders sidebar groups in this order, so it doubles as the reading
    # order for the reference: what a partner integrates with first, then the
    # editor's own surface, then internal-only tooling. Every tag used by an
    # @extend_schema must appear here — an undeclared one still renders, but
    # without a description and in arbitrary position.
    "TAGS": [
        {"name": "health", "description": "Liveness probe. Public, and the endpoint the Docker healthcheck hits."},
        {"name": "config", "description": "Public runtime feature flags the editor reads on mount."},
        {"name": "embed", "description": "Short-lived iframe tokens. Start here for a storefront integration — a real API key must never reach a browser."},
        {"name": "layouts", "description": "Layout discovery and JSON retrieval. A layout's identifier is its filename stem."},
        {"name": "editor", "description": "The editor's own surface: mount payload and render submission. Handles every product type, including books."},
        {"name": "upload", "description": "Chunked, resumable photo upload. Every render references files by upload_id."},
        {"name": "canvas-state", "description": "Autosaved editor state, so a customer's refresh does not lose their design."},
        {"name": "generate", "description": "Direct partner render submission and job status polling."},
        {"name": "exports", "description": "Download of rendered print files, as one combined archive or split by part."},
        {"name": "fonts", "description": "Editor font list. Public read, ops write. Unrelated to print rendering, which uses one bundled face."},
        {"name": "icons", "description": "Icons for the editor's Icons tab, served from this server's permanent cache of the public Iconify library."},
        {"name": "calendar", "description": "Calendar theme presets and holiday data. Public reads for the preview, ops-only writes."},
        {"name": "ops", "description": "Internal tooling: template management, pipeline health, and DPDP erasure. Ops team only."},
    ],
    "SWAGGER_UI_SETTINGS": {
        "deepLinking": True,
        "persistAuthorization": True,
        "displayOperationId": False,
    },
    # EmbedSessionValidateView is gated by a shared X-Internal-Secret header
    # rather than by any DRF authenticator, so no extension can describe it.
    # Without this the operation advertised the three normal schemes plus "no
    # auth required" — three lies and an open padlock on the endpoint that
    # hands out real API keys.
    "APPEND_COMPONENTS": {
        "securitySchemes": {
            "InternalSecret": {
                "type": "apiKey",
                "in": "header",
                "name": "X-Internal-Secret",
                "description": (
                    "Shared secret known only to the Next.js server-side proxy and "
                    "the backend, both reading `EMBED_INTERNAL_SECRET` from the "
                    "environment. Never reaches a browser. Not for external "
                    "callers — this endpoint resolves an embed token back to a "
                    "real API key."
                ),
            },
        },
    },
    # Auth schemes come from the OpenApiAuthenticationExtension subclasses in
    # api/schema.py, which drf-spectacular resolves per view from its
    # authentication_classes. Do NOT reintroduce a blanket "SECURITY" list here:
    # it would stamp the same requirement onto the public endpoints too, and the
    # "SECURITY_DEFINITIONS" key that used to sit beside it is a drf-yasg
    # setting name that drf-spectacular ignores silently — which is how the
    # schema ended up referencing an undefined BearerAuth scheme.
}

# CORS Configuration - Restrict to specific origins
CORS_ALLOWED_ORIGINS = os.getenv(
    "CORS_ALLOWED_ORIGINS",
    "http://localhost:3000,http://localhost:5004,http://127.0.0.1:3000,http://127.0.0.1:5004"
).split(",")

# Only in development, allow all origins
if DEBUG:
    CORS_ALLOW_ALL_ORIGINS = os.getenv("CORS_ALLOW_ALL_DEVELOPMENT", "true").lower() == "true"
else:
    CORS_ALLOW_ALL_ORIGINS = False

CORS_ALLOW_CREDENTIALS = True
CORS_EXPOSE_HEADERS = ["Content-Type", "X-Request-ID"]

STORAGE_ROOT = os.getenv("STORAGE_ROOT", str(BASE_DIR.parent.parent / "storage"))
UPLOADS_DIR = os.path.join(STORAGE_ROOT, "uploads")
LAYOUTS_DIR = os.path.join(STORAGE_ROOT, "layouts")
EXPORTS_DIR = os.path.join(STORAGE_ROOT, "exports")

os.makedirs(UPLOADS_DIR, exist_ok=True)
os.makedirs(LAYOUTS_DIR, exist_ok=True)
os.makedirs(EXPORTS_DIR, exist_ok=True)

# How long a render's output files are kept. SINGLE SOURCE OF TRUTH — it must
# drive both the `expires_at` we promise callers and the retention window
# `garbage_collector_task` actually enforces.
#
# These used to disagree: CanvasData.expires_at was hardcoded to +30 days and
# the webhook told callers the same, while the GC deleted at 14 days (7 when
# EXPORTS_DIR is over 80% full). A partner trusting `expires_at` and fetching
# on day 20 would have hit a 404.
EXPORT_RETENTION_DAYS = int(os.getenv("EXPORT_RETENTION_DAYS", "7"))

# Retention used when EXPORTS_DIR is under disk pressure (>80% full).
#
# Held EQUAL to the normal window by default. When it was shorter, the GC could
# delete files before the expires_at we had already sent the caller — so the
# webhook's promise was only true while the disk happened to be healthy. Equal
# values mean expires_at is always accurate, which matters more now that the
# window is a week: there is far less slack for a partner to lose.
#
# Set it lower via env if you ever need the disk valve back, accepting that
# expires_at becomes a best-effort date under pressure.
# An order flagged for manual review (its webhook failed for good) keeps its
# files and design past expiry so someone can look. The hold is bounded, or the
# flag, which nothing ever clears, would keep a customer's data for ever: past
# expires_at plus this many days the sweeps treat it like any other order.
MANUAL_REVIEW_GRACE_DAYS = int(os.getenv("MANUAL_REVIEW_GRACE_DAYS", "14"))
EXPORT_RETENTION_DAYS_UNDER_PRESSURE = int(
    os.getenv("EXPORT_RETENTION_DAYS_UNDER_PRESSURE", str(EXPORT_RETENTION_DAYS))
)

# Age at which the last recorded GC sweep counts as stale, surfaced as
# `garbage_collector.stale` on /api/celery/monitor/ (see services/gc_status.py).
#
# 36h, not 24h: the sweep runs every 6 hours (00:00/06:00/12:00/18:00 UTC), so
# 36h is six missed sweeps in a row. A merely late run or a restart can't trip
# it; a day and a half of silence does.
GC_STALE_AFTER_HOURS = int(os.getenv("GC_STALE_AFTER_HOURS", "36"))

# Reclamation of export directories no DB row accounts for — see
# services/orphan_exports.py. 'off' | 'dry_run' | 'delete'.
#
# Defaults to dry_run, which reports and deletes nothing. Unlike every other
# sweep, this one deletes on the ABSENCE of a database row, so a subtly wrong
# query would destroy live print files rather than merely miss some. Read a
# night of dry_run counts before setting it to 'delete'.
GC_ORPHAN_SWEEP = os.getenv("GC_ORPHAN_SWEEP", "dry_run")

# How long an abandoned chunked-upload staging directory may sit in
# UPLOADS_DIR/.chunks/ before the GC reclaims it. An upload realistically
# completes in minutes and an embed token lives 2 hours, so a full day cannot
# catch anything in flight. See services/chunk_staging.py.
CHUNK_STAGING_MAX_AGE_HOURS = int(os.getenv("CHUNK_STAGING_MAX_AGE_HOURS", "24"))

# How many requests this server may make to api.iconify.design in any five
# minutes, for icons it has not cached yet (services/icon_store.py). Iconify
# blocks an address at roughly 180 in a few minutes; staying well under keeps
# the server's own address from being blocked, which would break uncached
# icons for every customer at once. Past the cap an uncached icon answers 503.
ICON_UPSTREAM_BUDGET = int(os.getenv("ICON_UPSTREAM_BUDGET", "100"))

# How long API audit rows are kept, independent of file retention.
#
# Deliberately much longer than EXPORT_RETENTION_DAYS: the point of the audit
# trail is to answer "who touched this order's data" AFTER the data is gone.
# Tying it to the file window would delete the evidence at the same moment as
# the thing it is evidence about.
#
# Swept by garbage_collector_task. Rows are small and the high-frequency paths
# (health, config, render-status polling, chunk PUTs) are not recorded, so 90
# days is a few hundred thousand rows at current volumes.
API_AUDIT_RETENTION_DAYS = int(os.getenv("API_AUDIT_RETENTION_DAYS", "90"))



# File Upload Configuration — single source of truth, driven by env var
MAX_UPLOAD_FILE_SIZE_MB = int(os.getenv("MAX_UPLOAD_FILE_SIZE_MB", "50"))
MAX_UPLOAD_FILE_SIZE = MAX_UPLOAD_FILE_SIZE_MB * 1024 * 1024

# POST /api/upload/from-url (services/photo_fetch.py): fetching a restored
# design's photos from the embedding company's storage. Off for a key until its
# allowed_photo_hosts names a host. These bound what one order can make the
# server download; the per-file ceiling is MAX_UPLOAD_FILE_SIZE above.
PHOTO_FETCH_MAX_FILES_PER_ORDER = int(os.getenv("PHOTO_FETCH_MAX_FILES_PER_ORDER", "2000"))
PHOTO_FETCH_MAX_ORDER_MB = int(os.getenv("PHOTO_FETCH_MAX_ORDER_MB", "10240"))
# A restored design fetches every photo when it is opened, a few at a time, so
# a 200-photo order makes 200 calls well inside a minute.
PHOTO_FETCH_PER_MINUTE = int(os.getenv("PHOTO_FETCH_PER_MINUTE", "600"))
# POST /api/upload/init and /api/orientation/detect are exempt from the per-IP
# limit (a 200-photo order is ~600 calls a minute), so each keeps its own count:
# per key and order when the embed proxy names one, else per key and client IP.
UPLOAD_INIT_PER_MINUTE = int(os.getenv("UPLOAD_INIT_PER_MINUTE", "600"))
ORIENTATION_DETECT_PER_MINUTE = int(os.getenv("ORIENTATION_DETECT_PER_MINUTE", "600"))
# GET /api/photos/<upload_id>/preview: the small picture the editor draws a
# restored card from, for a photo whose original is held here (`size=full`
# returns the original when the card is opened). Long edge in pixels, and
# calls a minute per key and order.
# 1600 because the editor draws a card at up to 0.75x the layout canvas on a
# high-resolution phone: about 1350 px tall for a 4x6 print, 1575 for a 5x7.
PHOTO_PREVIEW_PX = int(os.getenv("PHOTO_PREVIEW_PX", "1600"))
PHOTO_PREVIEW_PER_MINUTE = int(os.getenv("PHOTO_PREVIEW_PER_MINUTE", "1200"))

# Max allowed image side (px) at upload validation. This is a print-file
# generator, so high-res camera/phone photos (48–65 MP routinely exceed the
# old 8192 cap) are desirable input. Pillow's pixel ceiling (500 MP, set at
# startup in api/apps.py) bounds total pixels and the engine smart-downscales
# every source to ~2× the frame target, so this is just a decompression-bomb
# guard, not a quality limit. 16384 covers ~200 MP long-edge sensors;
# 16384² = 268 MP < 500 MP.
MAX_IMAGE_DIMENSION_PX = int(os.getenv("MAX_IMAGE_DIMENSION_PX", "16384"))
MAX_PHOTO_MEGAPIXELS = int(os.getenv("MAX_PHOTO_MEGAPIXELS", "200"))
MAX_NON_JPEG_MEGAPIXELS = int(os.getenv("MAX_NON_JPEG_MEGAPIXELS", "100"))

# The largest canvas a layout may be saved with, in megapixels (width x height
# of the canvas in print pixels). The engine draws a canvas whole in the
# worker's memory and a worker that runs out is killed without a word, so the
# size is refused at the layout save instead (services/layout_size.py). 70 is
# a 20 x 30 in canvas with a 1.5 in wrap at 300 DPI, which peaks at about
# 1.6 GB of the worker's 2 GB with a blurred fill. Raise it only with more
# worker memory; 0 switches the check off.
# An empty or mistyped value falls back to 70 (services/layout_size.py
# limit_from_text): a typo here must not stop the site from starting or switch
# the check off without anyone meaning to.
def _layout_megapixel_limit(raw, default=70.0):
    if raw is None or not str(raw).strip():
        return default
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return default
    if value != value or value in (float("inf"), float("-inf")) or value < 0:
        return default
    return value


MAX_LAYOUT_MEGAPIXELS = _layout_megapixel_limit(os.getenv("MAX_LAYOUT_MEGAPIXELS"))

# How many requests one client address may make to the API in a minute before
# it is answered 429 (api/middleware.RateLimitMiddleware, which also lists the
# bursty paths it does not count). Unset, it is 200, production's value. Set
# it only where many visitors reach the server from one address: a stack the
# browser suite runs against has no edge server to tell them apart, so the
# whole suite counts as one visitor (frontend/nextjs/e2e/README.md).
# This holds the environment's text as it is. services/rate_limit.py is the
# one place that reads it: a whole number from 200 to 10,000 is used, anything
# else means 200 (a typo must not stop the site from starting, lower the limit
# onto customers, or switch it off), and a value that is not the default is
# logged as a warning when each process starts.
API_RATE_LIMIT_PER_MINUTE = os.getenv("API_RATE_LIMIT_PER_MINUTE", "")

# Auto-orientation detection mode — see .env.example for the full block.
# - "mediapipe": client-side BlazeFace only (recommended for ≤ 2 cores)
# - "hybrid":    client MediaPipe + server-side MoveNet pose fallback
# - "off":       disable ML entirely, use only the aspect-ratio heuristic
# Surfaced to the browser via GET /api/config so switching modes only needs
# a backend restart, not a frontend rebuild.
_AUTO_ORIENTATION_MODE_RAW = os.getenv("AUTO_ORIENTATION_MODE", "mediapipe").lower().strip()
if _AUTO_ORIENTATION_MODE_RAW not in ("off", "mediapipe", "hybrid"):
    import warnings
    warnings.warn(
        f"AUTO_ORIENTATION_MODE={_AUTO_ORIENTATION_MODE_RAW!r} not recognised; "
        "falling back to 'mediapipe'. Valid: off|mediapipe|hybrid.",
        stacklevel=2,
    )
    _AUTO_ORIENTATION_MODE_RAW = "mediapipe"
AUTO_ORIENTATION_MODE = _AUTO_ORIENTATION_MODE_RAW

# Which editor pages keep a server copy of each photo as it is added, so a
# phone that clears the page's browser storage (Safari does, inside another
# site's page) can still show the photos. See frontend lib/server-copy.ts.
# - "webkit": only pages shown inside another page in Safari or any iPhone
#             browser, the one place the loss was seen (the default)
# - "all":    every framed page, whatever the browser
# - "off":    nobody (the kill switch); copies already made stay readable
# Surfaced to the browser via GET /api/config, so a change needs a backend
# restart (`docker compose up -d backend`), not a frontend rebuild.
_SERVER_PHOTO_COPIES_RAW = os.getenv("SERVER_PHOTO_COPIES", "webkit").lower().strip()
if _SERVER_PHOTO_COPIES_RAW not in ("webkit", "all", "off"):
    import warnings
    warnings.warn(
        f"SERVER_PHOTO_COPIES={_SERVER_PHOTO_COPIES_RAW!r} not recognised; "
        "falling back to 'webkit'. Valid: webkit|all|off.",
        stacklevel=2,
    )
    _SERVER_PHOTO_COPIES_RAW = "webkit"
SERVER_PHOTO_COPIES = _SERVER_PHOTO_COPIES_RAW

# Curved text: who may ADD a new ring (docs/CURVED_TEXT_PRD.md section 11).
# - "off":    nobody (the default)
# - "vector": layouts marked for vector PDF output
# - "all":    every layout (a calendar only on its covers)
# It never controls PRINTING: a ring already in a saved design or a queued job
# is drawn whatever this says, or switching it off would fail those orders.
# Surfaced through GET /api/config, so a change needs a backend restart.
_CURVED_TEXT_RAW = os.getenv("CURVED_TEXT", "off").lower().strip()
if _CURVED_TEXT_RAW not in ("off", "vector", "all"):
    import warnings
    warnings.warn(
        f"CURVED_TEXT={_CURVED_TEXT_RAW!r} not recognised; falling back to 'off'. Valid: off|vector|all.",
        stacklevel=2,
    )
    _CURVED_TEXT_RAW = "off"
CURVED_TEXT = _CURVED_TEXT_RAW
# Django spools files to disk when they exceed FILE_UPLOAD_MAX_MEMORY_SIZE;
# it does NOT reject uploads at this size (files just move from memory to disk).
DATA_UPLOAD_MAX_MEMORY_SIZE = 10 * 1024 * 1024  # 10 MB — non-file request body limit
FILE_UPLOAD_MAX_MEMORY_SIZE = 10 * 1024 * 1024  # 10 MB — spool-to-disk threshold

# Content Security Policy via django-csp.
# Starts in report-only mode — headers are emitted but nothing is blocked, so we
# can monitor violations before enforcing.
# NOTE: this policy only decorates responses THIS Django process serves —
# Django API/JSON responses and the Scalar docs page (/docs/api/). It does NOT
# reach the customer-facing editor, which is served by the separate Next.js
# frontend; that app sends its own parallel copy of this same policy (see
# frontend/nextjs/next.config.mjs's headers()), which is what actually needs
# validating against Fabric.js / embed-iframe behaviour before either side
# flips CSP_REPORT_ONLY=False. Change both sides together — flipping only one
# leaves the two apps enforcing different policies. The frontend half reads the
# flag when its image is BUILT (docker-compose passes it as a build arg), so a
# flip needs a frontend rebuild — deploy.sh does one; a restart does not.
# django-csp 4 reads one dict, `CONTENT_SECURITY_POLICY` (enforced) or
# `CONTENT_SECURITY_POLICY_REPORT_ONLY` (reported only), with the directives under
# "DIRECTIVES"; the old CSP_* names are not read at all any more. The flag below (kept private on purpose: django-csp 4 flags any setting NAMED CSP_REPORT_ONLY as legacy and fails every manage.py command) picks
# which of the two carries the policy, so the header name is the only thing a flip changes.
_CSP_REPORT_ONLY = os.getenv("CSP_REPORT_ONLY", "True").lower() not in ("false", "0", "no")
_CSP_DIRECTIVES = {
    "default-src": ["'self'"],
    # 'unsafe-eval' for Fabric.js; accounts.google.com for the login page's Google
    # Identity Services (GIS) "Sign in with Google" script;
    # static.cloudflareinsights.com for the Web Analytics beacon Cloudflare injects
    # at the edge into every page it proxies (mirrors next.config.mjs; its RUM
    # POSTs fall under the https: in connect-src).
    "script-src": ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://accounts.google.com", "https://static.cloudflareinsights.com"],
    # GIS injects its own stylesheet; the Google Fonts entries (here and in
    # font-src) mirror next.config.mjs, whose pages load Google fonts.
    "style-src": ["'self'", "'unsafe-inline'", "https://accounts.google.com", "https://fonts.googleapis.com"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    # Scalar's API docs page (/docs/api/) self-hosts its JS but loads its webfonts from this CDN
    "font-src": ["'self'", "data:", "https://fonts.scalar.com", "https://fonts.gstatic.com"],
    "connect-src": ["'self'", "https:"],
    # GIS opens its sign-in flow in a framed popup
    "frame-src": ["'self'", "https://accounts.google.com"],
    "frame-ancestors": ["'self'", "https://printo.in", "https://*.printo.in"],
    # Relative path, not absolute: nginx routes all of /api/* to this same
    # backend regardless of which app (this one, or the Next.js frontend) served
    # the page that violated, so a relative report-uri resolves correctly from
    # either origin's pages. See CSPReportView (api/views/system.py) and its mirror in
    # next.config.mjs's report-uri directive.
    "report-uri": ["/api/csp-report"],
}
if _CSP_REPORT_ONLY:
    CONTENT_SECURITY_POLICY_REPORT_ONLY = {"DIRECTIVES": _CSP_DIRECTIVES}
else:
    CONTENT_SECURITY_POLICY = {"DIRECTIVES": _CSP_DIRECTIVES}

# X-Frame-Options
X_FRAME_OPTIONS = "SAMEORIGIN"

# HTTPS Security
if not DEBUG:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_SSL_REDIRECT = os.getenv("SECURE_SSL_REDIRECT", "True").lower() not in ("false", "0", "no")
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True
    SECURE_HSTS_SECONDS = 31536000
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SECURE_HSTS_PRELOAD = True

# Cache Configuration — django-redis (shared across all Gunicorn workers).
#
# Cache uses Redis DB 1; Celery broker stays on DB 0 (see CELERY_BROKER_URL
# below). Same Redis instance, separate logical DBs — so the cache's
# allkeys-lru eviction policy can't drop in-flight Celery task messages
# under cache pressure. REDIS_CACHE_URL overrides explicitly; otherwise
# derived from REDIS_URL by swapping the trailing /0 → /1.
_redis_url = os.getenv("REDIS_URL", "redis://redis:6379/0")
_redis_cache_url = os.getenv("REDIS_CACHE_URL") or _redis_url.rsplit("/", 1)[0] + "/1"
CACHES = {
    "default": {
        "BACKEND": "django_redis.cache.RedisCache",
        "LOCATION": _redis_cache_url,
        "OPTIONS": {
            "CLIENT_CLASS": "django_redis.client.DefaultClient",
            # Fail open: if Redis is unreachable, log the error rather than raising.
            # Rate limiting and other cache consumers already handle unavailability gracefully.
            "IGNORE_EXCEPTIONS": True,
        },
        "TIMEOUT": 300,
        "KEY_PREFIX": "pe",  # product-editor — avoids key collisions if Redis is shared
    }
}

# Logging Configuration
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "verbose": {
            "format": "{levelname} {asctime} {module} {process:d} {thread:d} {message}",
            "style": "{",
        },
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "verbose",
        },
        # ERROR and above to the team's Google Chat space when
        # ERROR_ALERT_WEBHOOK_URL is set; does nothing otherwise
        # (services/error_alerts.py). Celery workers re-attach it to their
        # root logger in celery.py, because Celery replaces root's handlers.
        "chat_alerts": {
            "class": "services.error_alerts.ChatAlertHandler",
            "level": "ERROR",
        },
    },
    "root": {
        "handlers": ["console", "chat_alerts"],
        "level": "INFO",
    },
    "loggers": {
        "django": {
            "handlers": ["console", "chat_alerts"],
            "level": os.getenv("DJANGO_LOG_LEVEL", "INFO"),
            "propagate": False,
        },
        "api": {
            "handlers": ["console", "chat_alerts"],
            "level": "INFO",
            # Without this the record is emitted twice: once by this logger's
            # own console handler and again by root's after propagation. The
            # container log is the only place API activity is retained beyond
            # the audit table, and it is capped at 50 MB x 3 rotations, so the
            # duplicates were halving how far back an investigation could see.
            "propagate": False,
        },
    },
}

# Celery Configuration
CELERY_BROKER_URL = os.getenv('REDIS_URL', 'redis://redis:6379/0')
CELERY_RESULT_BACKEND = os.getenv('REDIS_URL', 'redis://redis:6379/0')
CELERY_ACCEPT_CONTENT = ['json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
CELERY_TIMEZONE = 'UTC'

# This app is a standalone print-file generator. Files are delivered either by
# direct download (dashboard) or by the embed webhook (EmbedSession.callback_url).
# There is no internal OMS push.

# Cache TTL Configuration (seconds)
# Dynamic TTL based on job status for optimal caching performance
RENDER_JOB_STATUS_CACHE_TTL = {
    'queued': int(os.getenv('CACHE_TTL_QUEUED', '3')),        # Jobs transition quickly
    'processing': int(os.getenv('CACHE_TTL_PROCESSING', '10')),  # Longer render times
    'completed': int(os.getenv('CACHE_TTL_COMPLETED', '300')),   # Terminal state
    'failed': int(os.getenv('CACHE_TTL_FAILED', '300')),         # Terminal state
    'default': int(os.getenv('CACHE_TTL_DEFAULT', '5')),         # Fallback
}


