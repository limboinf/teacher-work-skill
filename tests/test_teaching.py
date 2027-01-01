"""延伸闭环：知识点树、家校沟通草稿、讲评课教案、个人资料库、用量与额度（纯函数 / 存储层）。"""
import pathlib
import sqlite3
import tempfile
import unittest

from app import knowledge_tree as kt
from app.materials import MaterialStore
from app.teaching import class_notice, review_lesson_plan, student_message
from app.usage import QuotaExceeded, UsageService

BATCH = {"title": "第三单元测试", "subject_label": "数学", "subject": "math", "grade": "g7", "class_name": "三(2)班"}
REPORT = {"totals": {"questions": 10, "answers": 40, "correct": 28, "wrong": 8, "partial": 4, "unknown": 0}, "accuracy": 0.75,
          "knowledge_points": [{"name": "一元一次方程", "questions": 12, "wrong": 5, "references": ["第1页·第3题"]},
                               {"name": "合并同类项", "questions": 8, "wrong": 1, "references": []}],
          "review_checklist": [{"index": "3", "title": "解方程 2x+1=5", "wrong": 5, "total": 12, "knowledge_points": ["一元一次方程"],
                                "examples": [{"handwriting": "x=3"}]},
                               {"index": "7", "title": "计算", "wrong": 2, "total": 12, "knowledge_points": [], "examples": []}]}
PROFILE = {"student": {"display_name": "小明"}, "totals": {"accuracy": 0.6, "batches": 2},
           "batches": [{"batch_title": "第一单元", "accuracy": 0.5}, {"batch_title": "第二单元", "accuracy": 0.7}],
           "knowledge_points": [{"label": "一元一次方程", "wrong": 3}, {"label": "合并同类项", "wrong": 1}],
           "mistakes": [{"batch_title": "第一单元", "question_index": "3", "question_title": "解方程 $2x+1=5$", "answer": "x=3",
                         "right_answer": "x=2", "knowledge_points": ["一元一次方程"]}]}


class KnowledgeTreeTests(unittest.TestCase):
    def test_tree_shape_and_grade_stage(self):
        tree = kt.tree("math")
        self.assertEqual([n["label"] for n in tree], ["小学低年级", "小学高年级", "初中"])
        middle = kt.tree("math", kt.stage_of_grade("g7"))
        self.assertEqual([n["label"] for n in middle[0]["children"]][:3], ["数与式", "方程与不等式", "函数"])
        self.assertGreater(len(kt.NODES), 150)

    def test_match_exact_fuzzy_and_none(self):
        self.assertEqual(kt.path(kt.match_label("一元一次方程", "math", "middle")), "方程与不等式 / 一元一次方程")
        self.assertEqual(kt.match_label("一元一次方程的应用", "math", "middle").split(".")[-1], "一元一次方程的应用")
        self.assertIsNotNone(kt.match_label("有理数加减法", "math", "middle"))
        self.assertIsNone(kt.match_label("非知识", "math", "middle"))
        # 学段过滤：初中树里找不到小学的「表内乘法」
        self.assertIsNone(kt.match_label("表内乘法", "math", "middle"))
        matches = kt.match_labels(["一元一次方程", "非知识", "一元一次方程"], "math", "middle")
        self.assertEqual(list(matches), ["一元一次方程", "非知识"])
        self.assertIsNone(matches["非知识"]["id"])


