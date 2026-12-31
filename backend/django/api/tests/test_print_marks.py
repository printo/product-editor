"""Production marks from the ops save to the worker's print file: the setting
is kept, the order number reaches the label, and it is refused on a
see-through layout."""
import io
import json
import os
import shutil
import tempfile
import zipfile
from unittest.mock import patch

from django.test import override_settings
from PIL import Image
from rest_framework.test import APITestCase

import services.print_marks as print_marks
from api.models import APIKey, LayoutCatalogue, RenderJob
from api.tasks import render_canvas_task

CANVAS = {"width": 600, "height": 900, "widthMm": 50.8, "heightMm": 76.2, "dpi": 300}
AREA = {"x": 0, "y": 0, "width": 1, "height": 1, "xMm": 5.08, "yMm": 5.08,
        "widthMm": 40.64, "heightMm": 66.04, "bleedMm": 5.08}


class PrintMarksTest(APITestCase):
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
        APIKey.objects.create(key="marks-key", name="marks", is_ops_team=True, can_generate_layouts=True)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer marks-key")

    def _save(self, sheet):
        layout = {"name": "zz_marks", "canvas": CANVAS, "frames": [AREA], "printSheet": sheet}
        return self.client.post("/api/ops/layouts/zz_marks", {"layout_data": json.dumps(layout)})

    def _upload(self):
        data = io.BytesIO()
        Image.new("RGB", (480, 780), (20, 90, 200)).save(data, "PNG")
        start = self.client.post("/api/upload/init", {
            "filename": "p.png", "file_size": len(data.getvalue()), "total_chunks": 1}, format="json")
        upload_id = start.data["upload_id"]
        self.client.put(f"/api/upload/{upload_id}/chunk?index=0", data.getvalue(),
                        content_type="application/octet-stream")
        self.assertEqual(self.client.post(f"/api/upload/{upload_id}/complete").status_code, 201)
        return upload_id

    def test_the_print_file_carries_the_marks_and_the_order_number(self):
        self.assertEqual(self._save({"mode": "canvas", "bleedFill": "blur", "marks": True}).status_code, 200)
        self.assertIs(LayoutCatalogue.objects.get(name="zz_marks").definition["printSheet"]["marks"], True)
        response = self.client.post("/api/editor/render", {
            "layout_name": "zz_marks", "order_id": "MARK-7",
            "canvases": [{"canvas_index": 0, "surface_key": "canvas",
                          "frames": [{"frame_index": 0, "upload_id": self._upload()}]}],
        }, format="json")
        self.assertEqual(response.status_code, 202, response.data)
        job = RenderJob.objects.get(id=response.data["job_id"])
        with patch.object(print_marks, "mark_label", wraps=print_marks.mark_label) as label:
            render_canvas_task.run(str(job.canvas_data_id), str(job.id))
        job.refresh_from_db()
        self.assertEqual(job.status, "completed", job.error_message)
        label.assert_called_once()
        order_id, size_mm, panel = label.call_args.args
        self.assertEqual((order_id, panel), ("MARK-7", (1, 1)))
        self.assertAlmostEqual(size_mm[0], 40.64, places=1)
        self.assertAlmostEqual(size_mm[1], 66.04, places=1)
        archive = zipfile.ZipFile(io.BytesIO(b"".join(
            self.client.get(f"/api/jobs/{job.id}/download/?content=print").streaming_content)))
        with Image.open(io.BytesIO(archive.read(archive.namelist()[0]))) as page:
            border = print_marks.BORDER
            self.assertEqual(page.size, (600 + 2 * border, 900 + 2 * border))
            self.assertEqual(page.convert("RGB").getpixel((border + 60, 70)), (0, 0, 0))

    def test_marks_are_refused_on_a_see_through_layout(self):
        response = self._save({"mode": "canvas", "background": "transparent", "marks": True})
        self.assertEqual(response.status_code, 400)
        self.assertIn("transparent", response.json()["detail"])
