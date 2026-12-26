import re
import secrets
import uuid
from datetime import timedelta

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models, transaction
from django.utils import timezone
from django.contrib.auth.models import User
from django.core.validators import MinValueValidator, RegexValidator
from django.db.models import Q


def default_file_expiry():
    """
    Retention deadline stamped onto a file row when it is created.

    Stamped per row rather than recomputed at sweep time, because the GC used
    to delete exports and uploads on `created_at + EXPORT_RETENTION_DAYS`
    evaluated at sweep time. Shortening that env var therefore acted
    RETROACTIVELY: files whose expiry had already been promised to a partner in
    the completion webhook (`expires_at`) could vanish before that date, and the
    download endpoint would then hand back a ZIP silently missing the customer's
    originals. CanvasData and the async render outputs already worked off a
    stored `expires_at`; this brings the other two sweeps onto the same clock.
    """
    return timezone.now() + timedelta(days=settings.EXPORT_RETENTION_DAYS)


class APIKey(models.Model):
    """Model to store and track API keys for external integrations."""
    
    name = models.CharField(max_length=100, unique=True, help_text="Name of the API consumer (e.g., 'Mobile App', 'Web Client')")
    key = models.CharField(max_length=255, unique=True, db_index=True)  # Bearer token
    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True)
    description = models.TextField(blank=True, help_text="Description of API key usage")
    
    # Status and permissions
    is_active = models.BooleanField(default=True)
    is_ops_team = models.BooleanField(default=False, help_text="Whether this key belongs to the internal operations team")
    can_generate_layouts = models.BooleanField(default=True)
    can_list_layouts = models.BooleanField(default=True)
    can_access_exports = models.BooleanField(default=True)
    max_requests_per_day = models.PositiveIntegerField(
        default=None, null=True, blank=True,
        help_text="Audited API calls this key may make per day (IST). Blank = no cap. "
                  "Once reached, the key gets 429 until midnight IST. Enforced since migration 0022; "
                  "before that the number was recorded and never checked.",
    )
    # Where this key's customer photos may be fetched from when a restored
    # design is submitted (services/photo_fetch.py). The link comes from the
    # customer's browser, so the host must be one this key's owner named here.
    # Blank, the default, keeps POST /api/upload/from-url switched off.
    allowed_photo_hosts = models.TextField(
        blank=True, default='', db_default='',
        help_text="Hosts our server may fetch this key's customer photos from, one per line "
                  "(for example files.example.com). Exact host names only: no https://, no path, "
                  "no wildcard. Blank = fetching photos by link is off for this key.",
    )
    
    # Tracking
    created_at = models.DateTimeField(auto_now_add=True)
    last_used_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)
    
    class Meta:
        db_table = 'api_keys'
        verbose_name = 'API Key'
        verbose_name_plural = 'API Keys'
        indexes = [
            models.Index(fields=['key']),
            models.Index(fields=['is_active']),
            models.Index(fields=['last_used_at']),
        ]

    def clean(self):
        super().clean()
        from django.core.exceptions import ValidationError
        from services.photo_fetch import invalid_photo_hosts
        bad = invalid_photo_hosts(self.allowed_photo_hosts)
        if bad:
            raise ValidationError({'allowed_photo_hosts': (
                "Not a plain host name: " + ", ".join(bad[:5]) + ". Write each host as it appears "
                "in a photo link, for example files.example.com."
            )})

    def photo_hosts(self) -> list:
        """The hosts this key's customer photos may be fetched from; empty = off."""
        from services.photo_fetch import parse_photo_hosts
        return parse_photo_hosts(self.allowed_photo_hosts)

    def __str__(self):
        # Show only the trailing 4 chars — avoids leaking key material in
        # Django error pages, admin search results, or log strings.
        return f"{self.name} (...{self.key[-4:]})"
    
    @staticmethod
    def generate_key(name: str) -> str:
        """Generate a secure random API key."""
        # Format: editor_{timestamp}_{random}
        import time
        timestamp = int(time.time())
        random_part = secrets.token_urlsafe(32)
        return f"editor_{timestamp}_{random_part}"
    
    @staticmethod
    def create_key(name: str, **kwargs) -> 'APIKey':
        """Create a new API key."""
        key = APIKey.generate_key(name)
        api_key = APIKey(name=name, key=key, **kwargs)
        api_key.save()
        return api_key

    # Rows entrypoint.sh re-seeds from .env on every web boot
    # (update_or_create keyed on name). Regenerating one in the admin would be
    # silently reverted on the next deploy, so rotate these by changing .env.
    ENV_SEEDED_NAMES = frozenset({"DIRECT", "EXTERNAL", "TESTING", "INTERNAL"})

    @property
    def is_env_seeded(self) -> bool:
        return self.name in self.ENV_SEEDED_NAMES

    def regenerate(self) -> str:
        """Replace the key in place and return the new value.

        Rotating in place rather than delete + create matters: UploadedFile,
        ExportedResult, EmbedSession and CanvasData all CASCADE from this row,
        so deleting it would wipe every live order made with the key.
        The old value stops authenticating immediately.
        """
        if self.is_env_seeded:
            raise ValueError(
                f"'{self.name}' is seeded from .env on every boot; "
                "rotate it by changing .env instead."
            )
        self.key = APIKey.generate_key(self.name)
        self.save(update_fields=["key", "updated_at"])
        return self.key


