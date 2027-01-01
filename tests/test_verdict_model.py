"""判分模型：半对与分值、错因分类、多图联合批改、批注避让。"""

import base64
import io
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app import homework_marker as marker
from app.batch_service import BatchService
from app.error_types import ERROR_TYPES, apply_error_types, classify_error, error_type_summary
from app.learning_report import build_learning_report


def png(size=(40, 60)):
    out = io.BytesIO()
    Image.new("RGB", size, "white").save(out, "PNG")
    return out.getvalue()


def answer(value, **extra):
    return {"is_correct": value, "handwriting": "x", "right_answer": "y", "box": [[10, 10], [40, 10], [40, 30], [10, 30]], **extra}


def cloud_page(width=40, height=60, is_correct=True, text="7"):
    """一段可被 normalize_result 消费的 QuestionInfo（口算组块：一题一空）。"""
    return {
        "Width": width, "Height": height, "Angle": 0, "PageIndex": 0,
        "ResultList": [{
            "Question": [{"Text": "3+4=", "Coord": {"LeftTop": {"X": 5, "Y": 5}, "RightTop": {"X": 35, "Y": 5},
                                                      "RightBottom": {"X": 35, "Y": 25}, "LeftBottom": {"X": 5, "Y": 25}}}],
            "Answer": [{"Text": text, "AnswerElement": {"IsCorrect": is_correct, "RightAnswer": "7", "AnswerAnalysis": "三加四等于七"},
                        "Coord": {"LeftTop": {"X": 10, "Y": 10}, "RightTop": {"X": 30, "Y": 10},
                                  "RightBottom": {"X": 30, "Y": 25}, "LeftBottom": {"X": 10, "Y": 25}}}],
            "RightAnswer": "7", "Subject": "数学", "KnowledgePoints": ["10以内加法"], "Parse": [],
        }],
    }


class VerdictModelTests(unittest.TestCase):
    def test_state_key_text_and_scores(self):
        self.assertEqual([marker.state_key(v) for v in (True, False, "partial", None)],
                         ["correct", "wrong", "partial", "unknown"])
        self.assertEqual([marker.score_of(v) for v in (True, "partial", False, None)], [1.0, 0.5, 0.0, 0.0])
        self.assertEqual(marker.verdict_text("partial"), "半对")

    def test_recount_adds_partial_and_scores_per_question_and_page(self):
        result = {"pages": [{"questions": [
            {"answers": [answer(True), answer("partial"), answer(False)]},
            {"answers": [answer("partial", full_score=4)]},
        ]}]}
        marker.recount(result)
        self.assertEqual(result["stats"], {"questions": 2, "answers": 4, "correct": 1, "wrong": 1, "partial": 2, "unknown": 0})
        self.assertEqual((result["pages"][0]["questions"][0]["score"], result["pages"][0]["questions"][0]["full_score"]), (1.5, 3))
        self.assertEqual((result["pages"][0]["questions"][1]["score"], result["pages"][0]["questions"][1]["full_score"]), (2, 4))
        self.assertEqual((result["pages"][0]["score"], result["pages"][0]["full_score"]), (3.5, 7))

    def test_normalize_result_records_page_index_and_partial_stats(self):
        raw = {"JobStatus": "DONE", "MarkInfos": [],
               "QuestionInfo": [cloud_page(), {**cloud_page(is_correct=False, text="8"), "PageIndex": 1}]}
        result = marker.normalize_result(raw, [("a.png", ""), ("b.png", "")])
        self.assertEqual([p["page_index"] for p in result["pages"]], [0, 1])
        self.assertEqual(result["stats"], {"questions": 2, "answers": 2, "correct": 1, "wrong": 1, "partial": 0, "unknown": 0})

    def test_learning_report_scores_partial_as_half(self):
        report = build_learning_report({"pages": [{"questions": [
            {"knowledge_points": ["加法"], "answers": [answer(True), answer("partial"), answer("partial"), answer(False)]},
        ]}]})
        self.assertEqual((report["totals"]["partial"], report["totals"]["wrong"]), (2, 1))
        self.assertEqual(report["accuracy"], 0.5)
        # 半对进入讲评清单的错题证据
        self.assertEqual(len(report["wrong_answers"]), 3)


