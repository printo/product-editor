from django.urls import path
from .views import (
    GenerateLayoutView, ListLayoutsView, HealthView, ConfigView, GetLayoutView, SecureExportDownloadView,
    LayoutManagementView, OrderDataPurgeView, ExternalLayoutDetailView, MaskDownloadView,
    EmbedSessionView, EmbedSessionValidateView, FontsView, FontFileView, TextPrintableView,
    RenderStatusView, CeleryMonitoringView, RenderJobDownloadView,
    CanvasStateView, CalendarStylesView, HolidaysView,
    ChunkedUploadInitView, ChunkedUploadChunkView, ChunkedUploadCompleteView, UploadFromUrlView, PhotoPreviewView,
    OrientationDetectView, HeicConvertView, VectorLineArtView,
    IconSvgView, IconSearchView,
    EditorRenderView, EditorInitView, CSPReportView, ClientErrorReportView,
    TemplatesListView, TemplateDetailView, TemplateManagementView, TemplateCandidatesView, DesignImportArtworkView, DesignImportFontView,
    TemplateAssetUploadView, TemplateAssetDownloadView,
    LayoutTagsView, LayoutTagManagementView,
    UserRoleResolveView,
)

# For public aliases of views whose write handlers are mounted again under
# ops/. Those handlers gate on the caller being ops but never check the route,
# and everything arriving through the internal proxy carries the ops-flagged
# INTERNAL_API_KEY service account — so the only per-user check is the proxy's
# ops-tier gate, which keys on the path. Refusing writes here (405, before the
# handler runs) means a write can only ever land on an ops/ path, including
# any write method added to these views later.
READ_ONLY = ["get", "head", "options"]

