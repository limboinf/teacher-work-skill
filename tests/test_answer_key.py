"""标准答案批改：规则引擎、模板版本、匹配、归组、判分运行、影响预览、并发保护与批量重判。"""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app.answer_key import AnswerKeyService
from app.answer_matching import match_paper, printed_path
from app.batch_service import BatchService
from app import grading_rules as rules
from app.paper_templates import TemplateStore, parse_answer_text, template_from_results


def png():
    import io
    out = io.BytesIO()
    Image.new("RGB", (40, 60), "white").save(out, "PNG")
    return out.getvalue()


def answer(handwriting, is_correct=None, **extra):
    return {"handwriting": handwriting, "is_correct": is_correct, "right_answer": "", "analysis": "", "box": [], **extra}


class RuleTests(unittest.TestCase):
    def test_numeric_unit_and_form_rules(self):
        rule = {"type": "numeric", "canonical_value": "0.5", "canonical_unit": "m", "unit_required": True,
                "allowed_unit_factors": {"m": "1", "cm": "0.01"}, "accepted_answers": ["0.5 m", "50 cm"]}
        self.assertEqual(rules.evaluate(rule, "50 cm").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(rule, "0.5 m").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(rule, "0.5").status, rules.WRONG)          # 没写单位
        self.assertEqual(rules.evaluate(rule, "0.5 cm").status, rules.WRONG)       # 数值换算后不对
        self.assertEqual(rules.evaluate(rule, "0.5 km").status, rules.PENDING)     # 未列出的单位 → 复核
        self.assertEqual(rules.validate_rule(rule), [])

    def test_numeric_forms(self):
        base = {"type": "numeric", "canonical_value": "0.5"}
        self.assertEqual(rules.evaluate(base, "1/2").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(base, "\\frac{1}{2}").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(base, "0.5").status, rules.CORRECT)
        self.assertEqual(rules.evaluate({**base, "required_form": "fraction"}, "0.5").status, rules.WRONG)
        self.assertEqual(rules.evaluate({**base, "required_form": "decimal"}, "1/2").status, rules.WRONG)
        self.assertEqual(rules.evaluate({**base, "required_form": "simplest_fraction"}, "2/4").status, rules.WRONG)
        self.assertEqual(rules.evaluate({**base, "required_form": "simplest_fraction"}, "1/2").status, rules.CORRECT)
        self.assertEqual(rules.evaluate({**base, "required_form": "integer"}, "1.0").status, rules.WRONG)
        # 任意表达式不处理
        self.assertEqual(rules.evaluate(base, "1/2+0").status, rules.PENDING)
        self.assertEqual(rules.evaluate(base, "x=0.5").status, rules.PENDING)

    def test_choice_boolean_text_rules(self):
        single = {"type": "single_choice", "accepted_answers": ["B"]}
        self.assertEqual(rules.evaluate(single, "B").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(single, "b").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(single, "BD").status, rules.PENDING)      # 多勾 → 复核
        multi = {"type": "multiple_choice", "accepted_answers": ["AC"]}
        self.assertEqual(rules.evaluate(multi, "CA").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(multi, "A").status, rules.WRONG)          # 漏选不给部分分
        self.assertEqual(rules.evaluate(multi, "ACD").status, rules.WRONG)
        self.assertEqual(rules.evaluate(multi, "A(C)").status, rules.PENDING)
        judge = {"type": "boolean", "accepted_answers": ["对"]}
        self.assertEqual(rules.evaluate(judge, "√").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(judge, "错").status, rules.WRONG)
        text = {"type": "text_set", "accepted_answers": ["because of"], "ignore_case": True, "ignore_space": True}
        self.assertEqual(rules.evaluate(text, "Because  of").status, rules.CORRECT)
        self.assertEqual(rules.evaluate(text, "because").status, rules.WRONG)
        # 关键词命中不判对（需要完整命中）
        self.assertEqual(rules.evaluate({"type": "text_set", "accepted_answers": ["缺氧"]}, "不是因为缺氧").status, rules.WRONG)
        rubric = {"type": "rubric", "accepted_answers": ["自由发挥"]}
        self.assertEqual(rules.evaluate(rubric, "anything").status, rules.PENDING)
        self.assertEqual(rules.evaluate(single, "").status, rules.UNGRADED)

    def test_scores_and_unscored(self):
        rule = {"type": "single_choice", "accepted_answers": ["B"], "scoring_mode": "scored", "max_score": "2"}
        self.assertEqual(rules.evaluate(rule, "B").as_dict()["score"], "2")
        self.assertEqual(rules.evaluate(rule, "C").as_dict()["score"], "0")
        unscored = {"type": "single_choice", "accepted_answers": ["B"], "scoring_mode": "unscored"}
        self.assertIsNone(rules.evaluate(unscored, "B").score)
        self.assertIsNone(rules.evaluate(unscored, "B").max_score)
        self.assertEqual(rules.validate_rule({"type": "single_choice", "accepted_answers": ["B"], "max_score": "-1"}),
                         ["计分题的 max_score 必须是非负数"])
        self.assertTrue(rules.validate_rule({"type": "single_choice", "accepted_answers": ["Z"]}))
        self.assertTrue(rules.validate_rule({"type": "numeric", "canonical_value": "1", "accepted_answers": ["2"]}))


class TemplateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = TemplateStore(Path(self.tmp.name) / "t.sqlite3")

    def tearDown(self):
        self.tmp.cleanup()

    def test_template_from_recognized_answer_sheet(self):
        # 拍照上传的标准答案卷：识别结果里每题的手写内容成为认可答案，没识别到手写的题不进模板
        results = [{"pages": [{"questions": [
            {"index": "4", "type": "选择题", "title": "4. 下列等式中是一元一次方程的是（ ）。",
             "answers": [answer("B"), answer("", is_correct=None)]},
            {"index": "5", "type": "计算题", "title": "5. 计算 $\\frac{1}{2}$",
             "answers": [answer("0.5")]},
            {"index": "6", "type": "解答题", "title": "6. 解方程", "answers": []},
        ]}]}]
        paper = {"paper_id": "pp1", "name": "第三单元", "edition": "A"}
        doc = template_from_results(paper, results)
        self.assertEqual(doc["name"], "第三单元")
        self.assertEqual([q["display_path"] for q in doc["questions"]], [["4"], ["5"]])
        self.assertEqual(doc["questions"][0]["question_summary"], "4. 下列等式中是一元一次方程的是（ ）。")
        self.assertEqual(doc["questions"][0]["slots"][0]["accepted_answers"], ["B"])
        self.assertEqual(doc["questions"][0]["slots"][0]["rule"]["type"], "single_choice")
        self.assertEqual(doc["questions"][1]["slots"][0]["rule"]["type"], "numeric")
        with self.assertRaises(ValueError):
            template_from_results(paper, [{"pages": [{"questions": [{"title": "1. 空", "answers": [answer("")]}]}]}])

    def test_parse_answer_text_and_guess_rules(self):
        slots = parse_answer_text("3 B\n(4) 0.5 m\n二、3 对\n1(1) 相等\n7 ACD\n\n# 注释")
        self.assertEqual([s["display_path"] for s in slots], [["3"], ["4"], ["二", "3"], ["1", "1"], ["7"]])
        self.assertEqual([s["rule"]["type"] for s in slots], ["single_choice", "numeric", "boolean", "text_set", "multiple_choice"])
        self.assertEqual(slots[1]["rule"]["unit_required"], True)

    def test_draft_confirm_is_immutable_and_revalidates(self):
        paper = self.store.create_paper(name="第三单元", edition="A")
        self.store.create_draft(paper["paper_id"], {"questions": [
            {"display_path": ["3"], "question_summary": "选", "slots": [{"accepted_answers": ["B"], "rule": {"type": "single_choice"}}]}]})
        confirmed = self.store.confirm(paper["paper_id"], confirmed_by="u1")
        self.assertEqual(confirmed["state"], "confirmed")
        self.assertIsNotNone(confirmed["confirmed_at"])
        # 草稿可反复覆盖；确认产生新版本，旧版本不变
        self.store.create_draft(paper["paper_id"], {"questions": [
            {"display_path": ["3"], "question_summary": "选", "slots": [{"accepted_answers": ["C"], "rule": {"type": "single_choice"}}]}]})
        draft = self.store.list_versions(paper["paper_id"])[-1]
        self.assertEqual(draft["state"], "draft")
        v2 = self.store.confirm(paper["paper_id"])
        self.assertNotEqual(v2["paper_version_id"], confirmed["paper_version_id"])
        self.assertEqual(self.store.get_version(confirmed["paper_version_id"])["template"]["questions"][0]["slots"][0]["accepted_answers"], ["B"])
        # 认可答案与规则不一致的草稿不能确认
        self.store.create_draft(paper["paper_id"], {"questions": [
            {"display_path": ["3"], "question_summary": "选", "slots": [{"accepted_answers": ["Z"], "rule": {"type": "single_choice"}}]}]})
        with self.assertRaisesRegex(ValueError, "不被规则接受"):
            self.store.confirm(paper["paper_id"])
        self.assertEqual(self.store.latest_confirmed(paper["paper_id"])["paper_version_id"], v2["paper_version_id"])