class ErrorTypeTests(unittest.TestCase):
    def test_rules_pick_primary_and_secondary_reasons(self):
        cases = [
            ({"type": "填空题", "title": "16+3-6=", "analysis": "先算16+3=19，再算19-6=13"}, answer(False), "calculation"),
            ({"type": "选择题", "title": "下列说法正确的是", "analysis": "等式的定义：用等号表示相等关系的式子"}, answer(False), "concept"),
            ({"type": "解答题", "title": "解方程", "analysis": "计算结果正确但步骤不完整，缺少移项过程"}, answer(False), "steps"),
            ({"type": "选择题", "title": "下列正确的是（ ）", "analysis": "本题是单选题，学生选了两个选项"}, answer(False, handwriting="BD"), "misread"),
        ]
        for question, ans, expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(classify_error(question, ans)[0], expected, classify_error(question, ans))

    def test_no_classification_for_correct_or_blank(self):
        self.assertEqual(classify_error({"type": "计算题"}, answer(True)), [])
        self.assertEqual(classify_error({"type": "计算题"}, answer(False, handwriting="")), [])

    def test_apply_error_types_labels_and_summary(self):
        result = {"pages": [{"questions": [{"type": "填空题", "title": "16+3-6=", "analysis": "",
                                            "answers": [answer(False), answer(True)]}]}]}
        apply_error_types(result)
        wrong, right = result["pages"][0]["questions"][0]["answers"]
        self.assertEqual((wrong["error_type"], wrong["error_type_label"]), ("calculation", ERROR_TYPES["calculation"]))
        self.assertNotIn("error_type", right)
        self.assertEqual(error_type_summary(result), {"calculation": 1})

    def test_teacher_choice_is_preserved(self):
        result = {"pages": [{"questions": [{"type": "填空题", "analysis": "计算结果错误",
                                            "answers": [answer(False, error_type="misread", _error_type_touched=True)]}]}]}
        apply_error_types(result)
        self.assertEqual(result["pages"][0]["questions"][0]["answers"][0]["error_type"], "misread")


class ServiceVerdictTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = BatchService(Path(self.tmp.name))
        with patch.object(self.service, "enqueue", return_value=False):
            self.batch = self.service.create_batch("口算", [("a.png", png())], subject="math", grade="g3")
        self.page = self.service.get_batch(self.batch)["pages"][0]

    def tearDown(self):
        self.tmp.cleanup()

    def _seed(self, result):
        with self.service._db() as db:
            db.execute("UPDATE pages SET status='done',result=? WHERE id=?", (json.dumps(result), self.page["id"]))

    def test_partial_verdict_can_be_saved_and_recounted(self):
        self._seed({"status": "DONE", "revision": 0, "pages": [{"width": 40, "height": 60, "questions": [{"answers": [answer(False), answer(True)]}]}]})
        self.service.save_canvas(self.page["id"], 0, 0, [], [
            {"question_index": 0, "answer_index": 0, "is_correct": "partial"},
        ], "e1", [])
        saved = self.service.get_result(self.page["id"])
        self.assertEqual(saved["stats"], {"questions": 1, "answers": 2, "correct": 1, "wrong": 0, "partial": 1, "unknown": 0})
        self.assertEqual(saved["pages"][0]["score"], 1.5)
        self.assertEqual(saved["pages"][0]["questions"][0]["answers"][0]["ai_is_correct"], False)
        with self.assertRaisesRegex(ValueError, "判定"):
            self.service.save_canvas(self.page["id"], 0, 1, [], [
                {"question_index": 0, "answer_index": 0, "is_correct": "yes"}], "e2", [])

    def test_error_type_can_be_overridden_and_resets_on_reverdict(self):
        self._seed({"status": "DONE", "revision": 0, "pages": [{"width": 40, "height": 60, "questions": [
            {"type": "填空题", "title": "16+3-6=", "answers": [answer(False, handwriting="1")]}]}]})
        self.service.save_canvas(self.page["id"], 0, 0, [], [
            {"question_index": 0, "answer_index": 0, "error_type": "misread"}], "e1", [])
        saved = self.service.get_result(self.page["id"])
        self.assertEqual(saved["pages"][0]["questions"][0]["answers"][0]["error_type"], "misread")
        # 老师没显式选过错因的作答：改判后自动重新归类
        self.service.save_canvas(self.page["id"], 0, 1, [], [
            {"question_index": 0, "answer_index": 0, "is_correct": True}], "e2", [])
        saved = self.service.get_result(self.page["id"])
        self.assertNotIn("error_type", saved["pages"][0]["questions"][0]["answers"][0])
        with self.assertRaisesRegex(ValueError, "错因"):
            self.service.save_canvas(self.page["id"], 0, 2, [], [
                {"question_index": 0, "answer_index": 0, "error_type": "nope"}], "e3", [])


class JointGradingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = BatchService(Path(self.tmp.name))
        with patch.object(self.service, "enqueue", return_value=False):
            self.batch = self.service.create_batch("跨页", [("p1.png", png()), ("p2.png", png()), ("p3.png", png())],
                                                   subject="math", grade="g7")
        self.pages = self.service.get_batch(self.batch)["pages"]

    def tearDown(self):
        self.tmp.cleanup()

    def test_grade_jointly_requires_two_to_six_pending_pages(self):
        with self.assertRaisesRegex(ValueError, "2–6"):
            self.service.grade_jointly(self.batch, [self.pages[0]["id"]], school_id=None, owner_user_id=None)
        with self.assertRaisesRegex(ValueError, "重复"):
            self.service.grade_jointly(self.batch, [self.pages[0]["id"], self.pages[0]["id"]], school_id=None, owner_user_id=None)
        with self.assertRaisesRegex(ValueError, "不存在"):
            self.service.grade_jointly(self.batch, [self.pages[0]["id"], "nope"], school_id=None, owner_user_id=None)
        with patch.object(self.service, "enqueue", return_value=False):
            result = self.service.grade_jointly(self.batch, [self.pages[2]["id"], self.pages[0]["id"]], school_id=None,
                                                owner_user_id=None)
        self.assertEqual(result["page_ids"], [self.pages[0]["id"], self.pages[2]["id"]])
        leader, other, member = self.service.get_batch(self.batch)["pages"]
        self.assertEqual((leader["status"], leader["joint_role"]), ("pending", "leader"))
        self.assertEqual((member["status"], member["joint_role"]), ("joint_wait", "member"))
        self.assertEqual(leader["joint_group"], member["joint_group"])
        self.assertIsNone(other["joint_group"])
        # 已批改的页不能参与
        with self.service._db() as db:
            db.execute("UPDATE pages SET status='done' WHERE id=?", (other["id"],))
        with self.assertRaisesRegex(ValueError, "已批改"):
            self.service.grade_jointly(self.batch, [other["id"], leader["id"]], school_id=None, owner_user_id=None)

    def test_joint_submit_sends_all_images_and_results_split_back_by_page(self):
        with patch.object(self.service, "enqueue", return_value=False):
            self.service.grade_jointly(self.batch, [self.pages[0]["id"], self.pages[1]["id"]], school_id=None,
                                       owner_user_id=None)
        leader, member, _ = self.service.get_batch(self.batch)["pages"]
        raw = {"JobStatus": "DONE", "MarkInfos": [],
               "QuestionInfo": [cloud_page(), {**cloud_page(is_correct=False, text="8"), "PageIndex": 1}]}
        client = object()
        with patch.object(marker, "build_client", return_value=client), \
             patch.object(marker, "submit_job", return_value=("job-1", 2, {})) as submit, \
             patch.object(marker, "poll_job", return_value=raw):
            self.service._run(self.batch, self.service._try_execution_lock())
        # 3 页里只联合前两页：第 3 页仍作为单页任务提交，所以联合任务是第一次调用
        joint_call = submit.call_args_list[0]
        self.assertEqual(joint_call.args[1].name, self.pages[0]["image_path"].split("/")[-1])
        self.assertEqual([p.name for p in joint_call.kwargs["extra_images"]],
                         [self.pages[1]["image_path"].split("/")[-1]])
        self.assertNotIn("extra_images", submit.call_args_list[1].kwargs)
        leader, member, _ = self.service.get_batch(self.batch)["pages"]
        self.assertEqual((leader["status"], member["status"]), ("done", "done"))
        self.assertEqual(self.service.get_result(leader["id"])["pages"][0]["questions"][0]["answers"][0]["is_correct"], True)
        self.assertEqual(self.service.get_result(member["id"])["pages"][0]["questions"][0]["answers"][0]["is_correct"], False)
        self.assertEqual(self.service.get_result(member["id"])["pages"][0]["joint_group"], leader["joint_group"])
        self.assertEqual(leader["job_id"], member["job_id"])

    def test_joint_failure_marks_all_pages_failed_and_retry_follows_leader(self):
        with patch.object(self.service, "enqueue", return_value=False):
            self.service.grade_jointly(self.batch, [self.pages[0]["id"], self.pages[1]["id"]], school_id=None,
                                       owner_user_id=None)
        client = object()
        with patch.object(marker, "build_client", return_value=client), \
             patch.object(marker, "submit_job", return_value=("job-1", 2, {})), \
             patch.object(marker, "poll_job", return_value={"JobStatus": "FAIL", "ErrorCode": "x", "QuestionInfo": []}):
            self.service._run(self.batch, self.service._try_execution_lock())
        leader, member, _ = self.service.get_batch(self.batch)["pages"]
        self.assertEqual((leader["status"], member["status"]), ("failed", "failed"))
        self.service.retry_page(member["id"])
        leader, member, _ = self.service.get_batch(self.batch)["pages"]
        self.assertEqual((leader["status"], member["status"]), ("polling", "joint_wait"))


