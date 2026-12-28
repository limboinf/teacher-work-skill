"""一致性校验与多模态 LLM 复核层测试（假客户端，不发网络请求）。"""
from __future__ import annotations

import io
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from app.batch_service import BatchService
from app.consistency import canonical, equivalent, find_conflict
from app.grading_profiles import apply_post_rules, resolve_profile
from app.llm_review import (
    LLMReviewer,
    build_essay_review,
    crop_question,
    essay_rubric,
    needs_llm,
    parse_json_reply,
)


def box(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def answer(handwriting, right, is_correct, b=None):
    return {"handwriting": handwriting, "right_answer": right, "is_correct": is_correct,
            "analysis": "", "box": b or box(100, 100, 200, 140)}


def result_with(questions):
    return {"status": "DONE", "error": None,
            "pages": [{"width": 800, "height": 1000, "questions": questions}]}


class FakeClient:
    model = "fake-vl"

    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def chat_json(self, system, text, images):
        self.calls.append((system, text, images))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


class ConsistencyTests(unittest.TestCase):
    def test_canonical_unifies_latex_symbols_and_width(self):
        self.assertEqual(canonical("$75^\\circ$"), "75°")
        self.assertEqual(canonical("75°"), "75°")
        self.assertEqual(canonical("\\angle OBC"), "∠OBC")
        self.assertEqual(canonical("ＡＢＣ。"), "ABC")

    def test_numeric_equivalence(self):
        self.assertTrue(equivalent("0.5", "1/2", ignore_case=False))
        self.assertTrue(equivalent("50%", "0.5", ignore_case=False))
        self.assertTrue(equivalent("\\frac{1}{2}", "0.5", ignore_case=False))
        self.assertFalse(equivalent("0.5m", "0.5cm", ignore_case=False))

    def test_judged_correct_but_differs_is_conflict(self):
        q = {"type": "填空题", "title": "two s___"}
        self.assertIn("不一致", find_conflict(q, answer("eat", "eats", True), True))
        # 判对方向忽略大小写，不误报
        self.assertIsNone(find_conflict(q, answer("Beijing", "beijing", True), True))

    def test_judged_wrong_but_identical_is_conflict(self):
        q = {"type": "填空题"}
        self.assertIsNotNone(find_conflict(q, answer("1/2", "0.5", False), False))
        # 判错方向严格：仅大小写差异交给原有的大小写规则处理
        self.assertIsNone(find_conflict(q, answer("beijing", "Beijing", False), False))

    def test_open_or_long_answers_are_skipped(self):
        self.assertIsNone(find_conflict({"type": "解答题"}, answer("x=2", "x=3", True), True))
        long_hw = "因为两直线平行所以同位角相等，又因为对顶角相等，所以角一等于角二"
        self.assertIsNone(find_conflict({"type": "填空题"}, answer(long_hw, "略", True), True))

    def test_post_rules_escalate_conflict_and_keep_cloud_verdict(self):
        result = result_with([{"index": "1", "subject": "英语", "type": "填空题", "title": "two s___",
                               "answers": [answer("eat", "eats", True)]}])
        apply_post_rules(result, resolve_profile("english", "g7"))
        a = result["pages"][0]["questions"][0]["answers"][0]
        self.assertIsNone(a["is_correct"])
        self.assertTrue(a["ai_is_correct"])
        self.assertTrue(a["consistency_conflict"])
        self.assertTrue(any("不一致" in f for f in a["review_flags"]))


class RoutingAndParsingTests(unittest.TestCase):
    def test_parse_json_reply_tolerates_fences_and_chatter(self):
        self.assertEqual(parse_json_reply('好的：\n```json\n{"a": 1}\n```'), {"a": 1})
        self.assertEqual(parse_json_reply([{"type": "text", "text": '{"b": 2} 以上'}]), {"b": 2})
        with self.assertRaises(ValueError):
            parse_json_reply("没有 JSON")

    def test_routing_flagged_scope(self):
        mid = resolve_profile("math", "g7")
        clean = {"type": "填空题", "title": "1+1=", "answers": [answer("2", "2", True)]}
        geometry = {"type": "problem-solving", "title": "求∠OBC的度数", "answers": [answer("60°", "75°", False)]}
        pending = {"type": "填空题", "title": "x", "answers": [{**answer("2", "3", None), "needs_review": True}]}
        self.assertFalse(needs_llm(clean, mid))
        self.assertTrue(needs_llm(geometry, mid))
        self.assertTrue(needs_llm(pending, mid))
        self.assertTrue(needs_llm(clean, mid, scope="all"))
        self.assertFalse(needs_llm(geometry, resolve_profile("math", "g2")))

    def test_crop_uses_question_and_answer_boxes(self):
        image = Image.new("RGB", (800, 1000), "white")
        q = {"box": box(100, 100, 300, 200), "answers": [answer("x", "y", True, box(250, 180, 400, 260))]}
        with Image.open(io.BytesIO(crop_question(image, q))) as crop:
            self.assertLess(crop.width, 800)
            self.assertGreater(crop.width, 300)
        with Image.open(io.BytesIO(crop_question(image, {"answers": []}))) as full:
            self.assertEqual(full.size, (800, 1000))


class LLMReviewerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.image_path = Path(self.tmp.name) / "page.png"
        Image.new("RGB", (800, 1000), "white").save(self.image_path)

    def tearDown(self):
        self.tmp.cleanup()

    def geometry_result(self, cloud_verdict):
        return result_with([{"index": "1", "subject": "数学", "type": "problem-solving",
                             "title": "求∠OBC的度数", "box": box(50, 50, 600, 400),
                             "answers": [answer("∠OBC为60°", "105°", cloud_verdict)]}])

    def test_disagreement_escalates_to_review_with_both_opinions(self):
        client = FakeClient([{"solution": "180-45-60=75", "items": [
            {"answer_index": 0, "student_answer": "60°", "reference_answer": "75°",
             "verdict": "wrong", "confidence": "high", "reason": "应为75°"}]}])
        result = LLMReviewer(client).review(self.geometry_result(True), resolve_profile("math", "g7"),
                                            self.image_path)
        a = result["pages"][0]["questions"][0]["answers"][0]
        self.assertIsNone(a["is_correct"])
        self.assertTrue(a["ai_is_correct"])
        self.assertFalse(a["llm_review"]["agree"])
        self.assertEqual(a["llm_review"]["reference_answer"], "75°")
        self.assertTrue(any("LLM 复核判错" in f for f in a["review_flags"]))
        self.assertEqual(result["llm_summary"]["disagreed"], 1)
        # 提示词不泄露云端参考答案，保证是独立解题
        self.assertNotIn("105", client.calls[0][1])
        self.assertEqual(len(client.calls[0][2]), 1)

    def test_agreement_keeps_verdict_and_marks_double_check(self):
        client = FakeClient([{"items": [{"answer_index": 0, "verdict": "wrong", "confidence": "high",
                                          "reference_answer": "75°", "reason": "应为75°"}]}])
        result = LLMReviewer(client).review(self.geometry_result(False), resolve_profile("math", "g7"),
                                            self.image_path)
        a = result["pages"][0]["questions"][0]["answers"][0]
        self.assertFalse(a["is_correct"])
        self.assertTrue(a["llm_review"]["agree"])
        self.assertNotIn("review_flags", a)
        self.assertEqual(result["llm_summary"]["agreed"], 1)

    def test_failure_keeps_cloud_verdict(self):
        client = FakeClient([RuntimeError("timeout")])
        result = LLMReviewer(client).review(self.geometry_result(False), resolve_profile("math", "g7"),
                                            self.image_path)
        a = result["pages"][0]["questions"][0]["answers"][0]
        self.assertFalse(a["is_correct"])
        self.assertIn("timeout", a["llm_review"]["error"])
        self.assertEqual(result["llm_summary"]["failed"], 1)

    def test_clean_questions_are_not_sent(self):
        client = FakeClient([])
        result = result_with([{"type": "填空题", "title": "1+1", "answers": [answer("2", "2", True)]}])
        LLMReviewer(client).review(result, resolve_profile("math", "g7"), self.image_path)
        self.assertEqual(client.calls, [])
        self.assertEqual(result["llm_summary"]["reviewed"], 0)

    def test_essay_scoring_clamps_and_sums(self):
        profile = resolve_profile("chinese", "g7", "essay")
        full, dims = essay_rubric(profile)
        self.assertEqual(full, 50)
        self.assertEqual(sum(d["max"] for d in dims), 50)
        reply = {"title": "那一次，我真后悔", "level": "优",
                 "dimensions": [{"name": "立意与内容", "score": 99, "comment": "切题"},
                                {"name": "结构", "score": 8, "comment": "清楚"},
                                {"name": "语言", "score": 11.3, "comment": "通顺"},
                                {"name": "书写", "score": 4, "comment": "工整"}],
                 "comment": "总评", "extra_issues": [
                     {"type": "错别字", "origin": "形影不高", "replace": "形影不离", "message": "形近字"},
                     {"type": "病句", "origin": "", "replace": "x"}]}
        review = build_essay_review(reply, full, dims, "fake-vl")
        self.assertEqual(review["dimensions"][0]["score"], 20)  # 截断到满分
        self.assertEqual(review["dimensions"][2]["score"], 11.5)
        self.assertEqual(review["total"], 43.5)  # 程序求和，不信模型
        self.assertEqual(review["level"], "优")  # 43.5/50 = 87%，等级由程序按比例给出
        self.assertEqual(len(review["extra_issues"]), 1)

    def test_custom_full_score_rescales_and_low_grade_uses_levels(self):
        full, dims = essay_rubric(resolve_profile("chinese", "g5", "essay"), 40)
        self.assertEqual(full, 40)
        self.assertEqual(sum(d["max"] for d in dims), 40)
        full, dims = essay_rubric(resolve_profile("chinese", "g2", "essay"))
        self.assertIsNone(full)
        review = build_essay_review({"level": "良", "dimensions": []}, full, dims, "m")
        self.assertIsNone(review["total"])
        self.assertEqual(review["level"], "良")

    def test_essay_review_attached_and_failure_recorded(self):
        profile = resolve_profile("chinese", "g7", "essay")
        ok = LLMReviewer(FakeClient([{"dimensions": [], "comment": "好"}])).review(
            result_with([]), profile, self.image_path, essay_full_score=60)
        self.assertEqual(ok["essay_review"]["status"], "done")
        self.assertEqual(ok["essay_review"]["full_score"], 60)
        bad = LLMReviewer(FakeClient([RuntimeError("HTTP 401")])).review(
            result_with([]), profile, self.image_path)
        self.assertEqual(bad["essay_review"]["status"], "failed")


class BatchServiceGuardTests(unittest.TestCase):
    def test_reviewer_exception_does_not_fail_page(self):
        class Boom:
            def review(self, *args, **kwargs):
                raise RuntimeError("boom")

        with tempfile.TemporaryDirectory() as tmp:
            service = BatchService(Path(tmp), secondary_reviewer=Boom())
            out = service._secondary_review({"pages": []}, resolve_profile("math", "g7"),
                                            {"image_path": None}, None)
            self.assertIn("boom", out["llm_summary"]["error"])
            json.dumps(out)

    def test_essay_full_score_persisted_only_for_essay(self):
        buf = io.BytesIO()
        Image.new("RGB", (600, 800), "white").save(buf, format="PNG")
        with tempfile.TemporaryDirectory() as tmp:
            service = BatchService(Path(tmp))
            essay = service.create_batch("e", [("a.png", buf.getvalue())], subject="chinese",
                                         grade="g7", task_type="essay", essay_full_score=60)
            general = service.create_batch("g", [("a.png", buf.getvalue())], subject="math",
                                           grade="g7", essay_full_score=60)
            self.assertEqual(service.get_batch(essay)["essay_full_score"], 60)
            self.assertIsNone(service.get_batch(general)["essay_full_score"])
            with self.assertRaises(ValueError):
                service.create_batch("x", [("a.png", buf.getvalue())], subject="chinese",
                                     grade="g7", task_type="essay", essay_full_score=0)


if __name__ == "__main__":
    unittest.main()