class APIRequest(models.Model):
    """Model to track all API requests for auditing and analytics."""
    
    # Nullable: PIA-authenticated and anonymous calls carry no APIKey, and an
    # audit trail that silently drops them is worse than none — those are the
    # staff-initiated ops actions most worth being able to reconstruct.
    api_key = models.ForeignKey(
        APIKey, on_delete=models.SET_NULL, related_name='requests',
        null=True, blank=True,
    )
    # Who acted, denormalised so the record survives key deletion/rotation:
    # the API key's name, "PIA" for a staff token, or "anonymous".
    auth_source = models.CharField(max_length=100, blank=True, default='', db_index=True)
    endpoint = models.CharField(max_length=255, db_index=True)
    method = models.CharField(max_length=10, choices=[('GET', 'GET'), ('POST', 'POST'), ('PUT', 'PUT'), ('DELETE', 'DELETE')])
    
    # Request details
    status_code = models.IntegerField(default=200)
    response_time_ms = models.IntegerField(help_text="Response time in milliseconds")
    request_size_bytes = models.IntegerField(default=0, null=True, blank=True)
    response_size_bytes = models.IntegerField(default=0, null=True, blank=True)
    
    # Error tracking
    error_message = models.TextField(blank=True, null=True)
    
    # Additional context
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=500, blank=True)
    request_metadata = models.JSONField(default=dict, blank=True)  # Extra data like layout_name, etc.
    
    # Timestamps
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    
    class Meta:
        db_table = 'api_requests'
        verbose_name = 'API Request'
        verbose_name_plural = 'API Requests'
        indexes = [
            models.Index(fields=['api_key', 'created_at']),
            models.Index(fields=['endpoint', 'created_at']),
            models.Index(fields=['status_code']),
        ]
    
    def __str__(self):
        return f"{self.api_key.name} - {self.method} {self.endpoint} ({self.status_code})"


class UploadedFile(models.Model):
    """Model to track uploaded files for management and cleanup."""
    
    api_key = models.ForeignKey(APIKey, on_delete=models.CASCADE, related_name='uploaded_files')
    file_path = models.CharField(max_length=500, unique=True, db_index=True)
    original_filename = models.CharField(max_length=255)
    file_size_bytes = models.BigIntegerField()
    file_type = models.CharField(max_length=50, default='image')  # image, layout, export

    # Which order this file was uploaded for. Recorded at upload time from the
    # X-Order-ID header (embed proxy) or the request, and it is what makes DPDP
    # erasure provable.
    #
    # Before this existed, purge_order_data() could only find a customer's files
    # through CanvasData.image_paths / render_state['image_paths']. Autosave
    # blanks image_paths every 2s, and a file uploaded but never placed in a
    # canvas was referenced by neither — so the purge deleted the rows, reported
    # files_deleted: 0, and left the photographs on disk. See
    # docs/DPDP_ERASURE_GAP_PRD.md.
    #
    # Blank (not null) when unknown: the direct partner API uploads without any
    # order context. Those rows are still swept by the GC on age.
    order_id = models.CharField(
        max_length=100, blank=True, default='', db_index=True,
        help_text="Order this upload belongs to; blank when uploaded without order context.",
    )

    # Chunked upload — groups chunks belonging to the same resumable session.
    upload_session_id = models.CharField(
        max_length=64, null=True, blank=True, db_index=True,
        help_text="Groups chunks belonging to the same resumable upload session.",
    )

    # Set on a photo fetched by link (POST /api/upload/from-url): a hash of the
    # link's host and path (services.photo_fetch.source_key_for). A second
    # request for the same photo of the same order returns this row instead of
    # downloading it again, which is what makes a page refresh or a dropped
    # connection cheap. Blank for an ordinary upload.
    source_key = models.CharField(max_length=64, blank=True, default='', db_default='', db_index=True)

    # Tracking
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    expires_at = models.DateTimeField(
        null=True, blank=True, default=default_file_expiry,
        help_text="File will be auto-deleted after this date",
    )
    is_deleted = models.BooleanField(default=False)
    deleted_at = models.DateTimeField(null=True, blank=True)
    
    class Meta:
        db_table = 'uploaded_files'
        verbose_name = 'Uploaded File'
        verbose_name_plural = 'Uploaded Files'
        indexes = [
            models.Index(fields=['api_key', 'created_at']),
            models.Index(fields=['expires_at']),
            models.Index(fields=['is_deleted']),
        ]
    
    def __str__(self):
        return f"{self.original_filename} ({self.file_size_bytes} bytes)"