class TeachingDraftTests(unittest.TestCase):
    def test_notice_styles_and_privacy_defaults(self):
        for style in ("brief", "formal", "warm"):
            draft = class_notice(BATCH, REPORT, style=style, submitted=38, missing=["王五"], praise=["张三"], include_praise=True)
            self.assertIn("75%", draft["text"])
            self.assertIn("一元一次方程", draft["text"])
            self.assertIn("张三", draft["text"])
            self.assertNotIn("王五", draft["text"])  # 默认不在群里点名未交学生
        named = class_notice(BATCH, REPORT, style="formal", submitted=38, missing=["王五"], praise=[], include_praise=False,
                             include_missing_names=True)
        self.assertIn("王五", named["text"])
        self.assertNotIn("张三", named["text"])
        with self.assertRaises(ValueError):
            class_notice(BATCH, REPORT, style="angry", submitted=None, missing=[], praise=[])

    def test_student_message_cites_only_this_student(self):
        draft = student_message(PROFILE, style="formal", teacher_name="王")
        self.assertIn("小明", draft["text"])
        self.assertIn("x=3", draft["text"])
        self.assertIn("x=2", draft["text"])
        self.assertIn("2x+1=5", draft["text"])  # LaTeX 转成纯文本
        self.assertEqual(draft["weak_points"], ["一元一次方程", "合并同类项"])
        self.assertNotIn("李四", draft["text"])

    def test_student_message_without_tags_or_with_long_answers(self):
        import copy
        profile = copy.deepcopy(PROFILE)
        for point in profile["knowledge_points"]:
            point["label"] = "未标注"  # 云端没给知识点标签时的占位
        profile["mistakes"][0]["right_answer"] = "解" * 120
        for style in ("brief", "formal", "warm"):
            draft = student_message(profile, style=style)
            self.assertNotIn("未标注", draft["text"], style)
            self.assertEqual(draft["weak_points"], [], style)
            self.assertIn("知识点", draft["text"].split("错题摘录")[0], style)
            self.assertNotIn("感谢家长", draft["text"], style)
            self.assertIn("「" + "解" * 40 + "…」", draft["text"], style)  # 长解析截短
            self.assertNotIn("解" * 41, draft["text"], style)

    def test_notice_when_wrong_answers_have_no_tags(self):
        untagged = {"totals": {"wrong": 3}, "accuracy": 0.8, "knowledge_points": [{"name": "相似三角形", "questions": 5, "wrong": 0}]}
        for style in ("brief", "formal", "warm"):
            text = class_notice(BATCH, untagged, style=style, submitted=38, missing=[], praise=[])["text"]
            self.assertNotIn("暂无明显薄弱点", text, style)  # 有错题就不能说「无明显薄弱点」
            self.assertNotIn("需要重点关注：", text, style)
            if style != "brief":
                self.assertIn("知识点", text, style)
        clean = {"totals": {"wrong": 0}, "accuracy": 1.0, "knowledge_points": []}
        self.assertIn("暂无明显薄弱点", class_notice(BATCH, clean, style="formal", submitted=38, missing=[], praise=[])["text"])
        for draft in (class_notice(BATCH, REPORT, style="brief", submitted=38, missing=[], praise=[]),
                      review_lesson_plan(BATCH, REPORT, duration=40)):
            self.assertIn(" · ", draft["title"])

    def test_lesson_plan_structure_and_scaling(self):
        plan = review_lesson_plan(BATCH, REPORT, duration=40)
        for section in ("教学目标", "教学重难点", "学情分析", "教学过程", "板书设计", "作业布置", "讲评清单"):
            self.assertIn(section, plan["text"])
        self.assertEqual(plan["knowledge_points"], ["一元一次方程", "合并同类项"])
        self.assertIn("典型错例：x=3", plan["text"])
        short = review_lesson_plan(BATCH, REPORT, duration=20)
        self.assertIn("典型错题讲评（8 分钟）", short["text"])
        with self.assertRaises(ValueError):
            review_lesson_plan(BATCH, REPORT, duration=5)


class MaterialTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        db = sqlite3.connect(pathlib.Path(self.tmp.name) / "m.db")
        db.execute("CREATE TABLE batches(id TEXT PRIMARY KEY, title TEXT)")
        db.execute("INSERT INTO batches VALUES('b1', '第三单元')")
        db.commit()
        db.close()
        self.store = MaterialStore(pathlib.Path(self.tmp.name) / "m.db")

    def tearDown(self):
        self.tmp.cleanup()

    def test_crud_and_scoping(self):
        m = self.store.create("lesson_plan", "教案", "# 讲评课\n正文", source_batch_id="b1", school_id="s1", owner_user_id="u1")
        self.assertTrue(m["can_edit"])
        self.assertEqual(m["batch_title"], "第三单元")
        self.assertEqual(m["kind_label"], "讲评课教案")
        self.assertEqual(len(self.store.list(school_id="s1", owner_user_id="u1")), 1)
        self.assertEqual(self.store.list(school_id="s1", owner_user_id="u2"), [])          # 别的老师看不到
        self.assertFalse(self.store.get(m["id"], school_id="s1", read_only=True)["can_edit"])  # 学校管理员只读
        self.assertEqual(self.store.list(school_id="s2", read_only=True), [])               # 别的学校看不到
        # 搜索覆盖标题与正文
        self.assertEqual(len(self.store.list(school_id="s1", owner_user_id="u1", q="讲评")), 1)
        self.assertEqual(self.store.list(school_id="s1", owner_user_id="u1", q="不存在"), [])
        self.assertEqual(len(self.store.list(school_id="s1", owner_user_id="u1", source_batch_id="b1")), 1)
        self.store.update(m["id"], title="新标题", school_id="s1", owner_user_id="u1")
        self.assertEqual(self.store.get(m["id"], school_id="s1", owner_user_id="u1")["title"], "新标题")
        self.assertEqual(self.store.count_by_kind(school_id="s1", owner_user_id="u1"), {"lesson_plan": 1})
        self.store.delete(m["id"], school_id="s1", owner_user_id="u1")
        with self.assertRaises(ValueError):
            self.store.get(m["id"], school_id="s1", owner_user_id="u1")
        with self.assertRaises(ValueError):
            self.store.create("unknown", "t", "b", school_id="s1", owner_user_id="u1")


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        path = str(pathlib.Path(self.tmp.name) / "u.db")
        db = sqlite3.connect(path)
        db.executescript("""
            CREATE TABLE batches(id TEXT PRIMARY KEY, title TEXT, created_at TEXT, school_id TEXT, owner_user_id TEXT);
            CREATE TABLE pages(id TEXT PRIMARY KEY, batch_id TEXT, result TEXT);
            INSERT INTO batches VALUES
              ('b1', '一月甲', '2027-01-05T10:00:00', 's1', 'u1'), ('b2', '一月乙', '2027-01-20T10:00:00', 's1', 'u2'),
              ('b3', '二月甲', '2027-02-02T10:00:00', 's1', 'u1'), ('b4', '别校', '2027-01-02T10:00:00', 's2', 'u3');
            INSERT INTO pages VALUES
              ('p1', 'b1', '{"pages":[{"questions":[{},{}]}]}'), ('p2', 'b1', NULL), ('p3', 'b1', '{"pages":[{"questions":[{}]}]}'),
              ('p4', 'b2', '{"pages":[{"questions":[{}]}]}'), ('p5', 'b3', NULL), ('p6', 'b4', NULL);
        """)
        db.commit()
        db.close()
        self.usage = UsageService(path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_usage_by_month_and_teacher(self):
        jan = self.usage.usage(school_id="s1", month="2027-01")
        self.assertEqual(jan["u1"], {"pages": 3, "questions": 3, "batches": 1})
        self.assertEqual(jan["u2"], {"pages": 1, "questions": 1, "batches": 1})
        self.assertEqual(self.usage.usage(school_id="s1", owner_user_id="u1", month="2027-02")["u1"]["pages"], 1)

    def test_quota_precedence_and_enforcement(self):
        self.assertIsNone(self.usage.summary(school_id="s1", owner_user_id="u1", month="2027-01")["quota"])
        self.usage.set_quota(scope="school", target_id="s1", monthly_pages=10, updated_by="admin")
        summary = self.usage.summary(school_id="s1", owner_user_id="u1", month="2027-01")
        self.assertEqual((summary["quota"], summary["remaining"], summary["warn"]), (10, 7, False))
        # 老师级限额优先于学校级
        self.usage.set_quota(scope="user", target_id="u1", monthly_pages=4, updated_by="admin")
        summary = self.usage.summary(school_id="s1", owner_user_id="u1", month="2027-01")
        self.assertEqual((summary["quota"], summary["remaining"], summary["warn"]), (4, 1, False))
        self.usage.ensure_capacity(school_id="s1", owner_user_id="u1", additional_pages=1, month="2027-01")
        self.usage.set_quota(scope="user", target_id="u1", monthly_pages=3, updated_by="admin")
        summary = self.usage.summary(school_id="s1", owner_user_id="u1", month="2027-01")
        self.assertEqual((summary["remaining"], summary["warn"], summary["exhausted"]), (0, True, True))
        with self.assertRaises(QuotaExceeded) as caught:
            self.usage.ensure_capacity(school_id="s1", owner_user_id="u1", additional_pages=2, month="2027-01")
        self.assertIn("本月批改额度不足", str(caught.exception))
        # 取消老师限额 → 回落到学校级
        self.usage.set_quota(scope="user", target_id="u1", monthly_pages=None, updated_by="admin")
        self.usage.ensure_capacity(school_id="s1", owner_user_id="u1", additional_pages=5, month="2027-01")
        # 刚好用完允许，再多一页拒绝
        self.usage.set_quota(scope="user", target_id="u1", monthly_pages=5, updated_by="admin")
        self.usage.ensure_capacity(school_id="s1", owner_user_id="u1", additional_pages=2, month="2027-01")
        with self.assertRaises(QuotaExceeded):
            self.usage.ensure_capacity(school_id="s1", owner_user_id="u1", additional_pages=3, month="2027-01")
        with self.assertRaises(ValueError):
            self.usage.set_quota(scope="user", target_id="u1", monthly_pages=-1, updated_by="admin")

    def test_school_view_lists_teachers(self):
        self.usage.set_quota(scope="user", target_id="u2", monthly_pages=5, updated_by="admin")
        summary = self.usage.summary(school_id="s1", month="2027-01", names={"u1": "甲", "u2": "乙"})
        self.assertEqual([(t["name"], t["pages"], t["quota"]) for t in summary["teachers"]], [("甲", 3, None), ("乙", 1, 5)])
        self.assertTrue(summary["exhausted"] is False)


if __name__ == "__main__":
    unittest.main()
