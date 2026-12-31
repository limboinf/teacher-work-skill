"""批次管理、整批报告与导出：学情报告结构、讲评清单、截图与 PDF 生成。"""

import base64
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from PIL import Image

from app.batch_service import BatchService
from app.learning_report import (
    SCHEMA_VERSION,
    build_learning_report,
    crop_box,
    essay_summary,
    learning_report_html,
    learning_report_markdown,
    review_checklist,
)
from app.report_exports import crop_image, pdf_from_images, zip_marked_images


def image_bytes(fmt="PNG", size=(40, 60), color="white"):
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, format=fmt)
    return out.getvalue()


def graded_result(*verdicts):
    """一页两题：第一题按给定判定逐空作答，第二题全对。"""
    return {"status": "DONE", "error": None, "revision": 0,
            "pages": [{"image_name": "页.png", "width": 400, "height": 600,
                       "questions": [
                           {"index": "3", "title": "计算 $\\frac{1}{2}+\\frac{1}{3}$", "type": "计算题",
                            "knowledge_points": ["分数加法"], "right_answer": "$\\frac{5}{6}$",
                            "answers": [{"is_correct": v, "handwriting": f"答{i}", "box": [[100, 100], [140, 100], [140, 130], [100, 130]],
                                        "right_answer": "$\\frac{5}{6}$"}
                                       for i, v in enumerate(verdicts)]},
                           {"index": "4", "title": "第二大题", "knowledge_points": ["分数加法", "化简"],
                            "answers": [{"is_correct": True, "handwriting": "对", "box": [[10, 10], [30, 10], [30, 30], [10, 30]]}]},
                       ]}],
            "stats": {}}


class LearningReportStructureTests(unittest.TestCase):
    def test_questions_rank_by_wrong_answers_and_carry_crop_regions(self):
        report = build_learning_report(graded_result(False, True, False))
        self.assertEqual(report["schema_version"], SCHEMA_VERSION)
        first, second = report["questions"]
        self.assertEqual((first["reference"], first["wrong"], first["total"]), ("第1页·第3题", 2, 3))
        self.assertEqual((second["reference"], second["wrong"]), ("第1页·第4题", 0))
        self.assertEqual(first["right_answer"], "$\\frac{5}{6}$")
        self.assertEqual([e["answer_index"] for e in first["wrong_examples"]], [1, 3])
        self.assertEqual(first["wrong_examples"][0]["crop"], {"x": 40, "y": 55, "w": 160, "h": 120})
        json.dumps(report, ensure_ascii=False)

    def test_checklist_lists_only_wrong_questions_with_up_to_three_examples(self):
        questions = [{"index": str(i), "knowledge_points": [], "answers": [{"is_correct": False, "box": [[0, 0], [5, 0], [5, 5], [0, 5]]}]}
                     for i in range(1, 12)]
        report = build_learning_report({"pages": [{"image_name": "a.png", "width": 100, "height": 100, "questions": questions}]})
        checklist = review_checklist(report)
        self.assertEqual([item["rank"] for item in checklist], list(range(1, 9)))
        self.assertEqual(checklist[0]["reference"], "第1页·第1题")
        many = build_learning_report({"pages": [{"width": 100, "height": 100, "questions": [
            {"index": "1", "answers": [{"is_correct": False} for _ in range(5)]}]}]})
        self.assertEqual(len(review_checklist(many)[0]["examples"]), 3)

    def test_crop_box_stays_inside_page_and_handles_missing_boxes(self):
        self.assertEqual(crop_box([[900, 500], [950, 500], [950, 560], [900, 560]], 1000, 600),
                         {"x": 840, "y": 464, "w": 160, "h": 132})
        self.assertEqual(crop_box(None, 100, 100), None)
        self.assertEqual(crop_box([[5, 5], [5, 5], [5, 5], [5, 5]], 100, 100), None)

    def test_markdown_and_html_include_checklist_with_embedded_example(self):
        report = build_learning_report(graded_result(False))
        report["review_checklist"] = review_checklist(report)
        report["review_checklist"][0]["examples"][0]["image"] = "data:image/jpeg;base64,/9j/AAA"
        report["essays"] = [{"reference": "第1页", "image_name": "作文.jpg", "status": "done",
                             "total": 36, "full_score": 40, "level": "一类文", "error": ""}]
        markdown = learning_report_markdown(report)
        self.assertLess(markdown.index("## 讲评清单"), markdown.index("## 知识点本次表现"))
        self.assertIn("### 1. 第1页·第3题", markdown)
        self.assertIn("![典型错例](data:image/jpeg;base64,/9j/AAA)", markdown)
        self.assertIn("## 作文评分汇总", markdown)
        self.assertIn("36/40", markdown)
        html = learning_report_html(report)
        self.assertIn('<img src="data:image/jpeg;base64,/9j/AAA"', html)
        # 远程图片不得被识别文本带入离线报告
        injected = build_learning_report(graded_result(False))
        injected["review_checklist"] = review_checklist(injected)
        injected["review_checklist"][0]["examples"][0]["image"] = "https://evil.example/x.jpg"
        self.assertNotIn('<img src="https://evil.example', learning_report_html(injected))

    def test_essay_summary_reads_per_page_review(self):
        result = {"pages": [{"page_id": "p1", "image_name": "a.jpg", "essay_review": {"status": "done", "total": 30, "full_score": 40, "level": None}},
                           {"page_id": "p2", "image_name": "b.jpg"}]}
        self.assertEqual([e["reference"] for e in essay_summary(result)], ["第1页"])
        self.assertEqual(essay_summary(result)[0]["page_id"], "p1")
        self.assertEqual(essay_summary(result)[0]["total"], 30)


