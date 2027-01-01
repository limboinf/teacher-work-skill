import copy
import tempfile
import unittest
from pathlib import Path

from app.batch_service import BatchService


def sample_result():
    page = {"image_name": "卷面.png", "width": 1080, "height": 1440,
            "questions": [{"index": "1", "answers": [{"is_correct": False, "teacher_comment": "原有批语"},
                                                       {"is_correct": None}]}]}
    return {"status": "DONE", "error": None, "pages": [page, copy.deepcopy(page)]}


def stroke():
    return {"id": "stroke-1", "type": "path", "d": "M 10 20 Q 30 40 50 60 L 60 65 Z",
            "fill": "#b32628", "stroke": "none", "stroke_width": 0}


class CanvasPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.service = BatchService(Path(self.temp.name))
        self.batch_id = self.service.import_results("卷面编辑", [("卷面.png", sample_result())])
        self.page_id = self.service.get_batch(self.batch_id)["pages"][0]["id"]

    def result(self):
        return self.service.get_result(self.page_id)

    def save(self, annotations=None, verdicts=None, revision=0, event="save-1", page_index=0):
        return self.service.save_canvas(self.page_id, page_index, revision,
                                        [stroke()] if annotations is None else annotations,
                                        [] if verdicts is None else verdicts, event)

    def test_canvas_and_verdict_commit_together_and_survive_restart(self):
        self.assertEqual(self.save(verdicts=[{"question_index": 0, "answer_index": 0, "is_correct": True}]), 1)
        restored = BatchService(Path(self.temp.name)).get_result(self.page_id)
        self.assertEqual(restored["pages"][0]["teacher_annotations"], [stroke()])
        self.assertNotIn("teacher_annotations", restored["pages"][1])
        answer = restored["pages"][0]["questions"][0]["answers"][0]
        self.assertIs(answer["is_correct"], True)
        self.assertIs(answer["ai_is_correct"], False)
        self.assertTrue(answer["reviewed"])
        self.assertEqual(answer["teacher_comment"], "原有批语")
        self.assertEqual(restored["stats"], {"questions": 2, "answers": 4, "correct": 1, "wrong": 1, "partial": 0, "unknown": 2})
        self.assertEqual(self.service.combined_result(self.batch_id)["pages"][0]["teacher_annotations"], [stroke()])

    def test_mark_placement_persists_without_touching_verdicts(self):
        before = self.result()["stats"]
        mark = {"question_index": 0, "answer_index": 1, "dx": 12.5, "dy": -8, "hidden": True}
        self.service.save_canvas(self.page_id, 0, 0, [], [], "mark-1", [mark])
        answer = self.result()["pages"][0]["questions"][0]["answers"][1]
        self.assertEqual(answer["mark"], {"dx": 12.5, "dy": -8, "hidden": True})
        self.assertEqual(self.result()["stats"], before)
        with self.assertRaises(ValueError):
            self.service.save_canvas(self.page_id, 0, 1, [], [], "mark-2", [{**mark, "dx": 1e9}])

    def test_freehand_does_not_change_verdicts_and_erasure_persists(self):
        before = self.result()["stats"]
        self.save()
        self.assertEqual(self.result()["stats"], before)
        self.save(annotations=[], revision=1, event="erase")
        self.assertEqual(self.result()["pages"][0]["teacher_annotations"], [])

    def test_replayed_save_is_idempotent_and_old_draft_cannot_clobber_review(self):
        self.save()
        self.assertEqual(self.save(), 1)
        self.service.save_review(self.page_id, 0, 0, 0, True, "新批语")
        before = self.result()
        with self.assertRaisesRegex(ValueError, "新的复核"):
            self.save(annotations=[], revision=1, event="stale")
        self.assertEqual(self.result(), before)
        self.assertEqual(before["revision"], 2)

    def test_invalid_verdict_rolls_back_entire_edit(self):
        before = self.result()
        with self.assertRaisesRegex(ValueError, "题目位置"):
            self.save(verdicts=[{"question_index": 0, "answer_index": 0, "is_correct": True},
                                {"question_index": 0, "answer_index": 999, "is_correct": False}])
        self.assertEqual(self.result(), before)

    def test_annotation_whitelist_rejects_active_content_and_invalid_geometry(self):
        invalid = [
            {**stroke(), "fill": "url(https://example.invalid/track)"},
            {**stroke(), "d": 'M 0 0 <script>alert(1)</script>'},
            {**stroke(), "d": "M 1e309 0 L 1 1"},
            {**stroke(), "stroke_width": float("nan")},
            {"id": "external", "type": "image", "src": "https://example.invalid"},
            {"id": "text", "type": "text", "text": "批语", "x": 10, "y": 20,
             "color": "#b32628", "font_size": 99999},
        ]
        before = self.result()
        for item in invalid:
            with self.subTest(item=item):
                with self.assertRaises(ValueError):
                    self.save(annotations=[item])
                self.assertEqual(self.result(), before)

    def test_text_and_unknown_verdict_are_preserved(self):
        text = {"id": "comment-1", "type": "text", "x": 80, "y": 90,
                "text": "注意退位\n</script>", "color": "#B32628", "font_size": 32}
        self.save(annotations=[text], verdicts=[{"question_index": 0, "answer_index": 0, "is_correct": None}])
        saved = self.result()
        self.assertEqual(saved["pages"][0]["teacher_annotations"][0]["text"], text["text"])
        self.assertEqual(saved["pages"][0]["teacher_annotations"][0]["color"], "#b32628")
        self.assertEqual(saved["stats"]["unknown"], 3)

    def test_confirm_only_marks_reviewed_without_changing_verdict_or_stats(self):
        before = self.result()
        self.save(verdicts=[{"question_index": 0, "answer_index": 0, "confirm": True},
                            {"question_index": 0, "answer_index": 1, "confirm": True}])
        after = self.result()
        self.assertEqual(after["stats"], before["stats"])
        answers = after["pages"][0]["questions"][0]["answers"]
        self.assertEqual([a["is_correct"] for a in answers], [False, None])
        self.assertTrue(all(a["reviewed"] for a in answers))
        self.assertNotIn("ai_is_correct", answers[0])
        self.assertEqual(answers[0]["teacher_comment"], "原有批语")

    def test_comment_can_be_written_alone_or_with_a_verdict(self):
        self.save(verdicts=[{"question_index": 0, "answer_index": 0, "teacher_comment": "  计算再细心些  "},
                            {"question_index": 0, "answer_index": 1, "is_correct": True,
                             "teacher_comment": "有进步", "confirm": True}])
        answers = self.result()["pages"][0]["questions"][0]["answers"]
        self.assertEqual((answers[0]["teacher_comment"], answers[0]["is_correct"], answers[0].get("reviewed")),
                         ("计算再细心些", False, None))
        self.assertEqual((answers[1]["teacher_comment"], answers[1]["is_correct"], answers[1]["reviewed"]),
                         ("有进步", True, True))
        self.assertFalse(answers[1]["needs_review"])
        self.save(verdicts=[{"question_index": 0, "answer_index": 0, "teacher_comment": ""}], revision=1, event="clear")
        self.assertEqual(self.result()["pages"][0]["questions"][0]["answers"][0]["teacher_comment"], "")

    def test_empty_or_invalid_review_actions_are_rejected(self):
        before = self.result()
        for change in ({"question_index": 0, "answer_index": 0},
                       {"question_index": 0, "answer_index": 0, "is_correct": "yes", "confirm": True},
                       {"question_index": 0, "answer_index": 0, "confirm": 1},
                       {"question_index": 0, "answer_index": 0, "teacher_comment": "长" * 501},
                       {"question_index": 0, "answer_index": 0, "teacher_comment": 5}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.save(verdicts=[change])
            self.assertEqual(self.result(), before)


if __name__ == "__main__":
    unittest.main()
