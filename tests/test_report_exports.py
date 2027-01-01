import io
import json
import unittest
import zipfile
from pathlib import Path

from PIL import Image

from app.homework_marker import render_report_html
from app.report_exports import answer_rows, export_marked_images, knowledge_summary, zip_marked_images


ROOT = Path(__file__).resolve().parents[1]
COMBINED_RESULT = ROOT / "reports" / "combined_20261025-181842" / "result.json"


def load_combined_result():
    with COMBINED_RESULT.open(encoding="utf-8") as source:
        return json.load(source)


class ReportExportsTests(unittest.TestCase):
    def test_empty_marked_image_export_fails_clearly(self):
        with self.assertRaisesRegex(ValueError, "没有可导出的已批改图片"):
            export_marked_images({"pages": [
                {"image_name": "失败.png", "error": {"message": "识别失败"}},
                {"image_name": "缺少原图.png", "questions": []},
            ]})

    def test_zip_contains_only_top_level_png_files(self):
        image = io.BytesIO()
        Image.new("RGB", (2, 3), "white").save(image, format="PNG")
        images = [("001_同名.png", image.getvalue()), ("003_同名.png", image.getvalue())]

        archive_bytes = zip_marked_images(images)

        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
            self.assertEqual(archive.namelist(), ["001_同名.png", "003_同名.png"])
            self.assertTrue(all("/" not in name and name.endswith(".png")
                                for name in archive.namelist()))
            self.assertTrue(all(archive.read(name).startswith(b"\x89PNG\r\n\x1a\n")
                                for name in archive.namelist()))

    def test_real_result_answer_and_knowledge_summaries(self):
        result = load_combined_result()

        rows = answer_rows(result)
        verdict_counts = {verdict: sum(row["判定"] == verdict for row in rows)
                          for verdict in ("正确", "错误", "未判定")}
        points = {row["知识点"]: row["涉及错题数"] for row in knowledge_summary(result)}

        self.assertEqual(len(rows), 46)
        self.assertEqual(verdict_counts, {"正确": 41, "错误": 5, "未判定": 0})
        self.assertEqual(points, {
            "找数字排列规律": 2,
            "加减混合运算": 1,
            "20以内数的大小比较": 1,
        })

    def test_report_html_escapes_script_terminators_and_renders_review_comment(self):
        payload = "</script><script>window.pwned=1</script>"
        result = {
            "stats": {"questions": 1, "answers": 4, "correct": 2, "wrong": 1, "unknown": 1},
            "pages": [{
                "image_name": payload,
                "questions": [{
                    "index": 1,
                    "answers": [{
                        "handwriting": "答案",
                        "is_correct": True,
                        "reviewed": True,
                        "teacher_comment": "复核批语 <保留>",
                    }],
                }],
            }],
        }

        html = render_report_html(result, payload)

        self.assertNotIn(payload, html)
        self.assertIn(r"\u003c/script\u003e\u003cscript\u003ewindow.pwned=1\u003c/script\u003e", html)
        self.assertIn("复核批语 \\u003c保留\\u003e", html)
        self.assertIn("const judged = s.correct + s.wrong + (s.partial || 0);", html)
        self.assertIn("(s.partial || 0) * 0.5) / judged * 100", html)
        self.assertIn('"correct": 2', html)
        self.assertIn('"wrong": 1', html)
        self.assertIn('"unknown": 1', html)


if __name__ == "__main__":
    unittest.main()