class ExportHelpersTests(unittest.TestCase):
    def test_crop_image_scales_and_clamps(self):
        data = crop_image(image_bytes(size=(800, 1200)), (100, 100, 400, 300), max_size=200)
        with Image.open(io.BytesIO(data)) as image:
            self.assertEqual((image.format, image.size), ("JPEG", (200, 150)))
        data = crop_image(image_bytes(size=(800, 1200)), (700, 1100, 500, 500))
        with Image.open(io.BytesIO(data)) as image:
            self.assertEqual(image.size, (100, 100))
        with self.assertRaises(ValueError):
            crop_image(image_bytes(), (90, 90, 50, 50))

    def test_pdf_has_one_a4_page_per_image_in_order(self):
        images = [("001_甲.png", image_bytes(color="red")), ("002_乙.png", image_bytes(size=(300, 100)))]
        data = pdf_from_images(images, title="整班打印")
        self.assertTrue(data.startswith(b"%PDF"))
        self.assertIn(b"/Count 2", data)
        self.assertEqual(data.count(b"/Subtype /Image"), 2)
        self.assertEqual(pdf_from_images(images, title="整班打印"), data)
        with self.assertRaises(ValueError):
            pdf_from_images([], title="空")
        with zipfile.ZipFile(io.BytesIO(zip_marked_images(images))) as archive:
            self.assertEqual(archive.namelist(), ["001_甲.png", "002_乙.png"])


class BatchManagementTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.service = BatchService(self.root)
        self.owner = {"school_id": "s1", "owner_user_id": "u1"}
        self.batch_id = self.service.create_batch("原名称", [("甲.png", image_bytes())], **self.owner)
        self.page_id = self.service.get_batch(self.batch_id)["pages"][0]["id"]

    def store_result(self, result):
        with self.service._db() as db:
            db.execute("UPDATE pages SET status='done',result=? WHERE id=?",
                       (json.dumps(result, ensure_ascii=False), self.page_id))

    def test_rename_requires_owner_and_reasonable_title(self):
        self.assertEqual(self.service.rename_batch(self.batch_id, "  第五周作业  ", **self.owner), "第五周作业")
        with self.assertRaisesRegex(ValueError, "不能为空"):
            self.service.rename_batch(self.batch_id, "   ", **self.owner)
        with self.assertRaisesRegex(ValueError, "不能超过"):
            self.service.rename_batch(self.batch_id, "长" * 101, **self.owner)
        with self.assertRaisesRegex(ValueError, "不存在"):
            self.service.rename_batch(self.batch_id, "x", school_id="s1", owner_user_id="u2")

    def test_add_pages_append_in_order_and_enqueue_only_new_pages(self):
        ids = self.service.add_pages(self.batch_id, [("乙.png", image_bytes("JPEG")), ("丙.png", image_bytes())], **self.owner)
        pages = self.service.get_batch(self.batch_id)["pages"]
        self.assertEqual([p["name"] for p in pages], ["甲.png", "乙.png", "丙.png"])
        self.assertEqual([p["position"] for p in pages], [0, 1, 2])
        self.assertEqual([p["status"] for p in pages[1:]], ["pending", "pending"])
        self.assertTrue(all(Path(p["image_path"]).is_file() for p in pages))
        with self.assertRaisesRegex(ValueError, "请至少"):
            self.service.add_pages(self.batch_id, [], **self.owner)
        with self.assertRaisesRegex(ValueError, "图片损坏"):
            self.service.add_pages(self.batch_id, [("坏.png", b"nope")], **self.owner)
        self.assertEqual(len(self.service.get_batch(self.batch_id)["pages"]), 3)

    def test_delete_removes_rows_and_files_but_not_while_running(self):
        image_path = Path(self.service.get_batch(self.batch_id)["pages"][0]["image_path"])
        self.assertTrue(image_path.is_file())
        with self.assertRaisesRegex(ValueError, "不存在"):
            self.service.delete_batch(self.batch_id, school_id="s1", owner_user_id="u2")
        self.service.delete_batch(self.batch_id, **self.owner)
        self.assertFalse(image_path.exists())
        self.assertEqual(self.service.list_batches(**self.owner), [])
        with self.assertRaises(ValueError):
            self.service.get_batch(self.batch_id)

    def test_combined_result_maps_pages_back_to_page_ids_and_reports(self):
        self.store_result(graded_result(False, True))
        combined = self.service.combined_result(self.batch_id)
        self.assertEqual(combined["pages"][0]["page_id"], self.page_id)
        self.assertEqual(combined["stats"]["wrong"], 1)
        report = self.service.batch_report(self.batch_id)
        self.assertEqual(report["schema_version"], SCHEMA_VERSION)
        self.assertEqual(report["batch"]["title"], "原名称")
        self.assertEqual(report["review_checklist"][0]["reference"], "第1页·第3题")
        self.assertEqual(report["review_checklist"][0]["page_id"], self.page_id)
        self.assertIsNotNone(report["review_checklist"][0]["examples"][0]["crop"])
        self.assertEqual(report["essays"], [])

    def test_page_image_bytes_falls_back_to_embedded_data_url(self):
        self.assertEqual(self.service.page_image_bytes(self.page_id), image_bytes())
        Path(self.service.get_page(self.page_id)["image_path"]).unlink()
        self.assertEqual(self.service.page_image_bytes(self.page_id), None)
        embedded = "data:image/png;base64," + base64.b64encode(image_bytes()).decode("ascii")
        self.store_result({"pages": [{"image_data_url": embedded}]})
        self.assertEqual(self.service.page_image_bytes(self.page_id), image_bytes())