class MatchingTests(unittest.TestCase):
    def test_printed_path(self):
        self.assertEqual(printed_path("4. 下列等式中是一元一次方程的是（ ）。"), ["4"])
        self.assertEqual(printed_path("(1) 某数的4倍是12；"), ["1"])
        self.assertEqual(printed_path("二、3. 计算 $\\frac{1}{2}$"), ["二", "3"])
        self.assertEqual(printed_path("表示____关系的式子叫做等式"), [])
        self.assertEqual(printed_path("1, 2, 4, 7, ( ), 16。"), [])

    def test_duplicate_numbers_go_to_review_not_shifted(self):
        template = {"questions": [
            {"question_id": "a", "display_path": ["3"], "question_summary": "计算下列各题", "expected_slots": 1, "slots": [{"slot_id": "x"}]},
            {"question_id": "b", "display_path": ["3"], "question_summary": "计算下列各题", "expected_slots": 1, "slots": [{"slot_id": "y"}]},
        ]}
        result = {"pages": [{"questions": [{"title": "3. 计算下列各题", "answers": [answer("1")]}]}]}
        statuses = [m.status for m in match_paper(template, result)["questions"]]
        self.assertEqual(statuses, ["matched", "needs_review"])
        self.assertEqual(match_paper(template, result)["questions"][1].reason, "MATCH_AMBIGUOUS")

    def test_different_edition_title_mismatch_needs_review(self):
        template = {"questions": [{"question_id": "a", "display_path": ["4"], "question_summary": "下列等式中是一元一次方程的是", "expected_slots": 1, "slots": [{"slot_id": "s"}]}]}
        result = {"pages": [{"questions": [{"title": "4. 下列计算正确的是（ ）", "answers": [answer("A")]}]}]}
        m = match_paper(template, result)["questions"][0]
        self.assertEqual((m.status, m.reason), ("needs_review", "TITLE_MISMATCH"))

    def test_no_summary_matches_by_printed_path_only(self):
        # 粘贴答案生成的草稿默认没有题干：只按题号对题，不能因为相似度为 0 全部进复核
        template = {"questions": [{"question_id": "a", "display_path": ["4"], "question_summary": "", "expected_slots": 1, "slots": [{"slot_id": "s"}]}]}
        result = {"pages": [{"questions": [{"title": "4. 下列等式中是一元一次方程的是（ ）", "answers": [answer("B")]}]}]}
        m = match_paper(template, result)["questions"][0]
        self.assertEqual(m.status, "matched")

    def test_slot_count_mismatch_and_missing(self):
        template = {"questions": [{"question_id": "a", "display_path": ["3"], "question_summary": "使方程左右两边相等的____叫做方程的解", "expected_slots": 2, "slots": [{"slot_id": "s"}, {"slot_id": "t"}]}]}
        one = {"pages": [{"questions": [{"title": "3. 使方程左右两边相等的____叫做方程的解", "answers": [answer("未知数")]}]}]}
        m = match_paper(template, one)["questions"][0]
        self.assertEqual((m.status, m.reason), ("needs_review", "SLOT_COUNT_MISMATCH"))
        two = {"pages": [{"questions": [{"title": "3. 使方程左右两边相等的____叫做方程的解", "answers": [answer("未知数"), answer("值")]}]}]}
        m = match_paper(template, two)["questions"][0]
        self.assertEqual(m.slot_bindings, {"s": (0, 0), "t": (0, 1)})


class AnswerKeyFlowTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = BatchService(Path(self.tmp.name))
        self.keys = AnswerKeyService(self.service)
        self.templates = TemplateStore(self.service.db_path)
        with patch.object(self.service, "enqueue", return_value=False):
            self.batch = self.service.create_batch("第三单元测试", [("张三-1.png", png()), ("张三-2.png", png()), ("李四-1.png", png())], subject="math", grade="g7")
        self.pages = self.service.get_batch(self.batch)["pages"]
        self.paper = self.templates.create_paper(name="第三单元测试", edition="A")

    def tearDown(self):
        self.tmp.cleanup()

    def _seed(self, page, questions):
        """直接写入一页云端结果（questions: [(title, [(handwriting, is_correct, reviewed?)...])]）。"""
        result = {"status": "DONE", "revision": 0, "stats": {}, "pages": [{"image_name": page["name"], "width": 40, "height": 60, "questions": [
            {"index": str(i + 1), "type": "题", "title": t, "knowledge_points": [], "answers": [
                {"handwriting": h, "is_correct": c, "right_answer": "", "analysis": "", "box": [], "reviewed": r,
                 **({"ai_is_correct": c, "is_correct": None} if r and c is None else {})} for (h, c, r) in ans]}
            for i, (t, ans) in enumerate(questions)]}]}
        with self.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE id=?", (json.dumps(result), page["id"]))

    def _template(self, questions):
        self.templates.create_draft(self.paper["paper_id"], {"questions": questions})
        return self.templates.confirm(self.paper["paper_id"])["paper_version_id"]

    def test_grouping_suggestions_and_duplicate_names_do_not_merge(self):
        groups = self.keys.suggest_groups(self.batch)
        self.assertEqual([(g["label"], len(g["page_ids"])) for g in groups], [("张三", 2), ("李四", 1)])
        subs = self.keys.group_submissions(self.batch, groups)
        self.assertEqual([s["label"] for s in subs], ["张三", "李四"])
        listed = self.keys.list_submissions(self.batch)
        self.assertEqual([p["submission_page"] for s in listed for p in s["pages"]], [1, 2, 1])
        # 一页出现在两份答卷里会被拒绝
        with self.assertRaisesRegex(ValueError, "多份答卷"):
            self.keys.group_submissions(self.batch, [{"label": "a", "page_ids": [self.pages[0]["id"], self.pages[1]["id"]]},
                                                     {"label": "b", "page_ids": [self.pages[1]["id"]]}])

    def test_preview_publish_teacher_override_and_version_protection(self):
        tpl = [
            {"display_path": ["4"], "question_summary": "下列等式中是一元一次方程的是", "slots": [{"accepted_answers": ["B"], "rule": {"type": "single_choice"}}]},
            {"display_path": ["5"], "question_summary": "若x=1是方程2x+a=6的解则a的值是", "slots": [{"accepted_answers": ["D"], "rule": {"type": "single_choice"}}]},
        ]
        version = self._template(tpl)
        # 张三第 1 页：第 4 题选 B（对），第 5 题选 A（云端判对，但教师答案是 D → 规则判错）
        self._seed(self.pages[0], [("4. 下列等式中是一元一次方程的是（ ）。", [("B", True, False)]),
                                   ("5. 若$x=1$是关于$x$的方程$2x+a=6$的解，则$a$的值是（ ）。", [("A", True, False)])])
        self._seed(self.pages[2], [("4. 下列等式中是一元一次方程的是（ ）。", [("B", True, True)]),   # 老师已复核
                                   ("5. 若$x=1$是关于$x$的方程$2x+a=6$的解，则$a$的值是（ ）。", [("D", True, False)])])
        self.keys.group_submissions(self.batch, self.keys.suggest_groups(self.batch))
        self.keys.bind_template(self.batch, version)

        preview = self.keys.preview(self.batch)
        by_label = {(i["label"], tuple(i["display_path"])): i for i in preview["snapshot"]["items"]}
        zs5 = by_label[("张三", ("5",))]["slots"][0]
        self.assertEqual(zs5["rule_result"]["status"], "wrong")
        self.assertEqual(zs5["cloud_result"]["status"], "correct")       # 云端结论保留为诊断
        lf4 = by_label[("李四", ("4",))]["slots"][0]
        self.assertTrue(lf4["teacher_override"])
        self.assertEqual(preview["impact"]["counts"], {"correct": 3, "wrong": 1, "pending_review": 0, "ungraded": 0})
        self.assertTrue(preview["impact"]["complete"])

        # 预览后老师保存了新的复核 → 发布被拒绝（过期快照）
        self.service.save_canvas(self.pages[0]["id"], 0, 0, [], [{"question_index": 0, "answer_index": 0, "is_correct": True, "confirm": True}], "evt-1", [])
        with self.assertRaisesRegex(ValueError, "输入已变化"):
            self.keys.publish(self.batch, preview["grading_run_id"])
        # 重新预览 → 发布
        preview = self.keys.preview(self.batch)
        out = self.keys.publish(self.batch, preview["grading_run_id"])
        self.assertEqual(out["status"], "published")
        # 重复发布同一运行：幂等，不报错、不新建
        self.assertEqual(self.keys.publish(self.batch, preview["grading_run_id"])["unchanged"], True)
        result = self.service.get_result(self.pages[0]["id"])
        a5 = result["pages"][0]["questions"][1]["answers"][0]
        self.assertEqual((a5["grading_status"], a5["decision_source"], a5["is_correct"], a5["grading_run_id"]), ("wrong", "rule", False, preview["grading_run_id"]))
        self.assertEqual(result["schema_version"], 2)
        # 李四第 4 题老师已复核为对：规则结果记录在案，但判定来源是老师
        result = self.service.get_result(self.pages[2]["id"])
        a4 = result["pages"][0]["questions"][0]["answers"][0]
        self.assertEqual((a4["decision_source"], a4["is_correct"]), ("teacher", True))
        self.assertEqual(a4["rule_result"]["status"], "correct")

    def test_ambiguous_items_stay_pending_and_block_total(self):
        tpl = [{"display_path": ["3"], "question_summary": "计算下列各题", "slots": [{"accepted_answers": ["8"], "rule": {"type": "numeric", "canonical_value": "8"}}]},
               {"display_path": ["3"], "question_summary": "计算下列各题", "slots": [{"accepted_answers": ["9"], "rule": {"type": "numeric", "canonical_value": "9"}}]}]
        version = self._template(tpl)
        self._seed(self.pages[2], [("3. 计算下列各题", [("8", True, False)])])
        self.keys.group_submissions(self.batch, [{"label": "李四", "page_ids": [self.pages[2]["id"]]}])
        self.keys.bind_template(self.batch, version)
        preview = self.keys.preview(self.batch)
        statuses = [i["match_status"] for i in preview["snapshot"]["items"]]
        self.assertEqual(statuses, ["matched", "needs_review"])
        self.assertFalse(preview["impact"]["complete"])
        self.keys.publish(self.batch, preview["grading_run_id"])
        result = self.service.get_result(self.pages[2]["id"])
        self.assertEqual(result["pages"][0]["questions"][0]["answers"][0]["grading_status"], "correct")

    def test_regrade_preview_shows_impact_and_keeps_overrides(self):
        tpl = [{"display_path": ["4"], "question_summary": "下列等式中是一元一次方程的是", "slots": [{"accepted_answers": ["B"], "rule": {"type": "single_choice"}}]}]
        v1 = self._template(tpl)
        self._seed(self.pages[0], [("4. 下列等式中是一元一次方程的是（ ）。", [("A", False, False)])])
        self._seed(self.pages[2], [("4. 下列等式中是一元一次方程的是（ ）。", [("A", False, True)])])   # 老师确认过「错」
        self.keys.group_submissions(self.batch, self.keys.suggest_groups(self.batch))
        self.keys.bind_template(self.batch, v1)
        self.keys.publish(self.batch, self.keys.preview(self.batch)["grading_run_id"])
        # 老师修改认可答案：B → A，形成新版本；预览显示两人都会变，但李四的人工判定保留
        self.templates.create_draft(self.paper["paper_id"], {"questions": [{"display_path": ["4"], "question_summary": "下列等式中是一元一次方程的是", "slots": [{"accepted_answers": ["A"], "rule": {"type": "single_choice"}}]}]})
        v2 = self.templates.confirm(self.paper["paper_id"])
        preview = self.keys.preview(self.batch, paper_version_id=v2["paper_version_id"])
        self.assertEqual(preview["impact"]["counts"]["correct"], 2)
        self.assertEqual(preview["impact"]["teacher_overrides"], 1)
        self.keys.publish(self.batch, preview["grading_run_id"])
        self.assertEqual(self.service.get_batch(self.batch)["paper_version_id"], v2["paper_version_id"])
        zs = self.service.get_result(self.pages[0]["id"])["pages"][0]["questions"][0]["answers"][0]
        lf = self.service.get_result(self.pages[2]["id"])["pages"][0]["questions"][0]["answers"][0]
        self.assertEqual((zs["grading_status"], zs["decision_source"]), ("correct", "rule"))
        # 李四之前明确判了「错」；新模板下规则判「对」→ 保留老师判定，但标记需要重新确认
        self.assertEqual((lf["grading_status"], lf["decision_source"], lf["is_correct"]), ("wrong", "teacher", False))
        self.assertTrue(lf["needs_review"])
        self.assertTrue(lf["rule_conflict"])
        self.assertTrue(any("答案模板已更新" in f for f in lf["review_flags"]))
        current = self.keys.current_snapshot(self.batch)
        self.assertEqual(current["paper_version_id"], v2["paper_version_id"])
        # 旧版批次结论不受模板升级影响：已发布的旧运行快照保持原样
        self.assertEqual(self.service.get_result(self.pages[0]["id"])["paper_version_id"], v2["paper_version_id"])


if __name__ == "__main__":
    unittest.main()
