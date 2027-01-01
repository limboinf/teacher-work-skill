import copy
import json
import unittest

from app.learning_report import build_learning_report, learning_report_html, learning_report_markdown
from app.rich_text import markdown_html


def answer(value, **fields):
    return {"is_correct": value, "handwriting": "2", **fields}


def result(questions):
    return {"pages": [{"image_name": "重复.jpg", "questions": questions}],
            "stats": {"correct": 999, "wrong": 999}}


class LearningReportTests(unittest.TestCase):
    def test_multiple_answers_count_once_per_question_with_wrong_priority(self):
        source = result([{"index": "1", "knowledge_points": ["加法", "加法"],
                          "answers": [answer(True), answer(False), answer(None)]},
                         {"index": "2", "knowledge_points": ["加法"], "answers": [answer(True)]}])
        source["pages"].append(copy.deepcopy(source["pages"][0]))
        report = build_learning_report(source)
        self.assertEqual(report["totals"], {"pages": 2, "questions": 4, "answers": 8,
                                            "correct": 4, "wrong": 2, "partial": 0, "unknown": 2, "reviewed": 0})
        self.assertEqual(report["accuracy"], 4 / 6)
        point = report["knowledge_points"][0]
        self.assertEqual((point["questions"], point["correct"], point["wrong"], point["unknown"]), (4, 2, 2, 0))
        self.assertEqual(point["references"], ["第1页·第1题", "第1页·第2题", "第2页·第1题", "第2页·第2题"])
        self.assertEqual(report["wrong_answers"][1]["reference"], "第2页·第1题·作答2")
        json.dumps(report, ensure_ascii=False)

    def test_missing_labels_are_not_invented(self):
        report = build_learning_report(result([{"answers": [answer(False)]}]))
        self.assertEqual(report["knowledge_points"], [])
        self.assertEqual(report["untagged_questions"], ["第1页·第1题"])
        self.assertIn("补充知识点标签", report["recommendations"][0])
        self.assertIn("第1页·第1题", report["recommendations"][0])

    def test_wrong_points_sort_first_and_recommendations_group_questions(self):
        source = result([
            {"knowledge_points": ["全对"], "answers": [answer(True)]},
            {"knowledge_points": ["未判定"], "answers": [answer(None)]},
            {"knowledge_points": ["错点甲", "错点乙"], "answers": [answer(False), answer(False)]},
            {"knowledge_points": ["错点甲"], "answers": [answer(False)]},
            {"knowledge_points": ["错点丙"], "answers": [answer(False)]},
        ])
        report = build_learning_report(source)
        self.assertEqual([point["name"] for point in report["knowledge_points"]],
                         ["错点甲", "错点乙", "错点丙", "未判定", "全对"])
        self.assertIn("先复核未判定", report["recommendations"][0])
        advice = [item for item in report["recommendations"] if "「错点甲」" in item]
        self.assertEqual(len(advice), 1)
        self.assertEqual(advice[0].count("第1页·第3题"), 1)
        self.assertIn("第1页·第4题", advice[0])
        self.assertNotIn("作答", advice[0])
        markdown = learning_report_markdown(report)
        self.assertLess(markdown.index("## 讲评与订正建议"), markdown.index("## 知识点本次表现"))
        self.assertIn("- 错点甲：", markdown)
        self.assertNotIn("### 错点甲", markdown)
        self.assertIn("图片进度", markdown)

    def test_unjudged_or_empty_question_is_unknown_at_knowledge_point_level(self):
        report = build_learning_report(result([
            {"knowledge_points": ["等式"], "answers": [answer(True), answer(None)]},
            {"knowledge_points": ["等式"], "answers": []},
        ]))
        point = report["knowledge_points"][0]
        self.assertEqual((point["questions"], point["correct"], point["wrong"], point["unknown"]), (2, 0, 0, 2))
        self.assertEqual(report["accuracy"], 1)
        self.assertEqual(report["totals"]["answers"], 2)

    def test_unknown_empty_and_failed_pages_are_distinct(self):
        source = result([{"answers": [answer(None), answer("false")]}, {"answers": []}])
        source["pages"].append({"image_name": "失败.jpg", "error": {"code": "FAIL"},
                                "questions": [{"answers": [answer(True)]}]})
        report = build_learning_report(source)
        self.assertEqual(report["totals"]["questions"], 2)
        self.assertEqual(report["totals"]["unknown"], 2)
        self.assertIsNone(report["accuracy"])
        self.assertEqual(report["coverage"]["done"], 1)
        self.assertEqual(report["coverage"]["failed"], 1)
        self.assertEqual(report["review"]["empty_questions"], ["第1页·第2题"])
        empty = build_learning_report(None)
        self.assertIsNone(empty["accuracy"])
        self.assertEqual(empty["coverage"]["total"], 0)
        failed = build_learning_report({"status": "FAIL", "error": "bad", "pages": []})
        self.assertEqual(failed["coverage"]["failed"], 1)
        self.assertEqual(failed["coverage"]["done"], 0)

    def test_batch_incomplete_status_is_not_counted_as_done(self):
        report = build_learning_report(result([]), {"total": 3, "done": 3, "failed": 0,
                                                     "pages": [{"name": "a", "status": "done"},
                                                               {"name": "b", "status": "failed"},
                                                               {"name": "c", "status": "running"}]})
        self.assertEqual({k: report["coverage"][k] for k in ("total", "done", "failed", "pending")},
                         {"total": 3, "done": 1, "failed": 1, "pending": 1})

    def test_teacher_revision_updates_facts_and_retains_comment(self):
        source = result([{"knowledge_points": ["等式"], "answers": [answer(False)]}])
        original = copy.deepcopy(source)
        build_learning_report(source)
        self.assertEqual(source, original)
        source["pages"][0]["questions"][0]["answers"][0].update(
            is_correct=True, ai_is_correct=False, reviewed=True, teacher_comment="解法成立")
        report = build_learning_report(source)
        self.assertEqual(report["accuracy"], 1)
        self.assertEqual(report["wrong_answers"], [])
        self.assertEqual(report["totals"]["reviewed"], 1)
        self.assertEqual(report["knowledge_points"][0]["correct"], 1)
        self.assertEqual(report["teacher_comments"][0]["teacher_comment"], "解法成立")

    def test_markdown_export_protects_structure_and_preserves_math(self):
        source = result([{"title": "# 伪造标题\n\n![偷图](https://bad.example/pixel)\n<script>alert(1)</script>",
                          "knowledge_points": ["# 假标签"],
                          "answers": [answer(False, analysis=r"解：\(x=\frac{1}{2}\)" + "\n" + r"\[x < y\]",
                                             teacher_comment="## 假标题\n[链接](https://bad.example)")]}])
        report = build_learning_report(source)
        md = learning_report_markdown(report)
        rendered = markdown_html(md, normalize=False)
        self.assertNotIn("<h1>伪造标题", rendered)
        self.assertNotIn("<h2>假标题", rendered)
        self.assertNotIn("<img", rendered)
        self.assertNotIn('<a href="https://bad.example', rendered)
        self.assertNotIn("<script>alert(1)</script>", rendered)
        self.assertIn('class="math-source"', rendered)
        self.assertIn(r"x=\frac{1}{2}", rendered)
        self.assertIn('data-display="true"', rendered)
        html = learning_report_html(report, "<注入>")
        self.assertIn("<title>&lt;注入&gt;</title>", html)
        self.assertIn("data:font/woff2;base64,", html)
        self.assertNotIn("url(fonts/", html)
        self.assertNotIn("<script src=", html)
        self.assertIn("trust: false", html)
        for section in ("本次概况", "知识点本次表现", "错题证据和来源", "老师批语汇总", "复核与未完成状态", "仅反映本次作业"):
            self.assertIn(section, md)

    def test_export_preserves_plain_parentheses_brackets_and_empty_answer_slots(self):
        source = result([{"title": "(1) 1, 2, 4, 7, ( ), 16。[注意]", "answers": [answer(False)]}])
        html = learning_report_html(build_learning_report(source))
        body = html.split("<main>", 1)[1].split("</main>", 1)[0]
        self.assertIn("(1) 1, 2, 4, 7, ( ), 16。[注意]", body)
        self.assertNotIn('class="math-source"', body)


if __name__ == "__main__":
    unittest.main()