class InkPlacementTests(unittest.TestCase):
    def test_render_report_html_carries_obstacles_and_partial_markup(self):
        page = {"image_name": "a.png", "width": 400, "height": 600, "image_data_url": "data:image/png;base64,AAAA",
                "questions": [{"index": "1", "title": "t", "box": [[10, 10], [200, 10], [200, 200], [10, 200]],
                               "answers": [answer("partial", handwriting="3"), answer(False, handwriting="4")]}]}
        html = marker.render_report_html({"status": "DONE", "error": None, "pages": [page],
                                           "stats": {"questions": 1, "answers": 2, "correct": 0, "wrong": 1, "partial": 1, "unknown": 0}}, "m")
        self.assertIn('"obstacles"', html)
        self.assertIn("function placeCheck", html)
        self.assertIn("function placeGlyph", html)
        self.assertIn('"partial"', html)
        self.assertIn("半对", html)
        self.assertIn("得分", html)

    def test_obstacles_are_question_and_answer_boxes_padded(self):
        obstacles = marker.ink_obstacles({"questions": [
            {"box": [[10, 10], [110, 10], [110, 60], [10, 60]],
             "answers": [answer(True), {"box": [[10, 10], [40, 10], [40, 30], [10, 30]]}, {"box": []}]},
        ]})
        # 题框 + 一个作答框（重复的相同作答框去重）
        self.assertEqual(len(obstacles), 2)
        # 外扩 = max(w,h)*0.04 = 4px
        self.assertEqual(obstacles[0], [6, 6, 108, 58])


if __name__ == "__main__":
    unittest.main()


class InkPlacementRenderingTests(unittest.TestCase):
    """真实渲染：横排口算里，叉不压在相邻的作答框上。"""

    def test_cross_lands_in_blank_space_between_neighbours(self):
        import base64 as b64mod
        try:
            from playwright.sync_api import sync_playwright
        except ImportError:
            self.skipTest("playwright 未安装")
        image = io.BytesIO()
        Image.new("RGB", (1000, 600), "white").save(image, "PNG")
        answers = []
        for i in range(4):
            x = 200 + i * 200
            answers.append({"handwriting": "7", "is_correct": False, "right_answer": "8",
                            "box": [[x, 300], [x + 40, 300], [x + 40, 340], [x, 340]]})
        page = {"image_name": "a.png", "width": 1000, "height": 600,
                "image_data_url": "data:image/png;base64," + b64mod.b64encode(image.getvalue()).decode(),
                "questions": [{"index": "1", "title": "口算", "answers": answers}]}
        html = marker.render_report_html({"status": "DONE", "error": None, "pages": [page],
                                           "stats": marker.new_stats()}, "m")
        playwright = sync_playwright().start()
        self.addCleanup(playwright.stop)
        try:
            browser = playwright.chromium.launch(channel="chromium", headless=True)
        except Exception as exc:
            if "Executable" in str(exc):
                self.skipTest("Chromium 未安装")
            raise
        self.addCleanup(browser.close)
        tab = browser.new_page(viewport={"width": 1400, "height": 900})
        tab.set_content(html, wait_until="load")
        tab.locator(".img-wrap img").first.evaluate("img => img.decode()")
        # 第 2 个作答的叉（penmark data-answer="0-0-1" 的第二条路径）不应与相邻作答框相交
        marks = tab.locator('#page-1 .penmark[data-answer="0-0-1"] path')
        self.assertEqual(marks.count(), 3)  # 圈 1 条 + 叉 2 条
        img_box = tab.locator("#page-1 .img-wrap img").first.bounding_box()
        scale = img_box["width"] / 1000
        cross = marks.nth(1).bounding_box()
        # 相邻作答（第 1、3 个）在原图坐标的框
        for neighbour in (0, 2):
            x = 200 + neighbour * 200
            nx, ny = img_box["x"] + x * scale, img_box["y"] + 300 * scale
            nw, nh = 40 * scale, 40 * scale
            overlaps = (cross["x"] < nx + nw and cross["x"] + cross["width"] > nx
                        and cross["y"] < ny + nh and cross["y"] + cross["height"] > ny)
            self.assertFalse(overlaps, f"叉压在了第 {neighbour + 1} 个作答上")
        tab.close()
