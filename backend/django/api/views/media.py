"""Stateless image helpers: auto-orientation, line art and HEIC-to-JPEG conversion."""
import base64
import io
import os
import re
import logging
import threading
from django.conf import settings
from django.http import HttpResponse
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from drf_spectacular.utils import extend_schema, OpenApiResponse, inline_serializer
from drf_spectacular.types import OpenApiTypes
from rest_framework import serializers as drf_serializers
from ..permissions import IsAuthenticatedWithAPIKey

logger = logging.getLogger(__name__)

# One at a time in each web process: a conversion takes seconds of CPU and up to about 500 MB.
_COLOUR_ART_SLOT = threading.BoundedSemaphore(1)
COLOUR_ART_WAIT_SECONDS = 5  # a waiting upload holds a web thread
COLOUR_ART_PER_MINUTE = 60  # per order


def _orientation_blocked(request, upload_file, counter='orientation_detect', per_minute=None):
    """
    Refuse what the endpoint should never decode: more calls a minute than one
    order makes, a file over the upload ceiling, or a photo with more pixels
    than an upload may have (the header is read, nothing is decoded). The
    editor treats any non-200 as "no opinion" and falls back to its heuristic.
    """
    from django.core.cache import cache
    from PIL import Image
    from ..middleware import _get_client_ip

    api_key = getattr(request.user, 'api_key', None)
    order_id = (request.headers.get('X-Order-ID') or '').strip()
    scope = f'{getattr(api_key, "id", "x")}:{order_id or _get_client_ip(request)}'
    try:
        window = f'{counter}:{scope}'
        cache.add(window, 0, 60)
        if cache.incr(window) > (per_minute or settings.ORIENTATION_DETECT_PER_MINUTE):
            response = Response(
                {'detail': 'Too many orientation checks in the last minute.'},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
            response['Retry-After'] = '60'
            return response
    except Exception:
        pass

    if upload_file.size > settings.MAX_UPLOAD_FILE_SIZE:
        return Response(
            {'detail': f'File exceeds {settings.MAX_UPLOAD_FILE_SIZE_MB} MB limit'},
            status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        )
    try:
        with Image.open(upload_file) as img:
            pixels = img.width * img.height
    except Exception:
        pixels = 0  # unreadable: detect_rotation declines it as before
    finally:
        upload_file.seek(0)
    if pixels > settings.MAX_PHOTO_MEGAPIXELS * 1_000_000:
        return Response(
            {'detail': 'Image has too many pixels.'},
            status=status.HTTP_400_BAD_REQUEST,
        )
    return None


class OrientationDetectView(APIView):
    """
    POST /api/orientation/detect  — synchronous server-side auto-orientation.

    Frontend sends each uploaded file's bytes (multipart) while building
    canvases; backend runs MediaPipe Pose Landmarker inline and returns
    the suggested rotation immediately. No DB writes, no Celery
    round-trip, no temp files persisted — the file bytes are decoded,
    inferenced, and discarded.

    Why inline (not Celery): the rotation must be applied to the
    in-editor preview before the customer interacts with the canvas, so
    by the time the chunked upload at submit-time happens it's too late.
    The customer's experience is "drop file → see correctly-oriented
    preview". Inference is fast enough (~30–150 ms on CPU) that holding
    a gunicorn thread is acceptable.

    Why not Celery: a separate ml-worker container would force frontend
    polling, which we'd have to wait out before drawing the canvas.
    Worse UX, no measurable benefit at this scale.

    Returns 503 when AUTO_ORIENTATION_MODE=off so the frontend short-
    circuits and uses its aspect-ratio heuristic. Returns 204 when the
    model couldn't find a confident pose (food, landscape, occluded
    subject) so the caller falls back to the same heuristic.
    """
    permission_classes = [IsAuthenticatedWithAPIKey]
    # Default DRF parsers (incl. MultiPartParser) are enough — frontend
    # sends a single 'file' field as multipart/form-data.

    @extend_schema(
        tags=["upload"],
        summary="Detect rotation for a single photo",
        description=(
            "Runs pose detection on one photo and returns the cardinal rotation "
            "needed to stand its subject upright. **Stateless — nothing is "
            "persisted.**\n\n"
            "This catches photos whose subject is sideways *in the bytes* — camera "
            "held wrong, scanned prints, messaging apps that strip EXIF — which no "
            "aspect-ratio heuristic can detect.\n\n"
            "**When no pose is found** (food, landscape, an occluded subject) the "
            "response is **204 with no body** — not a rotation of 0. Callers must "
            "branch on the status code and fall back to their own heuristic; "
            "parsing the body unconditionally will fail here.\n\n"
            "Returns **503** when `AUTO_ORIENTATION_MODE=off`. Clients should read "
            "`/api/config` first and skip the upload entirely in that case; a 503 "
            "here produces the same outcome either way."
        ),
        request={"multipart/form-data": inline_serializer(
            name="OrientationDetect",
            fields={"file": drf_serializers.FileField(help_text="The image to analyse.")},
        )},
        responses={
            200: inline_serializer(
                name="OrientationResult",
                fields={
                    "rotation": drf_serializers.ChoiceField(choices=[0, 90, 180, 270],
                                                            help_text="Degrees to rotate for an upright subject."),
                    "confidence": drf_serializers.FloatField(),
                    "source": drf_serializers.CharField(help_text="Which detector produced the answer."),
                },
            ),
            204: OpenApiResponse(description="No pose detected — no body. Apply your own heuristic."),
            400: OpenApiResponse(description="No `file` field, or the photo has more pixels than an upload may."),
            413: OpenApiResponse(description="File over the upload size limit."),
            429: OpenApiResponse(description="Too many orientation checks for this order in the last minute."),
            503: OpenApiResponse(description="Auto-orientation is switched off for this deployment."),
        },
    )
    def post(self, request):
        if getattr(settings, "AUTO_ORIENTATION_MODE", "mediapipe") == "off":
            return Response(
                {'detail': 'Auto-orientation disabled'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        upload_file = request.FILES.get('file')
        if not upload_file:
            return Response(
                {'detail': "Missing 'file' multipart field"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        blocked = _orientation_blocked(request, upload_file)
        if blocked is not None:
            return blocked

        # Write to a tempfile so the orientation service can mmap-read it.
        # NamedTemporaryFile + delete=False because we want to control
        # cleanup explicitly in the finally block.
        import tempfile
        suffix = os.path.splitext(upload_file.name or '')[1] or '.jpg'
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                for chunk in upload_file.chunks():
                    tmp.write(chunk)
                tmp_path = tmp.name
        except Exception:
            logger.exception("orientation/detect: failed to write tempfile")
            return Response(
                {'detail': 'Server error writing temp file'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        try:
            from services.orientation import detect_rotation
            suggestion = detect_rotation(tmp_path, label=(upload_file.name or 'unnamed'))
        except ImportError:
            logger.warning(
                "orientation/detect: services.orientation unavailable "
                "(mediapipe not installed) — returning 503"
            )
            return Response(
                {'detail': 'Orientation service not available on this worker'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except Exception:
            logger.exception("orientation/detect: inference failed")
            return Response(
                {'detail': 'Inference failed'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        finally:
            try:
                os.remove(tmp_path)
            except OSError:
                pass

        if suggestion is None:
            # No usable pose — frontend falls back to aspect heuristic.
            return Response(status=status.HTTP_204_NO_CONTENT)

        return Response({
            'rotation': suggestion.rotation,
            'confidence': suggestion.confidence,
            'source': suggestion.source,
        })


_RECOLOUR = re.compile(r'[0-9a-f]{6}>[0-9a-f]{6}(,[0-9a-f]{6}>[0-9a-f]{6}){0,15}')


def _colour_art_response(art, same=False):
    """Art of exact colours and what they are, for the editor to match a whole
    design to its number of colours. JSON, as neither proxy passes new headers on."""
    if art is None:
        return Response({'inks': None, 'art': None})
    inks = [['#%02x%02x%02x' % ink[:3], count] for count, ink in sorted(art.getcolors(), reverse=True) if ink[3]]
    if same:
        return Response({'inks': inks, 'art': None})
    out = io.BytesIO()
    art.save(out, 'PNG')
    return Response({'inks': inks, 'art': base64.b64encode(out.getvalue()).decode()})


class VectorLineArtView(APIView):
    """POST /api/vector/line-art: an uploaded picture as a vector layout prints
    it, a coloured one as black line art and one-ink art without its paper. With
    `colours`, in at most that many exact colours (services/line_art.py), as JSON
    with the colours it holds. Stateless. 204 when the picture prints as it is."""
    permission_classes = [IsAuthenticatedWithAPIKey]

    @extend_schema(
        tags=["upload"],
        summary="Convert a picture for a vector print",
        description=(
            "Used by the editor on layouts that print a vector file: turns an uploaded picture "
            "into what will be printed, so the customer sees it first. Nothing is stored.\n\n"
            "- **Without `colours`**: answers a PNG. A coloured picture becomes black line art, "
            "and art in one ink loses its paper. **204** means the picture already prints as it is.\n"
            "- **With `colours`** (a layout set to black or colour): answers JSON. The picture "
            "comes back in at most that many exact colours, 1 being black. A photo, a shaded "
            "logo or a clearly blurred one usually becomes black line art. `art` is null when the "
            "picture sent is already right, and both fields are null when nothing could be drawn."
        ),
        request={"multipart/form-data": inline_serializer(
            name="VectorLineArt",
            fields={
                "file": drf_serializers.FileField(help_text="The picture to convert."),
                "colours": drf_serializers.IntegerField(
                    required=False, help_text="Solid shapes in at most this many colours, 1 being black."),
                "white": drf_serializers.BooleanField(
                    required=False, help_text="White counts as a colour (the product shows through)."),
                "recolour": drf_serializers.CharField(
                    required=False, help_text="Change colours of a picture already converted: `c81e28>1e3cc8,...`."),
            },
        )},
        responses={
            (200, "image/png"): OpenApiTypes.BINARY,
            (200, "application/json"): inline_serializer(name="VectorColourArt", fields={
                "inks": drf_serializers.ListField(
                    allow_null=True, help_text="With `colours`: `[\"#rrggbb\", pixels]` per colour, largest first. Null when nothing could be drawn."),
                "art": drf_serializers.CharField(
                    allow_null=True, help_text="The picture as a base64 PNG. Null when the one sent is already right."),
            }),
            204: OpenApiResponse(description="Without `colours`: prints as it is, use the picture."),
            400: OpenApiResponse(description="No `file`, not a picture, too many pixels, or `colours` out of range."),
            413: OpenApiResponse(description="File over the upload size limit."),
            429: OpenApiResponse(description="Too many picture checks for this order in the last minute."),
        },
    )
    def post(self, request):
        from services.vector_print import MAX_FLAT_COLOURS, WHITE_FROM, flat_colours
        colours = str(request.data.get('colours') or '')
        if colours and colours not in map(str, range(1, MAX_FLAT_COLOURS + 1)):
            return Response({'detail': f"'colours' must be 1 to {MAX_FLAT_COLOURS}."}, status=status.HTTP_400_BAD_REQUEST)
        white = str(request.data.get('white') or '').lower() in ('1', 'true')
        recolour = str(request.data.get('recolour') or '')
        if recolour:
            if not colours or not _RECOLOUR.fullmatch(recolour):
                return Response({'detail': "'recolour' must be like c81e28>1e3cc8, with 'colours'."}, status=status.HTTP_400_BAD_REQUEST)
            recolour = {tuple(bytes.fromhex(a)): tuple(bytes.fromhex(b))
                        for a, b in (pair.split('>') for pair in recolour.split(','))}
        upload_file = request.FILES.get('file')
        if not upload_file:
            return Response({'detail': "Missing 'file' multipart field"}, status=status.HTTP_400_BAD_REQUEST)
        # The same size, pixel and per-order limits as the orientation check.
        # Drawing in exact colours is far heavier, so it has a lower limit of its own.
        limits = {'counter': 'colour_art', 'per_minute': COLOUR_ART_PER_MINUTE} if colours else {}
        blocked = _orientation_blocked(request, upload_file, **limits)
        if blocked is not None:
            return blocked

        from PIL import Image
        from services.image_loader import open_source_rgba
        from services.line_art import limited_art, line_art, recoloured
        try:
            # Every format but JPEG is decoded whole, so it gets the lower ceiling.
            with Image.open(upload_file) as header:
                too_big = (header.format != 'JPEG'
                           and header.width * header.height > settings.MAX_NON_JPEG_MEGAPIXELS * 1_000_000)
            if too_big:
                return Response({'detail': 'Image has too many pixels.'}, status=status.HTTP_400_BAD_REQUEST)
            upload_file.seek(0)
            picture = open_source_rgba(upload_file, fit_to=(1600, 1600))
            exact = flat_colours(picture) if colours else None
            if recolour:
                if not exact:
                    return Response({'detail': 'Only a converted picture can be recoloured.'}, status=status.HTTP_400_BAD_REQUEST)
                return _colour_art_response(recoloured(picture, recolour))
            counted = [ink for ink in exact or () if white or min(ink) < WHITE_FROM]
            if exact and (len(counted) <= int(colours) if int(colours) > 1
                          else exact == [(0, 0, 0)] or (white and (len(exact) == 1 or all(min(ink) >= WHITE_FROM for ink in exact)))):
                return _colour_art_response(picture, same=True)
            picture.thumbnail((1600, 1600))
        except (OSError, ValueError, SyntaxError):
            return Response({'detail': 'Not a picture.'}, status=status.HTTP_400_BAD_REQUEST)
        if colours:
            if not _COLOUR_ART_SLOT.acquire(timeout=COLOUR_ART_WAIT_SECONDS):
                return Response({'detail': 'Busy, please try again.'}, status=status.HTTP_429_TOO_MANY_REQUESTS,
                                headers={'Retry-After': '10'})
            try:
                return _colour_art_response(limited_art(picture, int(colours), white))
            finally:
                _COLOUR_ART_SLOT.release()
        result = line_art(picture)
        if result is None:
            return Response(status=status.HTTP_204_NO_CONTENT)
        out = io.BytesIO()
        result.save(out, 'PNG')
        return HttpResponse(out.getvalue(), content_type='image/png')


class HeicConvertView(APIView):
    """
    POST /api/heic/convert  — decode an iPhone HEIC/HEIF photo to JPEG.

    The editor converts HEIC in the browser (``lib/heic-convert.ts``) and only
    calls this when that fails. It fails routinely: ``heic2any`` bundles a 2021
    libheif that cannot read the ``tmap`` gain-map HDR structure current
    iPhones write, and Chrome/Firefox have no HEIC codec to fall back on. See
    ``services/heic.py`` for the full description of the format.

    Stateless and inline, deliberately mirroring ``OrientationDetectView``:
    nothing is persisted, no Celery round-trip. The customer is waiting on a
    canvas preview, so a queued job would either stall the preview or force a
    second render pass. Decoding a 24 MP HEIC costs roughly a second of CPU.

    Returns the raw JPEG (``image/jpeg``) rather than JSON+base64 — base64
    would inflate a 2.4 MB photo by a third for no benefit, since the caller
    wraps the bytes in a File either way.
    """
    permission_classes = [IsAuthenticatedWithAPIKey]

    @extend_schema(
        tags=["upload"],
        summary="Convert a HEIC/HEIF photo to JPEG",
        description=(
            "Accepts a single `file` multipart field containing HEIC/HEIF bytes "
            "and returns the decoded image as `image/jpeg`. Used as the fallback "
            "when in-browser HEIC conversion fails."
        ),
        request={"multipart/form-data": inline_serializer(
            name="HeicConvert",
            fields={"file": drf_serializers.FileField(help_text="HEIC/HEIF bytes, up to the normal upload size limit.")},
        )},
        responses={
            200: OpenApiResponse(response=OpenApiTypes.BINARY, description="The decoded photo as image/jpeg."),
            400: OpenApiResponse(description="No `file` field, over the size limit, or not decodable as HEIC."),
            503: OpenApiResponse(description="No HEIC decoder available in this build."),
        },
    )
    def post(self, request):
        from django.http import HttpResponse
        from services.heic import (
            decode_heic_to_jpeg, HeicDecodeError, HeicUnavailableError,
        )

        upload_file = request.FILES.get('file')
        if not upload_file:
            return Response(
                {'detail': "Missing 'file' multipart field"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Same ceiling as a normal upload. Checked before read() so an oversize
        # payload never lands in memory — this endpoint holds the whole file,
        # unlike the chunked upload path.
        max_bytes = settings.MAX_UPLOAD_FILE_SIZE
        if upload_file.size and upload_file.size > max_bytes:
            return Response(
                {'detail': f'File exceeds {settings.MAX_UPLOAD_FILE_SIZE_MB} MB limit'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        data = upload_file.read()
        if len(data) > max_bytes:
            return Response(
                {'detail': f'File exceeds {settings.MAX_UPLOAD_FILE_SIZE_MB} MB limit'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            jpeg_bytes, width, height = decode_heic_to_jpeg(data)
        except HeicUnavailableError:
            logger.warning("heic/convert: pillow-heif not installed — returning 503")
            return Response(
                {'detail': 'HEIC conversion is not available on this server'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except HeicDecodeError as exc:
            # Genuinely undecodable input is the caller's problem, not a server
            # fault — 400 so the editor shows "re-export as JPEG" rather than
            # retrying a request that will always fail the same way.
            logger.info(
                "heic/convert: undecodable input (%s bytes): %s", len(data), exc,
            )
            return Response(
                {'detail': 'This file could not be read as a HEIC photo'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception:
            logger.exception("heic/convert: unexpected failure")
            return Response(
                {'detail': 'Conversion failed'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        logger.info(
            "heic/convert: %s (%d bytes) → JPEG %dx%d (%d bytes)",
            upload_file.name or 'unnamed', len(data), width, height, len(jpeg_bytes),
        )
        response = HttpResponse(jpeg_bytes, content_type='image/jpeg')
        response['Content-Length'] = len(jpeg_bytes)
        response['X-Image-Width'] = str(width)
        response['X-Image-Height'] = str(height)
        return response
