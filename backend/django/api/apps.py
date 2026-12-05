from django.apps import AppConfig

class ApiConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "api"

    def ready(self):
        # Register the drf-spectacular authentication extensions. They only take
        # effect once their module is imported, and nothing else imports it —
        # without this the OpenAPI document references a BearerAuth scheme it
        # never defines. See api/schema.py.
        try:
            from . import schema  # noqa: F401
        except Exception:
            import logging
            logging.getLogger(__name__).warning(
                "drf-spectacular schema extensions failed to register", exc_info=True,
            )

        # Tolerate truncated images process-wide. Consumer uploads — iOS/iCloud
        # exports, WhatsApp-forwarded photos, interrupted transfers — are
        # frequently truncated (the last few scanlines are missing). Browsers
        # decode these leniently, so the customer composes and approves the
        # photo in the editor preview; Pillow is strict by default and would
        # raise "image file is truncated (N bytes not processed)" at 300-DPI
        # render time, failing the whole batch AFTER the upload already
        # succeeded. Matching the browser's leniency keeps the render WYSIWYG
        # and stops one bad photo from killing a 100-file job. Set here (rather
        # than in one module) so it applies in both the gunicorn web process
        # and the Celery render workers.
        try:
            from PIL import ImageFile
            ImageFile.LOAD_TRUNCATED_IMAGES = True
        except Exception:
            import logging
            logging.getLogger(__name__).warning(
                "Could not enable PIL LOAD_TRUNCATED_IMAGES", exc_info=True,
            )

        # Decompression-bomb ceiling, explicitly, for every Django process. The
        # web process validates uploads with Pillow and never needs the render
        # engine; it used to get this 500 MP ceiling only because api/views
        # imported layout_engine.engine for that side effect, so anything that
        # stopped importing it would have refused uploads above ~179 MP.
        try:
            from PIL import Image
            from services.image_loader import MAX_IMAGE_PIXELS
            Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
        except Exception:
            import logging
            logging.getLogger(__name__).warning(
                "Could not set PIL MAX_IMAGE_PIXELS", exc_info=True,
            )

        # Boot-time visibility for the server-side overlay renderer's bundled
        # font (CALENDAR_FEATURE_PRD §11.7). Logs a single line on startup if
        # Inter-Variable.ttf is present, or a loud error if missing — beats
        # discovering "your overlays render in PIL default" on first customer
        # complaint. Lazy import so a partial install (no Pillow) doesn't
        # crash Django boot for unrelated workloads.
        try:
            from services.fonts import startup_check
            startup_check()
        except Exception:
            # Importing services.fonts shouldn't break Django startup even
            # if PIL is missing or the module hits some other surprise.
            import logging
            logging.getLogger(__name__).warning(
                "services.fonts startup_check failed to run", exc_info=True,
            )

        # Say so when the per-address request limit is not the default, or when
        # the value given for it was not used. Either is otherwise invisible
        # without asking the server (GET /api/celery/monitor/).
        try:
            from services import rate_limit
            note = rate_limit.startup_note()
            if note:
                import logging
                logging.getLogger(__name__).warning(note)
        except Exception:
            import logging
            logging.getLogger(__name__).warning(
                "Could not read the API rate limit setting at start-up", exc_info=True,
            )