urlpatterns = [
    # Existing endpoints
    path("layout/generate", GenerateLayoutView.as_view(), name="layout-generate"),
    path("layouts", ListLayoutsView.as_view(), name="layouts-list"),
    # Tag list; GET /api/layouts?tag=<key> filters by it.
    path("layout-tags", LayoutTagsView.as_view(), name="layout-tags-list"),
    path("layouts/masks/<str:filename>", MaskDownloadView.as_view(), name="layout-mask-download"),
    path("layouts/<str:name>", GetLayoutView.as_view(), name="layout-detail"),
    path("health", HealthView.as_view(), name="health"),
    path("config", ConfigView.as_view(), name="config"),
    path("csp-report", CSPReportView.as_view(), name="csp-report"),
    path("client-errors", ClientErrorReportView.as_view(), name="client-errors"),
    path("orientation/detect", OrientationDetectView.as_view(), name="orientation-detect"),
    path("vector/line-art", VectorLineArtView.as_view(), name="vector-line-art"),
    path("heic/convert", HeicConvertView.as_view(), name="heic-convert"),
    path("exports/<path:file_path>", SecureExportDownloadView.as_view(), name="export-download"),

    # Async rendering endpoints
    path("render-status/<uuid:job_id>/", RenderStatusView.as_view(), name="render-status"),
    path("jobs/<uuid:job_id>/download/", RenderJobDownloadView.as_view(), name="job-download"),
    path("celery/monitor/", CeleryMonitoringView.as_view(), name="celery-monitor"),

    # Canvas state persistence (P0 — survives page refresh)
    path("canvas-state/<str:order_id>/", CanvasStateView.as_view(), name="canvas-state"),

    # Chunked / resumable upload
    path("upload/init", ChunkedUploadInitView.as_view(), name="upload-init"),
    path("upload/from-url", UploadFromUrlView.as_view(), name="upload-from-url"),
    path("photos/<str:upload_id>/preview", PhotoPreviewView.as_view(), name="photo-preview"),
    path("upload/<str:upload_id>/chunk", ChunkedUploadChunkView.as_view(), name="upload-chunk"),
    path("upload/<str:upload_id>/complete", ChunkedUploadCompleteView.as_view(), name="upload-complete"),

    # Layout templates — ops-authored decoration a customer starts from.
    # Customer reads (embed proxy allows GET); `assets/` before `<template_id>`
    # so a sticker filename is never read as a template id.
    path("templates", TemplatesListView.as_view(), name="templates-list"),
    path("templates/assets/<str:filename>", TemplateAssetDownloadView.as_view(), name="template-asset-download"),
    path("templates/<str:template_id>", TemplateDetailView.as_view(), name="template-detail"),
    # Ops writes — gated to the Ops tier by the internal proxy (path under ops/).
    path("ops/templates", TemplateManagementView.as_view(), name="ops-templates-list"),
    path("ops/templates/assets", TemplateAssetUploadView.as_view(), name="ops-template-asset-upload"),
    # Before `<template_id>`, like `assets`: the layouts a template can be offered on.
    path("ops/templates/candidates", TemplateCandidatesView.as_view(), name="ops-template-candidates"),
    path("ops/templates/<str:template_id>", TemplateManagementView.as_view(), name="ops-templates-detail"),
    # Importing a design from the older design tool: the artwork fetch the browser cannot do itself.
    path("ops/import/artwork", DesignImportArtworkView.as_view(http_method_names=["post", "options"]), name="ops-design-import-artwork"),
    path("ops/import/font", DesignImportFontView.as_view(http_method_names=["post", "options"]), name="ops-design-import-font"),

    # Layout management (Ops Team only)
    path("ops/layouts", LayoutManagementView.as_view(), name="ops-layouts-list"),
    path("ops/layouts/<str:name>", LayoutManagementView.as_view(), name="ops-layouts-detail"),

    # Layout tags (Ops tier via the internal proxy's ops/ gate). No delete:
    # a tag is switched off with PATCH isActive=false.
    # Called by the Next.js server at sign-in; roles themselves are edited in the Django admin.
    path("ops/user-roles/resolve", UserRoleResolveView.as_view(http_method_names=["post", "options"]), name="ops-user-roles-resolve"),
    path("ops/layout-tags", LayoutTagManagementView.as_view(http_method_names=["post", "options"]), name="ops-layout-tags-list"),
    path("ops/layout-tags/<str:key>", LayoutTagManagementView.as_view(http_method_names=["patch", "options"]), name="ops-layout-tags-detail"),

    # DPDP right-to-erasure — immediate purge of one order (Ops Team only)
    path("ops/orders/<str:order_id>/purge", OrderDataPurgeView.as_view(), name="ops-order-purge"),

    # External access (Secured)
    path("external/layouts/<str:name>", ExternalLayoutDetailView.as_view(), name="external-layout-detail"),

    # Editor server-side render (upload_ids → Celery job)
    path("editor/render", EditorRenderView.as_view(), name="editor-render"),

    # Editor mount payload — batched layout + fonts (C6, saves 1 RTT on cold start)
    path("editor/init", EditorInitView.as_view(), name="editor-init"),

    # Embed session — create short-lived token & internal validation
    path("embed/session", EmbedSessionView.as_view(), name="embed-session-create"),
    path("embed/session/validate", EmbedSessionValidateView.as_view(), name="embed-session-validate"),

    # Fonts management
    path("fonts", FontsView.as_view(), name="fonts"),
    # The font file the print draws a family with, for the editor to draw from too.
    path("fonts/file/<str:family>", FontFileView.as_view(), name="font-file"),
    # Which characters of a text box the print can't draw in its font. Not
    # under fonts/: the dashboard proxy treats writes there as ops-only.
    path("text/printable", TextPrintableView.as_view(), name="text-printable"),

    # Icons for the Icons tab, from our own cache: no browser talks to Iconify.
    # The SVG is public (an <img> cannot send a key); the search needs one.
    path("icons/<str:prefix>/<str:name>.svg", IconSvgView.as_view(), name="icon-svg"),
    path("icon-search", IconSearchView.as_view(), name="icon-search"),

    # Calendar style presets (PRD §10.3 + §6.3 + Phase 3)
    # Public GETs — customer preview page fetches these through the embed proxy.
    path("calendar-styles/", CalendarStylesView.as_view(http_method_names=READ_ONLY), name="calendar-styles-list"),
    path("calendar-styles/<str:name>", CalendarStylesView.as_view(http_method_names=READ_ONLY), name="calendar-styles-detail"),
    # Ops mutation path — PUT /api/ops/calendar-styles/<name> (audit fix #5).
    # Mirrors the /api/ops/layouts/<name> and /api/ops/holidays/... convention
    # so the embed proxy allowlist (which allows "calendar-styles" for GETs)
    # never forwards a mutation without an explicit ops-path allow entry.
    path("ops/calendar-styles/<str:name>", CalendarStylesView.as_view(), name="ops-calendar-styles-detail"),

    # Holiday data (PRD §11.9 / §11.11 / Phase 3)
    path("holidays/<str:locale>/<str:year>", HolidaysView.as_view(http_method_names=READ_ONLY), name="holidays-detail"),
    path("ops/holidays/<str:locale>/<str:year>", HolidaysView.as_view(), name="holidays-ops-detail"),
]
