"""Curved text at the submit and in the worker: a bad ring is refused with a
message, a good one prints, and a ring that cannot be drawn fails the order
instead of printing without it. Straight text is left exactly as it was."""
import io
import json
import os
import shutil
import tempfile
import zipfile
from unittest.mock import patch

from django.test import override_settings
from rest_framework.test import APITestCase

from api.models import APIKey, LayoutCatalogue, RenderJob
from api.tasks import render_canvas_task

CANVAS = {"width": 600, "height": 600, "widthMm": 50.8, "heightMm": 50.8}


def ring(text="HELLO", **extra):
    return {"type": "arcText", "text": text, "x": 50, "y": 50, "radius": 38, "centerAngle": 0, "reading": "cw",
            "letterSpacing": 0, "fontSize": 40, "fontFamily": "Inter", "color": "#000000", **extra}


class ArcTextSubmitTest(APITestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        folders = override_settings(
            STORAGE_ROOT=self.root, EXPORTS_DIR=os.path.join(self.root, "exports"),
            UPLOADS_DIR=os.path.join(self.root, "uploads"),
        )
        folders.enable()
        self.addCleanup(folders.disable)
        os.makedirs(os.path.join(self.root, "exports"))
        APIKey.objects.create(key="arc-key", name="arc", is_ops_team=True, can_generate_layouts=True)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer arc-key")

    def _save(self, name="zz_arc", **extra):
        layout = {"name": name, "canvas": CANVAS, "frames": [{"x": 0, "y": 0, "width": 1, "height": 1}], **extra}
        return self.client.post(f"/api/ops/layouts/{name}", {"layout_data": json.dumps(layout)})

    def _submit(self, overlays, name="zz_arc", order="ARC-1"):
        return self.client.post("/api/editor/render", {
            "layout_name": name, "order_id": order,
            "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                          "frames": [{"frame_index": 0, "upload_id": None}], "overlays": overlays}],
        }, format="json")

    def test_a_ring_prints_a_pdf_on_a_vector_layout(self):
        self.assertEqual(self._save(vectorOutput=True).status_code, 200)
        response = self._submit([ring()])
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job = RenderJob.objects.get(id=response.data["job_id"])
        self.assertEqual(job.status, "completed", job.error_message)
        names = zipfile.ZipFile(io.BytesIO(b"".join(self.client.get(f"/api/jobs/{job.id}/download/").streaming_content))).namelist()
        self.assertEqual(sorted(n.rsplit(".", 1)[1] for n in names), ["jpg", "pdf"], names)

    def test_a_bad_ring_is_refused_on_either_kind_of_layout(self):
        self._save("zz_arc_vec", vectorOutput=True)
        self._save("zz_arc_raster")
        for name in ("zz_arc_vec", "zz_arc_raster"):
            for bad in (ring("W" * 60, fontSize=60), ring(reading="up"), ring(fontWeight=700)):
                response = self._submit([bad], name)
                self.assertEqual(response.status_code, 400, (name, bad))
                self.assertIn("Curved text", response.data["detail"])

    def test_a_layout_cannot_hold_a_ring(self):
        response = self._save("zz_arc_holder", overlays=[ring()])
        self.assertEqual(response.status_code, 400)
        self.assertIn("curved text", response.data["detail"].lower())
        self.assertFalse(LayoutCatalogue.objects.filter(name="zz_arc_holder").exists())

    def test_a_ring_that_cannot_be_drawn_fails_the_order_at_once_without_retrying(self):
        self._save(vectorOutput=True)
        with patch("api.views.render.refuse_rings", return_value=None):
            response = self._submit([ring(radius=0)], order="ARC-2")
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job = RenderJob.objects.get(id=response.data["job_id"])
        self.assertEqual(job.status, "failed")
        self.assertEqual(job.retry_count, render_canvas_task.max_retries)
        self.assertEqual(job.output_paths or [], [])

    def _run_with_engine_error(self, error):
        self._save(vectorOutput=True)
        response = self._submit([ring()], order="ARC-3")
        job = RenderJob.objects.get(id=response.data["job_id"])
        with patch("layout_engine.engine.LayoutEngine.generate", side_effect=error):
            try:
                render_canvas_task.run(str(job.canvas_data_id), str(job.id))
            except Exception:  # noqa: BLE001 — a retry is raised outside a worker
                pass
        return RenderJob.objects.get(id=job.id)

    def test_a_calendar_style_wrapper_around_a_ring_failure_is_not_retried(self):
        from services.arc_text import ArcTextError
        try:
            raise RuntimeError("Render failed on January") from ArcTextError("Curved text could not be drawn.")
        except RuntimeError as wrapped:
            job = self._run_with_engine_error(wrapped)
        self.assertEqual(job.status, "failed")
        self.assertEqual(job.retry_count, render_canvas_task.max_retries)
        self.assertEqual(job.error_message, "Curved text could not be drawn.")

    def test_any_other_runtime_error_still_goes_to_the_retry_handler(self):
        job = self._run_with_engine_error(RuntimeError("Render failed on January"))
        self.assertLess(job.retry_count, render_canvas_task.max_retries)