class EssayReviewTests(unittest.TestCase):
    """老师确认作文评分：AI 原建议保留，确认值用于卷面与报告。"""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.service = BatchService(Path(self.temp.name))
        self.ai = {"status": "done", "model": "m", "title": "我的妈妈", "full_score": 30, "total": 24,
                   "level": "良", "dimensions": [
                       {"name": "内容", "max": 10, "score": 8, "comment": "具体"},
                       {"name": "结构", "max": 8, "score": 7, "comment": "清楚"},
                       {"name": "语言", "max": 9, "score": 7, "comment": "通顺"},
                       {"name": "书写", "max": 3, "score": 2, "comment": "工整"}],
                   "comment": "选材真实。", "extra_issues": [{"type": "错别字", "origin": "以经", "replace": "已经", "message": ""}]}
        self.batch_id = self.service.import_results("作文", [("作文.png", {
            "status": "DONE", "error": None, "pages": [{"image_name": "作文.png", "width": 100, "height": 100, "questions": []}],
            "essay_review": self.ai, "stats": {}})])
        self.page_id = self.service.get_batch(self.batch_id)["pages"][0]["id"]

    def result(self):
        return self.service.get_result(self.page_id)

    def test_partial_changes_keep_unedited_ai_values_and_preserve_ai_original(self):
        saved = self.service.save_essay_review(self.page_id, {"dimensions": [{"name": "内容", "score": 9.5}], "comment": "有进步"})
        teacher = saved["essay_review_teacher"]
        self.assertEqual([d["score"] for d in teacher["dimensions"]], [9.5, 7, 7, 2])
        self.assertEqual(teacher["total"], 25.5)
        # 未指定等级时按总分比例重算：25.5/30 = 0.85 → 优
        self.assertEqual(teacher["level"], "优")
        self.assertEqual(teacher["comment"], "有进步")
        self.assertEqual((teacher["ai_total"], teacher["ai_level"]), (24, "良"))
        self.assertEqual(self.result()["essay_review"], self.ai)
        self.assertEqual(saved["revision"], self.result()["revision"])
        self.assertTrue(self.service.get_page(self.page_id)["reviewed"])

    def test_total_and_level_can_be_overridden_and_scores_are_clamped(self):
        teacher = self.service.save_essay_review(self.page_id, {
            "total": 20, "level": "中", "dimensions": [{"name": "内容", "score": 99}, {"name": "结构", "score": -1}]})["essay_review_teacher"]
        self.assertEqual([d["score"] for d in teacher["dimensions"]], [10, 0, 7, 2])
        self.assertEqual((teacher["total"], teacher["level"]), (20, "中"))
        # 再次保存以老师上次确认值为基线：只改分项时总分自动求和，等级按比例重算
        teacher = self.service.save_essay_review(self.page_id, {"dimensions": [{"name": "内容", "score": 10}]})["essay_review_teacher"]
        self.assertEqual(([d["score"] for d in teacher["dimensions"]], teacher["total"], teacher["level"]), ([10, 0, 7, 2], 19, "中"))
        teacher = self.service.save_essay_review(self.page_id, {"comment": "再改评语"})["essay_review_teacher"]
        self.assertEqual((teacher["total"], teacher["level"], teacher["comment"]), (19, "中", "再改评语"))

    def test_level_only_mode_has_no_total_and_rejects_bad_input(self):
        ai = {**self.ai, "full_score": None, "total": None, "level": "优",
              "dimensions": [{"name": "语句通顺", "max": None, "score": None, "comment": ""}]}
        with self.service._db() as db:
            db.execute("UPDATE pages SET result=? WHERE id=?", (json.dumps({"pages": [], "essay_review": ai}, ensure_ascii=False), self.page_id))
        teacher = self.service.save_essay_review(self.page_id, {"level": "良"})["essay_review_teacher"]
        self.assertEqual((teacher["total"], teacher["level"], teacher["dimensions"][0]["score"]), (None, "良", None))
        for bad in ({"total": 31}, {"total": "高"}, {"level": "等" * 21}, {"comment": "长" * 2001}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.service.save_essay_review(self.page_id, bad)

    def test_score_text_prefers_teacher_and_renders_in_report(self):
        from app.homework_marker import essay_score_text, render_report_html
        self.assertEqual(essay_score_text(self.result()), "24/30")
        self.service.save_essay_review(self.page_id, {"total": 29, "level": "优"})
        self.assertEqual(essay_score_text(self.result()), "29/30")
        html = render_report_html({**self.result(), "pages": [
            {"image_name": "a.png", "width": 100, "height": 100, "questions": [], "image_data_url": ""}]}, "m")
        self.assertIn("essay-score", html)
        self.assertIn('"essay_score_text": "29/30"', html)
        with self.service._db() as db:
            db.execute("UPDATE pages SET result=? WHERE id=?", (json.dumps({"pages": []}), self.page_id))
        self.assertIsNone(essay_score_text(self.result()))
        with self.assertRaisesRegex(ValueError, "没有可确认"):
            self.service.save_essay_review(self.page_id, {"total": 1})


if __name__ == "__main__":
    unittest.main()
