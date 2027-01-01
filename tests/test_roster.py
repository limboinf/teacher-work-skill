"""班级与名单：名单解析、隐私确认、页面绑定、收集进度、知识点地图、学生档案与错题本。"""

import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app.batch_service import BatchService
from app.roster import (
    RosterService,
    decode_roster_file,
    mistakes_html,
    parse_roster,
    parse_roster_rows,
)

SCHOOL, OWNER, OTHER = "school-1", "owner-1", "owner-2"


def image_bytes(name="页.png"):
    out = io.BytesIO()
    Image.new("RGB", (40, 60), "white").save(out, format="PNG")
    return name, out.getvalue()


def graded(answer_wrong=True):
    """一页一题：一个作答，按参数判错/判对，带知识点和坐标。"""
    return {"status": "DONE", "error": None, "revision": 0,
            "pages": [{"image_name": "页.png", "width": 400, "height": 600, "image_data_url": "data:image/png;base64,AAAA",
                       "questions": [{"index": "1", "title": "计算 1+1", "type": "计算题",
                                      "knowledge_points": ["20以内加法"], "right_answer": "2",
                                      "answers": [{"is_correct": not answer_wrong, "handwriting": "3",
                                                   "right_answer": "2",
                                                   "box": [[100, 100], [140, 100], [140, 130], [100, 130]]}]}]}]}


class ParseTests(unittest.TestCase):
    def test_pasted_lines_accept_any_column_order_and_skip_header(self):
        students = parse_roster("姓名  学号\n张三 01\n李四,02 3组\n\n王五")
        self.assertEqual(students, [
            {"name": "张三", "student_no": "01", "alias": "", "seat": ""},
            {"name": "李四", "student_no": "02", "alias": "", "seat": "3组"},
            {"name": "王五", "student_no": "", "alias": "", "seat": ""},
        ])

    def test_alias_and_id_modes(self):
        self.assertEqual(parse_roster("小明 01", "alias"), [{"name": "", "student_no": "01", "alias": "小明", "seat": ""}])
        # 学号模式只留学号，忽略姓名；没有学号的行丢弃
        self.assertEqual(parse_roster("01 张三\nabc", "id"), [{"name": "", "student_no": "01", "alias": "", "seat": ""}])

    def test_csv_rows_use_header_when_present(self):
        rows = [["姓名", "学号", "座号"], ["赵六", "07", "5"], ["", "08", ""]]
        self.assertEqual(parse_roster_rows(rows), [
            {"name": "赵六", "student_no": "07", "alias": "", "seat": "5"},
            {"name": "", "student_no": "08", "alias": "", "seat": ""},
        ])
        self.assertEqual(parse_roster_rows([["09", "钱七"]], "name"),
                         [{"name": "钱七", "student_no": "09", "alias": "", "seat": ""}])
        # 表头带「化名」列时按化名取
        self.assertEqual(parse_roster_rows([["化名", "学号"], ["小兔", "03"]], "alias"),
                         [{"name": "", "student_no": "03", "alias": "小兔", "seat": ""}])

    def test_files_csv_gbk_and_xlsx(self):
        gbk = "姓名,学号\n张三,01\n".encode("gb18030")
        self.assertEqual(decode_roster_file("名单.csv", gbk), [["姓名", "学号"], ["张三", "01"]])
        self.assertEqual(decode_roster_file("名单.txt", "张三\t01\n李四\t02".encode("utf-8-sig")),
                         [["张三", "01"], ["李四", "02"]])
        try:
            import openpyxl
        except ImportError:
            self.skipTest("openpyxl 未安装")
        workbook = openpyxl.Workbook()
        workbook.active.append(["姓名", "学号"])
        workbook.active.append(["张三", 1])
        output = io.BytesIO()
        workbook.save(output)
        self.assertEqual(decode_roster_file("名单.xlsx", output.getvalue()), [["姓名", "学号"], ["张三", 1]])


class RosterServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = BatchService(Path(self.tmp.name))
        self.roster = RosterService(self.service.db_path, combined_result=self.service.combined_result,
                                    image_bytes=self.service.page_image_bytes)
        self.cls = self.roster.create_class(school_id=SCHOOL, owner_user_id=OWNER, name="三 (2) 班", grade="g3",
                                            privacy_confirmed=True)
        self.class_id = self.cls["id"]

    def tearDown(self):
        self.tmp.cleanup()

    def _batch(self, *names, owner=OWNER, school=SCHOOL):
        with patch.object(self.service, "enqueue", return_value=False):
            batch_id = self.service.create_batch("口算", [image_bytes(name) for name in names],
                                                 school_id=school, owner_user_id=owner)
        return batch_id

    def test_privacy_confirmation_is_required_for_real_names(self):
        with self.assertRaisesRegex(ValueError, "授权"):
            self.roster.create_class(school_id=SCHOOL, owner_user_id=OWNER, name="实名班")
        alias = self.roster.create_class(school_id=SCHOOL, owner_user_id=OWNER, name="化名班", mode="alias")
        self.assertEqual((alias["mode"], alias["mode_label"], alias["privacy_confirmed"]), ("alias", "化名", False))
        # 改成实名模式也要确认
        with self.assertRaisesRegex(ValueError, "授权"):
            self.roster.update_class(alias["id"], {"mode": "name"}, school_id=SCHOOL, owner_user_id=OWNER)
        updated = self.roster.update_class(alias["id"], {"mode": "name", "privacy_confirmed": True},
                                           school_id=SCHOOL, owner_user_id=OWNER)
        self.assertTrue(updated["privacy_confirmed"])
        # 别的老师看不到、也改不了
        self.assertEqual(self.roster.list_classes(school_id=SCHOOL, owner_user_id=OTHER), [])
        with self.assertRaises(ValueError):
            self.roster.delete_class(self.class_id, school_id=SCHOOL, owner_user_id=OTHER)

    def test_import_dedupes_and_respects_class_mode(self):
        result = self.roster.import_students(self.class_id, text="学号 姓名\n01 张三\n01 张三\n李四",
                                             school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual([s["display_name"] for s in result["students"]], ["张三", "李四"])
        self.assertEqual((result["parsed"], len(result["skipped"])), (3, 1))
        appended = self.roster.import_students(self.class_id, data="姓名,学号\n王五,05\n".encode(), filename="a.csv",
                                               append=True, school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual([s["display_name"] for s in appended["students"]], ["张三", "李四", "王五"])
        # 覆盖导入替换整份名单
        replaced = self.roster.replace_students(self.class_id, [{"name": "赵六"}], school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual([s["display_name"] for s in replaced["students"]], ["赵六"])
        alias_class = self.roster.create_class(school_id=SCHOOL, owner_user_id=OWNER, name="化名班", mode="alias")
        alias = self.roster.replace_students(alias_class["id"], [{"name": "小兔"}], school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual((alias["students"][0]["alias"], alias["students"][0]["name"]), ("小兔", ""))
        with self.assertRaises(ValueError):
            self.roster.import_students(self.class_id, text="   ", school_id=SCHOOL, owner_user_id=OWNER)

    def test_binding_by_filename_and_collection_progress(self):
        self.roster.replace_students(self.class_id, [{"name": "张三", "student_no": "01"}, {"name": "李四", "student_no": "02"}],
                                     school_id=SCHOOL, owner_user_id=OWNER)
        batch_id = self._batch("张三.png", "01_第2页.png", "未知.jpg")
        with self.assertRaisesRegex(ValueError, "班级"):
            self.roster.auto_bind(batch_id, school_id=SCHOOL, owner_user_id=OWNER)
        with self.assertRaises(ValueError):
            self.roster.set_batch_class(batch_id, self.class_id, school_id=SCHOOL, owner_user_id=OTHER)
        self.roster.set_batch_class(batch_id, self.class_id, school_id=SCHOOL, owner_user_id=OWNER)

        result = self.roster.auto_bind(batch_id, school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual(result, {"bound": 2, "ambiguous": []})
        progress = self.roster.collection_progress(batch_id, school_id=SCHOOL, owner_user_id=OTHER)
        self.assertEqual([s["display_name"] for s in progress["submitted"]], ["张三"])
        self.assertEqual([s["display_name"] for s in progress["missing"]], ["李四"])
        self.assertEqual([p["name"] for p in progress["unbound"]], ["未知.jpg"])

        # 手动把剩下的一页绑给李四；批次页面上能看到学生名
        page_id = progress["unbound"][0]["id"]
        with self.assertRaises(ValueError):
            self.roster.set_page_student(page_id, "stu_missing", school_id=SCHOOL, owner_user_id=OWNER)
        li_si = progress["missing"][0]["id"]
        self.roster.set_page_student(page_id, li_si, school_id=SCHOOL, owner_user_id=OWNER)
        pages = self.service.get_batch(batch_id)["pages"]
        names = self.roster.display_names(p["student_id"] for p in pages)
        self.assertEqual({p["name"]: names.get(p["student_id"]) for p in pages},
                         {"张三.png": "张三", "01_第2页.png": "张三", "未知.jpg": "李四"})
        self.assertEqual(self.roster.display_names([li_si, None]), {li_si: "李四"})

        # 换班级会清掉不属于新班级的绑定
        other_class = self.roster.create_class(school_id=SCHOOL, owner_user_id=OWNER, name="另一个班",
                                               mode="alias", privacy_confirmed=False)
        self.roster.set_batch_class(batch_id, other_class["id"], school_id=SCHOOL, owner_user_id=OWNER)
        self.assertTrue(all(p["student_id"] is None for p in self.service.get_batch(batch_id)["pages"]))

    def test_auto_bind_prefers_the_longest_name(self):
        self.roster.replace_students(self.class_id, [{"name": "王小"}, {"name": "王小明"}], school_id=SCHOOL,
                                     owner_user_id=OWNER)
        batch_id = self._batch("王小明.jpg", "王小.jpg")
        self.roster.set_batch_class(batch_id, self.class_id, school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual(self.roster.auto_bind(batch_id, school_id=SCHOOL, owner_user_id=OWNER),
                         {"bound": 2, "ambiguous": []})
        progress = self.roster.collection_progress(batch_id, school_id=SCHOOL)
        self.assertEqual({s["display_name"]: [p["name"] for p in s["pages"]] for s in progress["students"]},
                         {"王小": ["王小.jpg"], "王小明": ["王小明.jpg"]})

    def test_class_map_and_student_profile_use_teacher_verdicts(self):
        self.roster.replace_students(self.class_id, [{"name": "张三"}, {"name": "李四"}], school_id=SCHOOL,
                                     owner_user_id=OWNER)
        batch_id = self.service.import_results("口算", [("张三.png", graded(False)), ("李四.png", graded(True)),
                                                       ("未绑定.png", graded(True))])
        with self.service._db() as db:
            db.execute("UPDATE batches SET school_id=?, owner_user_id=? WHERE id=?", (SCHOOL, OWNER, batch_id))
        pages = self.service.get_batch(batch_id)["pages"]
        self.roster.set_batch_class(batch_id, self.class_id, school_id=SCHOOL, owner_user_id=OWNER)
        self.roster.set_page_student(pages[0]["id"], self.roster.list_students(self.class_id)[0]["id"],
                                     school_id=SCHOOL, owner_user_id=OWNER)
        self.roster.set_page_student(pages[1]["id"], self.roster.list_students(self.class_id)[1]["id"],
                                     school_id=SCHOOL, owner_user_id=OWNER)

        report = self.roster.class_map(self.class_id, school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual([p["label"] for p in report["points"]], ["20以内加法"])
        point = report["points"][0]
        self.assertEqual((point["total"], point["correct"], point["wrong"], point["accuracy"]), (2, 1, 1, 0.5))
        self.assertEqual([(s["display_name"], s["wrong"]) for s in point["struggling"]], [("李四", 1)])
        # 李四正确率最低排前面；未绑定的页面不参与统计
        self.assertEqual([(s["display_name"], s["accuracy"], s["weak_points"]) for s in report["students"]],
                         [("李四", 0.0, ["20以内加法"]), ("张三", 1.0, [])])
        self.assertEqual(len(report["batches"]), 1)

        li_si = report["students"][0]
        profile = self.roster.student_profile(li_si["id"], school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual(profile["totals"], {"batches": 1, "answers": 1, "correct": 0, "wrong": 1, "accuracy": 0.0})
        self.assertEqual(len(profile["mistakes"]), 1)
        mistake = profile["mistakes"][0]
        self.assertEqual((mistake["answer"], mistake["right_answer"], mistake["knowledge_points"]), ("3", "2", ["20以内加法"]))
        self.assertEqual(mistake["box"], {"x": 40, "y": 55, "w": 160, "h": 120})
        html = mistakes_html(profile, [None])
        self.assertIn("错题本 · 李四", html)
        self.assertIn("计算 1+1", html)
        # 老师改判后以改判为准：把李四那题改对，档案随之更新
        with self.service._db() as db:
            row = db.execute("SELECT result FROM pages WHERE id=?", (pages[1]["id"],)).fetchone()
            result = json.loads(row["result"])
            result["pages"][0]["questions"][0]["answers"][0]["is_correct"] = True
            db.execute("UPDATE pages SET result=? WHERE id=?", (json.dumps(result), pages[1]["id"]))
        profile = self.roster.student_profile(li_si["id"], school_id=SCHOOL, owner_user_id=OWNER)
        self.assertEqual((profile["totals"]["wrong"], profile["mistakes"]), (0, []))

    def test_export_by_student_renames_images(self):
        students = self.roster.replace_students(self.class_id, [{"name": "张三"}, {"name": "李四"}],
                                                school_id=SCHOOL, owner_user_id=OWNER)["students"]
        batch_id = self.service.import_results("口算", [("a.png", graded(True)), ("b.png", graded(True)), ("c.png", graded(True))])
        with self.service._db() as db:
            db.execute("UPDATE batches SET school_id=?, owner_user_id=? WHERE id=?", (SCHOOL, OWNER, batch_id))
        pages = self.service.get_batch(batch_id)["pages"]
        self.roster.set_batch_class(batch_id, self.class_id, school_id=SCHOOL, owner_user_id=OWNER)
        self.roster.set_page_student(pages[0]["id"], students[0]["id"], school_id=SCHOOL, owner_user_id=OWNER)
        self.roster.set_page_student(pages[2]["id"], students[0]["id"], school_id=SCHOOL, owner_user_id=OWNER)
        images = [("001_a.png", b"a"), ("002_b.png", b"b"), ("003_c.png", b"c")]
        renamed = self.roster.export_by_student(batch_id, images, school_id=SCHOOL)
        self.assertEqual([name for name, _ in renamed], ["张三-1.png", "未绑定/002_b.png", "张三-2.png"])
        with self.assertRaisesRegex(ValueError, "不一致"):
            self.roster.export_by_student(batch_id, images[:2], school_id=SCHOOL)


if __name__ == "__main__":
    unittest.main()
