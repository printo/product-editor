"""A split canvas: saved as one design per order and never turned, served to the
editor as one print area, and taken as one photo."""
import io
import json
import os
import shutil
import tempfile
import uuid
import zipfile
from datetime import timedelta

from django.test import override_settings
from django.utils import timezone
from PIL import Image
from rest_framework.test import APITestCase

from api.models import APIKey, CanvasData, LayoutCatalogue, RenderJob, UploadedFile
from api.views import invalidate_layout_caches
from layout_engine.engine import LayoutEngine

NAME = "zz_split"
CANVAS = {"width": 1200, "height": 900, "widthMm": 101.6, "heightMm": 76.2, "dpi": 300}
PANELS = [
    {"x": 0.1, "y": 0.1, "width": 0.4, "height": 0.8, "bleedMm": 0},
    {"x": 0.5, "y": 0.1, "width": 0.4, "height": 0.8, "bleedMm": 0},
]


class SplitCanvasTest(APITestCase):
    def setUp(self):
        APIKey.objects.create(key="split-key", name="split", is_ops_team=True, can_generate_layouts=True)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer split-key")
        self.addCleanup(invalidate_layout_caches, NAME)

    def _save(self, frames=PANELS):
        layout = {"name": NAME, "canvas": CANVAS, "frames": frames, "printSheet": {"mode": "canvas", "split": True}}
        return self.client.post(f"/api/ops/layouts/{NAME}", {"layout_data": json.dumps(layout)})

    def test_it_is_saved_as_one_design_that_is_never_turned(self):
        self.assertEqual(self._save().status_code, 200)
        stored = LayoutCatalogue.objects.get(name=NAME).definition
        self.assertTrue(stored["singleDesign"])
        self.assertFalse(stored["orientationRotatable"])
        self.assertTrue(stored["printSheet"]["split"])
        self.assertEqual(len(stored["frames"]), 2)

    def test_one_panel_is_not_a_split_canvas(self):
        response = self._save(PANELS[:1])
        self.assertEqual(response.status_code, 400)
        self.assertIn("at least two print areas", response.data["detail"])

    def test_the_editor_gets_one_print_area_and_the_render_takes_one_photo(self):
        self.assertEqual(self._save().status_code, 200)
        served = self.client.get(f"/api/editor/init?layout={NAME}").data["layout"]
        self.assertEqual(len(served["frames"]), 1)
        self.assertEqual(len(served["splitPanels"]), 2)
        self.assertAlmostEqual(served["frames"][0]["width"], 0.8)

        def submit(photos):
            frames = []
            for index in range(photos):
                upload_id = uuid.uuid4()
                UploadedFile.objects.create(
                    api_key=APIKey.objects.get(name="split"), order_id="SPLIT-1", upload_session_id=upload_id,
                    file_path=f"/tmp/split-{upload_id}.png", original_filename="a.png", file_size_bytes=1,
                )
                frames.append({"frame_index": index, "upload_id": str(upload_id)})
            return self.client.post("/api/editor/render", {
                "layout_name": NAME, "order_id": "SPLIT-1",
                "canvases": [{"canvas_index": 0, "surface_key": "default", "frames": frames}],
            }, format="json")

        self.assertEqual(submit(1).status_code, 202)
        refused = submit(2)
        self.assertEqual(refused.status_code, 400)
        self.assertIn("one design per order", refused.data["detail"])

    def test_the_download_holds_every_panel_and_one_preview(self):
        self.assertEqual(self._save().status_code, 200)
        root = tempfile.mkdtemp(prefix="pe-split-test-")
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        canvas = CanvasData.objects.create(
            order_id="SPLIT-2", api_key=APIKey.objects.get(name="split"), layout_name=NAME,
            expires_at=timezone.now() + timedelta(days=1),
        )
        job = RenderJob.objects.create(canvas_data=canvas, queue_name="standard", status="completed")
        photo = os.path.join(root, "photo.png")
        Image.new("RGB", (400, 300), (200, 40, 40)).save(photo)
        engine = LayoutEngine(root, os.path.join(root, str(job.id)),
                              layout_definition=LayoutCatalogue.objects.get(name=NAME).definition)
        os.makedirs(engine.exports_dir, exist_ok=True)
        job.output_paths = engine.generate(NAME, [photo])
        job.save()

        with override_settings(EXPORTS_DIR=root):
            for content, count in (("print", 2), ("mock", 1)):
                response = self.client.get(f"/api/jobs/{job.id}/download/?content={content}")
                archive = zipfile.ZipFile(io.BytesIO(b"".join(response.streaming_content)))
                self.assertEqual(len(archive.namelist()), count, archive.namelist())
