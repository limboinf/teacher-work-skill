"""上传预处理：PDF 拆页、EXIF 方向、页数限制；以及云端 Angle 转正。"""

import base64
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app import ingest
from app import homework_marker as marker
from app.batch_service import BatchService

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "rot90_describe.json"


def image_bytes(fmt="PNG", size=(40, 60), color="white", **kwargs):
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, format=fmt, **kwargs)
    return out.getvalue()


class IngestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.service = BatchService(self.root)

    def test_pdf_is_split_into_ordered_png_pages(self):
        pdf = io.BytesIO()
        Image.new("RGB", (300, 400), "white").save(pdf, format="PDF", save_all=True,
                                                     append_images=[Image.new("RGB", (300, 400), "black")])
        pages = ingest.split_pdf(pdf.getvalue(), "作业", dpi=72)
        self.assertEqual([name for name, _ in pages], ["作业-p1.png", "作业-p2.png"])
        for name, data in pages:
            with Image.open(io.BytesIO(data)) as image:
                self.assertEqual((image.format, image.size), ("PNG", (300, 400)))

    def test_upload_normalization_expands_pdf_and_sniffs_real_format(self):
        pdf = io.BytesIO()
        Image.new("RGB", (120, 160), "white").save(pdf, format="PDF", save_all=True,
                                                     append_images=[Image.new("RGB", (120, 160), "grey")])
        prepared = ingest.normalize_uploads([
            ("作业/单元卷.pdf", pdf.getvalue()),
            ("../伪装.png", image_bytes("JPEG")),          # 实际是 JPEG
            ("plain.bmp", image_bytes("BMP")),
        ])
        self.assertEqual([item[0] for item in prepared], ["单元卷-p1.png", "单元卷-p2.png", "伪装.png", "plain.bmp"])
        self.assertEqual([item[2] for item in prepared], [".png", ".png", ".jpg", ".bmp"])
        # PDF 页按 200 DPI 渲染：120×160 pt → 334×445 px
        self.assertEqual([item[3:] for item in prepared], [(334, 445), (334, 445), (40, 60), (40, 60)])
        with self.assertRaisesRegex(ValueError, "损坏"):
            ingest.normalize_uploads([("坏.pdf", b"%PDF-1.4 broken")])
        with self.assertRaisesRegex(ValueError, "至少"):
            ingest.normalize_uploads([])
        with self.assertRaisesRegex(ValueError, "10MB"):
            with patch.object(marker, "MAX_BASE64_BYTES", 7):
                ingest.normalize_uploads([("大.png", image_bytes())])
        with self.assertRaisesRegex(ValueError, "最多"):
            ingest.normalize_uploads([("a.png", image_bytes()), ("b.png", image_bytes())], limit=1)
        with patch.object(ingest, "MAX_PDF_PAGES", 1):
            with self.assertRaisesRegex(ValueError, "最多 1 页"):
                ingest.normalize_uploads([("多.pdf", pdf.getvalue())])

    def test_exif_orientation_is_baked_into_pixels(self):
        exif = Image.Exif()
        exif[0x0112] = 6   # 相机竖拍：需要顺时针转 90°
        photo = io.BytesIO()
        Image.new("RGB", (80, 40), "red").save(photo, format="JPEG", exif=exif)
        ext, stored, width, height = ingest.validate_image(photo.getvalue())
        self.assertEqual((ext, width, height), (".png", 40, 80))
        self.assertEqual(ext, ".png")
        plain = ingest.validate_image(image_bytes("JPEG"))
        self.assertEqual((plain[0], (plain[2], plain[3])), (".jpg", (40, 60)))

    def test_batch_service_accepts_pdf_and_keeps_page_order(self):
        pdf = io.BytesIO()
        Image.new("RGB", (60, 80), "white").save(pdf, format="PDF", save_all=True,
                                                   append_images=[Image.new("RGB", (60, 80), "black")])
        batch_id = self.service.create_batch("PDF 作业", [("单元卷.pdf", pdf.getvalue()), ("散图.jpg", image_bytes("JPEG"))])
        pages = self.service.get_batch(batch_id)["pages"]
        self.assertEqual([p["name"] for p in pages], ["单元卷-p1.png", "单元卷-p2.png", "散图.jpg"])
        self.assertEqual([(p["width"], p["height"]) for p in pages[:2]], [(167, 223), (167, 223)])
        self.assertTrue(all(Path(p["image_path"]).suffix == ".png" for p in pages[:2]))
        self.assertEqual(Path(pages[2]["image_path"]).suffix, ".jpg")


class OrientationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.service = BatchService(self.root)
        self.owner = {"school_id": "s1", "owner_user_id": "u1"}

    def test_per_page_angle_is_normalized_and_points_rotate_consistently(self):
        raw = json.loads(FIXTURE.read_text(encoding="utf-8"))
        result = marker.normalize_result(raw, [("rot90.png", "")])
        page = result["pages"][0]
        self.assertEqual(page["angle"], 90)          # 顶层 Angle 恒为 0，必须读每页的
        self.assertEqual((page["width"], page["height"]), (1440, 1080))
        # 上传图是顺时针转了 90° 的页面：云端第一块的坐标贴着右边竖向排布，转正后应横跨整行
        block = raw["QuestionInfo"][0]["ResultList"][0]["Coord"][0]
        x0, y0 = block["LeftTop"]["X"], block["LeftTop"]["Y"]
        x1, y1 = block["RightBottom"]["X"], block["RightBottom"]["Y"]
        (ux0, uy0), (ux1, uy1) = marker.rotate_point(x0, y0, 90, 1440, 1080), marker.rotate_point(x1, y1, 90, 1440, 1080)
        self.assertGreater(abs(ux1 - ux0), 900)
        self.assertLess(abs(uy1 - uy0), 260)
        for question in page["questions"]:
            for point in question.get("box") or []:
                self.assertLessEqual(point[0], 1440)
                self.assertLessEqual(point[1], 1080)
        self.assertEqual(marker.rotate_point(0, 0, 90, 1440, 1080), (0, 1440))
        self.assertEqual(marker.rotate_point(10, 20, 180, 100, 50), (90, 30))
        self.assertEqual(marker.rotate_point(10, 20, 270, 100, 50), (30, 10))

    def test_apply_orientation_rotates_image_boxes_and_embedded_data(self):
        raw = json.loads(FIXTURE.read_text(encoding="utf-8"))
        sideways = io.BytesIO()
        Image.new("RGB", (1440, 1080), "white").save(sideways, format="PNG")
        result = marker.normalize_result(raw, [("rot90.png", base64.b64encode(sideways.getvalue()).decode())])
        before = result["pages"][0]["questions"][0]["box"]
        upright = marker.apply_orientation(result, sideways.getvalue())
        self.assertIsNotNone(upright)
        page = result["pages"][0]
        self.assertEqual((page["width"], page["height"], page["angle"], page["source_angle"]), (1080, 1440, 0, 90))
        self.assertTrue(page["image_data_url"].startswith("data:image/png;base64,"))
        self.assertNotEqual(page["questions"][0]["box"], before)
        with Image.open(io.BytesIO(upright)) as image:
            self.assertEqual(image.size, (1080, 1440))
        # 角度为 0 时什么都不做
        plain = marker.normalize_result(raw, [("x", "")])
        plain["pages"][0]["angle"] = 0
        self.assertIsNone(marker.apply_orientation(plain, sideways.getvalue()))

    def test_service_persists_upright_page_and_keeps_original(self):
        batch_id = self.service.create_batch("横拍", [("横拍.png", image_bytes(size=(1440, 1080)))], **self.owner)
        page = self.service.get_batch(batch_id)["pages"][0]
        original = Path(page["image_path"])
        raw = json.loads(FIXTURE.read_text(encoding="utf-8"))
        image_data = original.read_bytes()
        result = marker.normalize_result(raw, [("横拍.png", base64.b64encode(image_data).decode())])
        self.service._upright_page(page, page["id"], result, image_data)
        stored = self.service.get_page(page["id"])
        self.assertEqual((stored["width"], stored["height"]), (1080, 1440))
        self.assertTrue(stored["image_path"].endswith(".png"))
        self.assertTrue(Path(page["image_path"]).is_file())
        self.assertTrue(original.with_name(f"{original.stem}.orig{original.suffix}").is_file())
        self.assertEqual(self.service.page_image_bytes(page["id"]), Path(page["image_path"]).read_bytes())

if __name__ == "__main__":
    unittest.main()
