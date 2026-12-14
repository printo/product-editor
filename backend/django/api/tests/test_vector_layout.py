"""A vector layout end to end: saved, submitted with no photo, rendered to PDF."""
import json
import os
import shutil
import tempfile
import zipfile
import io

from django.test import override_settings
from rest_framework.test import APITestCase

from api.models import APIKey, LayoutCatalogue, RenderJob
from api.tasks import render_canvas_task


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

    def test_an_ordinary_layout_still_needs_a_photo(self):
        self._save()
        self.assertEqual(self._submit([{"type": "text", "text": "a"}]).status_code, 400)
