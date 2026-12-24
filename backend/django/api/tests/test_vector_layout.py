"""A vector layout end to end: saved, submitted with no photo, rendered to PDF."""
import json
import os
import shutil
import tempfile
import zipfile
import io
from datetime import timedelta
from unittest.mock import patch

from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from api.models import APIKey, CanvasData, EmbedSession, LayoutCatalogue, RenderJob
from api.tasks import notify_caller_webhook_task, render_canvas_task


class VectorLayoutTest(APITestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        folders = override_settings(
            STORAGE_ROOT=self.root,
            EXPORTS_DIR=os.path.join(self.root, "exports"),
            UPLOADS_DIR=os.path.join(self.root, "uploads"),
        )
        folders.enable()
        self.addCleanup(folders.disable)
        os.makedirs(os.path.join(self.root, "exports"))
        self.key = APIKey.objects.create(key="vector-key", name="vector", is_ops_team=True, can_generate_layouts=True)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer vector-key")

    def _save(self, **extra):
        layout = {
            "name": "zz_stamp",
            "canvas": {"width": 600, "height": 300, "widthMm": 50.8, "heightMm": 25.4},
            "frames": [{"x": 0, "y": 0, "width": 1, "height": 1}],
            **extra,
        }
        response = self.client.post("/api/ops/layouts/zz_stamp", {"layout_data": json.dumps(layout)})
        self.assertEqual(response.status_code, 200, response.data)
        return LayoutCatalogue.objects.get(name="zz_stamp").definition

    def _submit(self, overlays):
        return self.client.post("/api/editor/render", {
            "layout_name": "zz_stamp", "order_id": "STAMP-1",
            "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                          "frames": [{"frame_index": 0, "upload_id": None}], "overlays": overlays}],
        }, format="json")

    def test_the_setting_survives_a_save_that_does_not_send_it(self):
        self.assertTrue(self._save(vectorOutput=True)["vectorOutput"])
        self.assertTrue(self._save()["vectorOutput"])
        self.assertNotIn("vectorOutput", self._save(vectorOutput=False))

    def test_a_typed_design_prints_a_pdf_with_a_preview(self):
        self._save(vectorOutput=True)
        text = {"type": "text", "text": "Printo", "color": "#cc0000", "fontSize": 60, "x": 50, "y": 50}
        response = self._submit([text])
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        # In this process: the worker's signals would close the test's connection.
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job = RenderJob.objects.get(id=response.data["job_id"])
        self.assertEqual(job.status, "completed", job.error_message)
        download = self.client.get(f"/api/jobs/{job.id}/download/")
        names = zipfile.ZipFile(io.BytesIO(b"".join(download.streaming_content))).namelist()
        self.assertEqual(sorted(n.rsplit(".", 1)[1] for n in names), ["jpg", "pdf"], names)

    def test_an_empty_design_is_refused_at_the_submit(self):
        self._save(vectorOutput=True)
        self.assertEqual(self._submit([]).status_code, 400)

    def test_a_photo_in_a_print_area_is_refused_not_left_out(self):
        self._save(vectorOutput=True)
        response = self.client.post("/api/editor/render", {
            "layout_name": "zz_stamp", "order_id": "STAMP-2",
            "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                          "frames": [{"frame_index": 0, "upload_id": "0f8fad5b-d9cb-469f-a165-70867728950e"}],
                          "overlays": [{"type": "text", "text": "a"}]}],
        }, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertIn("main photo", response.data["detail"])

    def test_white_text_or_a_bad_number_is_refused_at_the_submit(self):
        self._save(vectorOutput=True)
        for overlay in ({"type": "text", "text": "a", "color": "#ffffff"}, {"type": "text", "text": "a", "x": "nan"}):
            self.assertEqual(self._submit([overlay]).status_code, 400, overlay)

    def test_white_text_is_taken_where_the_product_shows_through(self):
        self._save(vectorOutput=True, printSheet={"mode": "bleed", "background": "transparent"})
        response = self._submit([{"type": "text", "text": "a", "color": "#ffffff"}])
        self.assertEqual(response.status_code, 202, response.data)
        self.assertEqual(self._submit([]).status_code, 400)

    def test_bad_items_are_refused_at_the_submit_not_in_the_worker(self):
        self._save(vectorOutput=True)
        text = {"type": "text", "text": "a"}
        for bad in (
            {"type": "sticker"}, {"type": "image", "fileId": "0f8fad5b-d9cb-469f-a165-70867728950e"},
            {**text, "fontSize": 10 ** 400}, {**text, "text": "word " * 100_000}, {"type": "shape", "svgPath": 5},
        ):
            self.assertEqual(self._submit([text, bad]).status_code, 400, str(bad)[:50])

    def test_the_refusal_says_what_is_wrong(self):
        self._save(vectorOutput=True)
        response = self._submit([{"type": "text", "text": "x" * 2001}])
        self.assertEqual(response.status_code, 400)
        self.assertIn("2000 characters", response.data["detail"])

    def test_one_blank_side_still_prints(self):
        self._save(vectorOutput=True)
        side = {"surface_key": "canvas", "frames": [{"frame_index": 0, "upload_id": None}]}
        response = self.client.post("/api/editor/render", {
            "layout_name": "zz_stamp", "order_id": "STAMP-3",
            "canvases": [{**side, "canvas_index": 0, "overlays": [{"type": "text", "text": "a"}]},
                         {**side, "canvas_index": 1, "overlays": []}],
        }, format="json")
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job.refresh_from_db()
        self.assertEqual((job.status, len(job.output_paths)), ("completed", 2), job.error_message)

    def test_an_order_quantity_does_not_apply(self):
        self._save(vectorOutput=True)
        EmbedSession.objects.create(order_id="STAMP-1", api_key=self.key, qty=5,
                                    expires_at=timezone.now() + timedelta(hours=1))
        response = self._submit([{"type": "text", "text": "a"}])
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        self.assertIsNone(job.render_state["qty_summary"])

    def test_the_webhook_offers_no_uploads_link_for_a_typed_design(self):
        self._save(vectorOutput=True)
        job = RenderJob.objects.get(id=self._submit([{"type": "text", "text": "a"}]).data["job_id"])
        render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        CanvasData.objects.filter(id=job.canvas_data_id).update(callback_url="https://example.com/hook")
        with patch("services.url_safety.post_webhook_safely") as post:
            post.return_value.status_code = 200
            notify_caller_webhook_task.run(str(job.canvas_data_id), str(job.id))
        sent = json.loads(post.call_args.kwargs.get("data") or post.call_args.args[1])
        self.assertIsNone(sent["uploads_download_url"])
        self.assertEqual(sent["export_format"], "pdf")

    def test_an_ordinary_layout_still_needs_a_photo(self):
        self._save()
        self.assertEqual(self._submit([{"type": "text", "text": "a"}]).status_code, 400)