class ExportedResult(models.Model):
    """Model to track generated exports for analytics and user management."""
    
    api_key = models.ForeignKey(APIKey, on_delete=models.CASCADE, related_name='exports')
    layout_name = models.CharField(max_length=255)
    export_file_path = models.CharField(max_length=500, db_index=True)
    input_files = models.JSONField(default=list, help_text="List of input file paths")
    
    # Generation metadata
    generation_time_ms = models.IntegerField()
    file_size_bytes = models.BigIntegerField()
    
    # Tracking
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    expires_at = models.DateTimeField(null=True, blank=True, default=default_file_expiry)
    is_deleted = models.BooleanField(default=False)

    class Meta:
        db_table = 'exported_results'
        verbose_name = 'Exported Result'
        verbose_name_plural = 'Exported Results'
        indexes = [
            models.Index(fields=['api_key', 'created_at']),
            models.Index(fields=['layout_name']),
            # Hot path for garbage_collector_task — filters on
            # (is_deleted=False, created_at < cutoff). Leading on is_deleted
            # so the partial scan avoids touching already-deleted rows.
            models.Index(fields=['is_deleted', 'created_at']),
        ]

    def __str__(self):
        return f"{self.layout_name} - {self.export_file_path} ({self.file_size_bytes} bytes)"


class EmbedSession(models.Model):
    """Short-lived session token for embedding the editor in external sites.

    External systems exchange their real API key (via POST /api/embed/session)
    for a disposable token.  Only the token appears in the iframe URL; the
    real key is never exposed to the browser.
    """

    token = models.UUIDField(default=uuid.uuid4, unique=True, db_index=True)
    api_key = models.ForeignKey(APIKey, on_delete=models.CASCADE, related_name='embed_sessions')
    # Caller's own job/order identifier — stored here so the proxy can inject it
    # as X-Order-ID without ever exposing it in the iframe URL.
    order_id = models.CharField(max_length=100, blank=True, default='', db_index=True)
    # Webhook URL the caller wants notified when the render completes. Single
    # source of truth for embed-flow callbacks; the embed proxy injects it as
    # X-Callback-URL on every forwarded request, EditorRenderView captures it
    # onto CanvasData, and notify_caller_webhook_task POSTs the result.
    callback_url = models.URLField(max_length=2000, blank=True, default='')
    # Whether the completion webhook's download_url ZIP includes the customer's
    # original uploads (1_customer_uploads/). Set by the caller at session
    # creation; flows via X-Include-Uploads → CanvasData.render_state → webhook.
    # Defaults True so existing integrations are unchanged.
    include_uploads = models.BooleanField(default=True)
    # Number of items the customer ordered. Set by the caller at session
    # creation and injected as X-Order-Qty on every forwarded request, so the
    # count the editor enforces cannot be edited in the iframe URL the way the
    # legacy ?qty=N param could. NULL means "the caller did not say" — the
    # editor then falls back to that URL param and nothing server-side is
    # enforced, which is what every pre-existing session does.
    qty = models.PositiveIntegerField(null=True, blank=True, default=None)
    # 'portrait' / 'landscape' as the caller's CMS chose for this product, or
    # blank for "serve the layout as authored" (every pre-existing session).
    # Anything else is dropped at creation, never stored.
    orientation = models.CharField(max_length=16, blank=True, default='', db_default='')
    # How many colours a vector product prints in for this order. NULL means the
    # caller did not say: a layout set to print in colour then prints in black.
    colours = models.PositiveSmallIntegerField(null=True, blank=True, default=None)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    is_revoked = models.BooleanField(default=False)

    class Meta:
        db_table = 'embed_sessions'
        verbose_name = 'Embed Session'
        verbose_name_plural = 'Embed Sessions'
        indexes = [
            models.Index(fields=['token']),
            models.Index(fields=['expires_at']),
        ]

    def is_valid(self) -> bool:
        return not self.is_revoked and self.expires_at > timezone.now()

    @classmethod
    def colours_for(cls, api_key, order_id) -> int | None:
        """The number of colours the order's latest session asked for."""
        return cls.objects.filter(order_id=order_id, api_key=api_key).order_by('-created_at').values_list(
            'colours', flat=True).first()

    def __str__(self):
        return f"EmbedSession({self.api_key.name}, expires={self.expires_at:%Y-%m-%d %H:%M})"



class CanvasData(models.Model):
    """Persisted canvas design for async rendering and editor state recovery."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    # Not globally unique — scoped per API key so embed tenants are isolated.
    # Uniqueness is enforced by unique_together = ('order_id', 'api_key') below.
    order_id = models.CharField(max_length=100, db_index=True)
    api_key = models.ForeignKey(APIKey, on_delete=models.CASCADE, related_name='canvas_data')

    # Canvas configuration
    layout_name = models.CharField(max_length=255)
    # default=list is load-bearing, not tidiness. CanvasStateView.put keeps
    # image_paths OUT of update_or_create's `defaults` on purpose: the autosave
    # payload is {layout_name, editor_state} and writing `image_paths or []`
    # blanked the recorded paths every 2 seconds, which is what broke DPDP
    # erasure (see docs/DPDP_ERASURE_GAP_PRD.md).
    #
    # The field being NOT NULL with no default made that correct decision fail
    # on INSERT: the first autosave for a new order sent no paths, Django wrote
    # NULL, and Postgres rejected it — "null value in column image_paths
    # violates not-null constraint", a 500. Since no row was created, the next
    # autosave took the same path, so a new order never got its state saved at
    # all. A model-level default applies on INSERT only and is untouched by
    # UPDATE, which is exactly the required behaviour: creates succeed, and
    # autosave still cannot clobber paths recorded at submit time.
    image_paths = models.JSONField(default=list, help_text="List of uploaded file paths")
    fit_mode = models.CharField(max_length=20, default='cover')
    # Output format — choices enforced server-side and at the API surface.
    # Future formats can be added here once the engine + frontend support them.
    EXPORT_FORMAT_CHOICES = (
        ('png', 'PNG'),
        ('pdf', 'PDF'),
    )
    export_format = models.CharField(
        max_length=20, default='png', choices=EXPORT_FORMAT_CHOICES,
    )

    # Full editor state — persisted on every meaningful change so the design
    # survives page refresh / navigation away before checkout.
    # Frontend-owned autosave blob: { surfaces: [...], activeSurfaceKey, layoutName, calendarState? }
    # Written ONLY by CanvasStateView; submit must never touch it (see render_state).
    editor_state = models.JSONField(
        null=True, blank=True,
        help_text="Full editor state JSON (frames, overlays, colours, surfaces).",
    )

    # Render payload snapshot written by EditorRenderView at submit and consumed
    # by render_canvas_task. Kept separate from editor_state so submit never
    # clobbers the auto-saved design, and so a post-submit autosave can never
    # strip the payload out from under a queued render job.
    # Structure: { canvases: [...], image_paths: [...], format_version: 1 }
    render_state = models.JSONField(
        null=True, blank=True,
        help_text="Render payload snapshot (transforms, overlays, colours, calendar) frozen at submit.",
    )

    # Callback URL to notify when rendering completes (optional, per-request)
    callback_url = models.URLField(max_length=2000, null=True, blank=True)

    # Metadata
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)
    expires_at = models.DateTimeField()
    requires_manual_review = models.BooleanField(default=False)
    
    class Meta:
        db_table = 'canvas_data'
        verbose_name = 'Canvas Data'
        verbose_name_plural = 'Canvas Data'
        # Tenant-scoped uniqueness: the same order_id can exist for different
        # API keys (e.g. two separate embed customers) without colliding.
        unique_together = [('order_id', 'api_key')]
        indexes = [
            models.Index(fields=['order_id']),
            models.Index(fields=['created_at']),
            # Added via migration 0004 — keeps model in sync with DB so
            # `makemigrations` doesn't generate a spurious drop-index migration.
            models.Index(fields=['expires_at'], name='canvas_data_expires_idx'),
        ]
    
    def __str__(self):
        return f"Canvas {self.order_id} - {self.layout_name}"


class RenderJob(models.Model):
    """Async rendering job status and results."""
    
    STATUS_CHOICES = [
        ('queued', 'Queued'),
        ('processing', 'Processing'),
        ('completed', 'Completed'),
        ('failed', 'Failed'),
    ]
    
    id = models.UUIDField(primary_key=True, default=uuid.uuid4)
    canvas_data = models.ForeignKey(CanvasData, on_delete=models.CASCADE, related_name='render_jobs')
    celery_task_id = models.CharField(max_length=255, unique=True, db_index=True, null=True, blank=True)
    
    # Status tracking
    status = models.CharField(
        max_length=20,
        choices=STATUS_CHOICES,
        default='queued',
        db_index=True
    )
    
    # Queue assignment
    queue_name = models.CharField(max_length=50)
    
    # Results
    output_paths = models.JSONField(null=True, blank=True, help_text="List of generated file paths")
    error_message = models.TextField(null=True, blank=True)
    # What an embedding company needs to bring this design back later
    # (services/restore_manifest.py): the design as at submit and one entry per
    # distinct customer photo. Built by render_canvas_task and served as
    # restore.json in the uploads ZIP. It lives on the job, not on CanvasData,
    # because a second submit for the same order replaces the order's
    # render_state while this job's files stay what they were. NULL for a job
    # rendered before this existed, or one with no customer photos to list.
    restore_manifest = models.JSONField(null=True, blank=True, default=None)
    # The render contract as it stood when THIS job was submitted (the same
    # snapshot CanvasData.render_state holds for the order's latest submit). A
    # second submit for the same order replaces the order's render_state while
    # an earlier job may still be queued; that job must print, and its webhook
    # must describe, the design it was submitted with. NULL for a job submitted
    # before this existed and for a direct-API job, which have no snapshot; the
    # worker then reads the order's, as it always did.
    render_state = models.JSONField(null=True, blank=True, default=None)
    
    # Timing
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    generation_time_ms = models.IntegerField(null=True, blank=True)
    
    # Retry tracking
    retry_count = models.IntegerField(default=0)
    
    class Meta:
        db_table = 'render_jobs'
        verbose_name = 'Render Job'
        verbose_name_plural = 'Render Jobs'
        indexes = [
            # celery_task_id is already unique=True on the field, which creates
            # a unique index in Postgres.  An explicit Index here would be a
            # duplicate, so only the composite status/created_at index is needed.
            models.Index(fields=['status', 'created_at']),
            # Covers the wait-time estimation query in RenderStatusView:
            #   RenderJob.objects.filter(queue_name=..., status='queued', created_at__lt=...)
            models.Index(fields=['queue_name', 'status', 'created_at']),
            # Covers completed_at filters in CeleryMonitoringView aggregation
            models.Index(fields=['status', 'completed_at']),
        ]
    
    def __str__(self):
        return f"RenderJob {self.id} - {self.status} ({self.queue_name})"


def default_display_name_for(name: str) -> str:
    """
    Auto-derived display name for a layout that doesn't have an ops-curated
    one yet — de-underscores and title-cases the identifier. Mirrors
    formatLayoutDisplayName() in frontend/nextjs/.../editor/layout/[name]/editor-utils.ts
    exactly (same transform, same result) so a layout never looks different
    depending on which side computed the fallback.
    """
    words = re.sub(r'_+', ' ', name or '').strip().split()
    return ' '.join(w[:1].upper() + w[1:] for w in words)


class LayoutCatalogue(models.Model):
    """
    Single source of truth for layout definitions.

    Replaces storage/layouts/*.json. The `name` field is the layout identifier
    (was the filesystem stem, e.g. "circle_48mm"). Case-sensitive at the DB
    level — Postgres text columns default to C-collation-compatible comparison
    when using a C-locale database, which matches prod Linux filesystem behaviour.

    `name` is immutable once a row exists (2026-09-16) — enforced in save()
    below. `display_name` is the ops-editable customer-facing counterpart;
    see "Layout Identity in LayoutCatalogue" in CLAUDE.md for why the two were
    split apart.
    """

    name = models.CharField(
        max_length=255, unique=True, db_index=True,
        help_text=(
            "Layout identifier (e.g., 'circle_48mm'). Case-sensitive. "
            "Immutable once the row exists — see save()."
        ),
    )
    display_name = models.CharField(
        max_length=255, blank=True, default='', db_default='',
        help_text=(
            "Ops-editable customer-facing name, independent of `name`. Freely "
            "editable at any time, unlike the identifier. Blank means no one has "
            "set one yet — callers should fall back to default_display_name_for(name)."
        ),
    )
    definition = models.JSONField(
        help_text="Full layout schema — same structure as the former .json files."
    )
    product_type = models.CharField(
        max_length=100,
        blank=True,
        default='single_canvas',
        db_index=True,
        help_text="Inferred from definition.productType at import time.",
    )
    category = models.CharField(
        max_length=100, blank=True, default='', db_index=True,
        help_text="Optional grouping tag, e.g. 'polaroid', 'passport'.",
    )
    is_public = models.BooleanField(
        default=True,
        help_text="If False, access controlled via LayoutPermission rows (future)."
    )
    is_deprecated = models.BooleanField(
        default=False, db_index=True,
        help_text="Hidden from public listings but still renderable."
    )
    renamed_to = models.ForeignKey(
        'self', to_field='name', null=True, blank=True,
        on_delete=models.SET_NULL, related_name='renamed_from',
        help_text=(
            "Set on the OLD row when an ops rename supersedes it. Lets a caller "
            "still holding the pre-rename name (e.g. a partner's hardcoded embed "
            "URL) keep resolving via resolve_active() instead of 404ing the "
            "moment this row is deprecated."
        ),
    )

    version = models.PositiveIntegerField(
        default=1,
        validators=[MinValueValidator(1)],
        help_text="Bumped on each definition write. Starts at 1.",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    # Provenance — set during data migration and manual imports only.
    # Both must be set together or both left blank (validated in clean()).
    imported_at = models.DateTimeField(
        null=True, blank=True,
        help_text="When this layout was imported into Postgres."
    )
    imported_by = models.CharField(
        max_length=255, blank=True, default='',
        help_text="'migration_0016', 'manual', etc. Must be set iff imported_at is set.",
    )

    class Meta:
        db_table = 'layout_catalogue'
        indexes = [
            models.Index(fields=['name']),
            models.Index(fields=['product_type', 'is_deprecated']),
            models.Index(fields=['category']),
            models.Index(fields=['is_deprecated', 'is_public']),
        ]
        constraints = [
            models.CheckConstraint(
                condition=Q(imported_by='') | Q(imported_by__isnull=False),
                name='layout_catalogue_imported_by_consistency',
            ),
        ]

    def clean(self):
        """Co-validate imported_at / imported_by — both set or both blank."""
        from django.core.exceptions import ValidationError
        has_at = bool(self.imported_at)
        has_by = bool(self.imported_by)
        if has_at != has_by:
            raise ValidationError(
                "imported_at and imported_by must both be set together or both left blank."
            )

    def save(self, *args, **kwargs):
        # `name` is immutable once a row exists. The only two app-level writers
        # that touch an existing row (LayoutManagementView's update-in-place,
        # and the historical rename's own soft-delete-and-alias step) both
        # already leave `name` untouched, so this never fires for legitimate
        # traffic — it exists to catch a future code path that tries to
        # resurrect renaming by mutating `.name` directly instead of routing
        # through the (now-retired) create-new-row flow.
        if self.pk is not None:
            try:
                existing_name = LayoutCatalogue.objects.only('name').get(pk=self.pk).name
            except LayoutCatalogue.DoesNotExist:
                existing_name = None
            if existing_name is not None and existing_name != self.name:
                raise ValueError(
                    f"LayoutCatalogue.name is immutable once created "
                    f"(attempted '{existing_name}' -> '{self.name}'). "
                    f"Edit display_name instead, or create a new layout."
                )
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"LayoutCatalogue({self.name}, v{self.version})"

    MAX_ALIAS_HOPS = 10

    @classmethod
    def resolve_active(cls, name, *, require_public=False):
        """
        Look up a layout by name, following `renamed_to` when this name was
        superseded by an ops rename. A caller still holding a name from
        before the rename (e.g. printo.in's hardcoded embed URL) keeps
        resolving to whatever the layout is called now, instead of 404ing
        the moment the old row is deprecated.

        Raises DoesNotExist if the name — or its alias chain — doesn't lead
        to a live (non-deprecated) layout. A deprecated row with no
        `renamed_to` (genuinely deleted, not renamed) still 404s, same as
        before this existed.
        """
        layout = cls.objects.get(name=name)
        seen = {layout.name}
        hops = 0
        while layout.is_deprecated:
            target = layout.renamed_to
            if target is None or target.name in seen or hops >= cls.MAX_ALIAS_HOPS:
                raise cls.DoesNotExist(f"'{name}' has no live layout to resolve to")
            layout = target
            seen.add(layout.name)
            hops += 1
        if require_public and not layout.is_public:
            raise cls.DoesNotExist(f"'{name}' resolves to a non-public layout")
        return layout


class LayoutTemplate(models.Model):
    """
    Ops-authored decoration (background, text, stickers) for a layout, offered
    as well on every other layout with the same window box that ops tick
    (`extra_layouts`; services/print_sheet.py::template_size), and only where
    the customer's layout faces the way the template does (`orientation`).

    The customer picks a template and the editor copies its decoration onto
    every card as the card is created; the decoration then lives on the
    customer's cards and prints through the ordinary overlay path. The
    template row is only ever read, so nothing here is in the render path.

    `template_id` is the public identifier printo.in sends in
    `POST /api/embed/session` and the editor reads from `?template=`. It is
    chosen by ops at creation and immutable afterwards (same reasoning as
    `LayoutCatalogue.name`). `decoration` is validated by
    `services.template_decoration.validate_decoration` before every write and
    never holds a customer upload. `layout_version` is the layout's version
    at the last save, so the ops list can flag "layout changed, please
    review" by comparing it with `LayoutCatalogue.version`.
    """

    template_id = models.CharField(
        max_length=80, unique=True, db_index=True,
        help_text="Public identifier, e.g. 'retro-birthday'. Lowercase letters, digits and hyphens. Immutable.",
    )
    layout = models.ForeignKey(
        LayoutCatalogue, to_field='name', on_delete=models.CASCADE, related_name='templates',
        db_column='layout_name',
    )
    extra_layouts = models.ManyToManyField(
        LayoutCatalogue, blank=True, related_name='shared_templates',
        help_text=(
            "Other layouts this template is also offered on. Ops tick them; each must have "
            "the same window box as `layout`, the home layout it was authored on."
        ),
    )
    # Which way it faces: 'portrait' / 'landscape' serve the home layout turned
    # a quarter turn when it is drawn the other way (services/layout_orientation,
    # the same turn a customer order with that orientation gets); blank is the
    # layout as drawn. Fixed at creation, like `layout`: the decoration is
    # placed for that geometry. A template is offered only where the customer's
    # layout faces the same way (api/views/templates.py::template_fits).
    orientation = models.CharField(
        max_length=16, blank=True, default='', db_default='',
        help_text=(
            "Which way the template faces: 'portrait' or 'landscape' turns the home layout "
            "a quarter turn when it is drawn the other way (as a customer order with that "
            "orientation does); blank is the layout as drawn. Fixed at creation."
        ),
    )
    display_name = models.CharField(max_length=255)
    status = models.CharField(
        max_length=16, default='draft', db_index=True,
        choices=[('draft', 'Draft'), ('published', 'Published')],
    )
    decoration = models.JSONField(default=dict)
    thumbnail_url = models.CharField(max_length=512, blank=True, default='')
    layout_version = models.PositiveIntegerField(default=1)
    is_deleted = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'layout_templates'
        ordering = ['display_name', 'template_id']
        indexes = [
            models.Index(fields=['layout', 'status', 'is_deleted']),
        ]

    def save(self, *args, **kwargs):
        from services.template_decoration import TEMPLATE_ID_RE, STATUSES
        if not TEMPLATE_ID_RE.match(self.template_id or ''):
            raise ValueError("LayoutTemplate.template_id must be lowercase letters, digits and hyphens (1-80 chars)")
        if self.status not in STATUSES:
            raise ValueError(f"LayoutTemplate.status must be one of {STATUSES}")
        if self.pk is not None:
            existing = LayoutTemplate.objects.only('template_id').filter(pk=self.pk).first()
            if existing is not None and existing.template_id != self.template_id:
                raise ValueError("LayoutTemplate.template_id is immutable once created")
        super().save(*args, **kwargs)

    @property
    def is_published(self) -> bool:
        return self.status == 'published' and not self.is_deleted

    def __str__(self):
        return f"LayoutTemplate({self.template_id} on {self.layout_id}, {self.status})"


class LayoutTag(models.Model):
    """
    One entry in the ops-managed tag list (Photo Prints, Wedding, ...).

    `key` is what layouts store (definition `tagKeys`) and what callers filter
    by; it is fixed once created, like `LayoutCatalogue.name`. `name` is the
    label people see and may be renamed at any time: layout responses look the
    name up per request, so a rename shows everywhere without touching a
    layout. A tag is switched off, never deleted, so a layout never loses one.
    See services/layout_tags.py.
    """

    key = models.CharField(
        max_length=50, unique=True, db_index=True,
        help_text="e.g. 'photo_prints'. Lowercase letters, digits and single underscores. Immutable.",
    )
    name = models.CharField(max_length=60, help_text="What people see, e.g. 'Photo Prints'. Renameable.")
    is_active = models.BooleanField(
        default=True, db_index=True,
        help_text="Switched-off tags stay on the layouts that carry them but leave the picker.",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'layout_tags'
        ordering = ['name', 'key']

    def save(self, *args, **kwargs):
        from services.layout_tags import is_tag_key
        if not is_tag_key(self.key):
            raise ValueError("LayoutTag.key must be lowercase letters, digits and single underscores (1-50 chars)")
        if self.pk is not None:
            existing = LayoutTag.objects.only('key').filter(pk=self.pk).first()
            if existing is not None and existing.key != self.key:
                raise ValueError("LayoutTag.key is immutable once created")
        super().save(*args, **kwargs)

    def __str__(self):
        return f"LayoutTag({self.key}: {self.name})"


class UserRole(models.Model):
    """
    Who may do more than an Editor in this app, one row per person.

    Keyed by PIA's user `id`, the only value PIA guarantees unique (`employee_id`
    can be blank, so it is kept for display only). PIA still signs people in and
    says whether they are active; the role comes from here. A person with no row
    is an Editor. Admins give and remove roles in the Django admin.
    """

    ADMIN = 'admin'
    OPS = 'ops'
    ROLE_CHOICES = [(ADMIN, 'Admin'), (OPS, 'Ops')]

    pia_user_id = models.CharField(
        max_length=40, unique=True,
        validators=[RegexValidator(r'^[0-9]{1,40}$', 'PIA user id: digits only.')],
        help_text="PIA's user id (not the employee id).",
    )
    role = models.CharField(max_length=10, choices=ROLE_CHOICES, default=OPS)
    employee_id = models.CharField(max_length=40, blank=True, default='', db_default='')
    name = models.CharField(max_length=120, blank=True, default='', db_default='')
    email = models.CharField(max_length=254, blank=True, default='', db_default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'user_roles'
        ordering = ['role', 'name', 'pia_user_id']

    def __str__(self):
        return f"{self.name or self.pia_user_id} ({self.role})"

    @classmethod
    def _other_admins(cls, pk):
        return cls.objects.select_for_update().filter(role=cls.ADMIN).exclude(pk=pk).exists()

    def clean(self):
        # Shown on the admin form; save() and delete() enforce it again.
        if self.pk and self.role != self.ADMIN:
            was = UserRole.objects.filter(pk=self.pk, role=self.ADMIN).exists()
            if was and not UserRole.objects.filter(role=self.ADMIN).exclude(pk=self.pk).exists():
                raise ValidationError('At least one Admin must remain.')

    def save(self, *args, **kwargs):
        with transaction.atomic():
            if self.pk and self.role != self.ADMIN:
                was = UserRole.objects.filter(pk=self.pk, role=self.ADMIN).exists()
                if was and not self._other_admins(self.pk):
                    raise ValidationError('At least one Admin must remain.')
            super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        with transaction.atomic():
            is_admin_now = UserRole.objects.filter(pk=self.pk, role=self.ADMIN).exists()
            if is_admin_now and not self._other_admins(self.pk):
                raise ValidationError('At least one Admin must remain.')
            return super().delete(*args, **kwargs)
