"""Wave 0 契约测试：班级/学生优先建批次、分班筛选、班级台账、按学生自动归组、讲评错题学生名单。"""

import importlib
import io
import json
import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image


def _png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (60, 80), "white").save(buf, "PNG")
    return buf.getvalue()


class ClassWorkflowContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            cls.api = importlib.reload(importlib.import_module("app.api"))
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("admin-contract@example.com", "平台管理员")
        with cls.auth._db() as db:
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
            cls.admin_identity = cls.auth._identity(db, admin["id"])
        school = cls.auth.create_school(cls.admin_identity, "示范初中")
        cls.teacher = cls.auth.create_user(cls.admin_identity, "t1@example.com", "王老师", school["id"], "teacher")
        cls.other_teacher = cls.auth.create_user(cls.admin_identity, "t2@example.com", "李老师", school["id"], "teacher")
        cls.client = TestClient(cls.api.app)
        cls.other = TestClient(cls.api.app)
        for client, user in ((cls.client, cls.teacher), (cls.other, cls.other_teacher)):
            res = client.post("/api/auth/login", json={"username": user["username"], "password": user["initial_password"]})
            assert res.status_code == 200, res.text
            client.headers["X-CSRF-Token"] = res.json()["csrf_token"]
            res = client.post("/api/auth/change-password", json={
                "current_password": user["initial_password"],
                "new_password": "Long-synthetic-password-123!",
            })
            assert res.status_code == 200, res.text
            client.headers["X-CSRF-Token"] = res.json()["csrf_token"]

        # 建两个初中数学班
        c1 = cls.client.post("/api/classes", json={
            "name": "初二(1)班", "grade": "g8", "subject": "math", "mode": "name", "privacy_confirmed": True,
        }).json()
        c2 = cls.client.post("/api/classes", json={
            "name": "初二(2)班", "grade": "g8", "subject": "math", "mode": "name", "privacy_confirmed": True,
        }).json()
        cls.class1_id = c1["id"]
        cls.class2_id = c2["id"]
        imp = cls.client.post(f"/api/classes/{cls.class1_id}/students/import",
                              data={"text": "01 张三\n02 李四\n03 王五", "append": "false"}).json()
        cls.students = imp["students"]
        # 建一个已确认的标准答案模板
        paper = cls.client.post("/api/papers", json={"name": "一元一次方程小测"}).json()
        ver_res = cls.client.post(f"/api/papers/{paper['paper_id']}/versions", json={
            "questions": [
                {"question_id": "q1", "display_path": ["1"], "slots": [
                    {"slot_id": "s1", "accepted_answers": ["3"], "rule": {"type": "numeric", "canonical_value": "3"}},
                ]},
            ],
        })
        assert ver_res.status_code == 200, ver_res.text
        ver = ver_res.json()
        confirm_res = cls.client.post(f"/api/papers/{paper['paper_id']}/versions/{ver['paper_version_id']}/confirm")
        assert confirm_res.status_code == 200, confirm_res.text
        cls.paper_version_id = ver["paper_version_id"]

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_1_create_batch_with_class_students_and_template_inherits_profile(self):
        img = _png_bytes()
        s1, s2 = self.students[0]["id"], self.students[1]["id"]
        with patch.object(self.api.service, "enqueue", return_value=False):
            # 不传 subject/grade，应自动继承初二(1)班的 math/g8；s1 两页、s2 一页
            res = self.client.post(
                "/api/batches",
                data={
                    "title": "周一练习",
                    "class_id": self.class1_id,
                    "student_ids": json.dumps([s1, s1, s2]),
                    "paper_version_id": self.paper_version_id,
                },
                files=[
                    ("files", ("p1.png", img, "image/png")),
                    ("files", ("p2.png", img, "image/png")),
                    ("files", ("p3.png", img, "image/png")),
                ],
            )
        self.assertEqual(res.status_code, 200, res.text)
        batch_id = res.json()["id"]
        batch = self.client.get(f"/api/batches/{batch_id}").json()
        self.assertEqual((batch["subject"], batch["grade"], batch["class_id"], batch["class_name"]),
                         ("math", "g8", self.class1_id, "初二(1)班"))
        self.assertEqual((batch["grading_mode"], batch["paper_version_id"]), ("answer_key", self.paper_version_id))
        self.assertEqual([p["student_name"] for p in batch["pages"]], ["张三", "张三", "李四"])

        # 标准答案归组优先按已绑学生自动合并（张三 2 页合一、李四 1 页）
        subs = self.client.get(f"/api/batches/{batch_id}/answer-key/submissions").json()
        self.assertEqual([(g["label"], len(g["page_ids"])) for g in subs["suggested"]], [("张三", 2), ("李四", 1)])

        # 列表筛选 + 实交/缺交/待复核计数
        listed_c1 = self.client.get(f"/api/batches?class_id={self.class1_id}").json()
        self.assertEqual(len(listed_c1), 1)
        self.assertEqual(listed_c1[0]["class_name"], "初二(1)班")
        self.assertEqual((listed_c1[0]["submitted_count"], listed_c1[0]["missing_count"]), (2, 1))
        self.assertEqual(self.client.get(f"/api/batches?class_id={self.class2_id}").json(), [])

        # 跨班学生或无班级传 student_ids 应拦截
        with patch.object(self.api.service, "enqueue", return_value=False):
            bad_no_cls = self.client.post(
                "/api/batches",
                data={"subject": "math", "grade": "g8", "student_ids": json.dumps([s1])},
                files=[("files", ("x.png", img, "image/png"))],
            )
            self.assertEqual(bad_no_cls.status_code, 400)
            bad_other = self.other.post(
                "/api/batches",
                data={"class_id": self.class1_id},
                files=[("files", ("x.png", img, "image/png"))],
            )
            self.assertEqual(bad_other.status_code, 400)

    def test_2_gradebook_and_report_wrong_students(self):
        img = _png_bytes()
        s1, s2, s3 = (s["id"] for s in self.students)
        with patch.object(self.api.service, "enqueue", return_value=False):
            b2_id = self.client.post(
                "/api/batches",
                data={
                    "title": "周二练习",
                    "class_id": self.class1_id,
                    "student_ids": json.dumps([s1]),
                },
                files=[("files", ("p1.png", img, "image/png"))],
            ).json()["id"]

        # 给周二练习的张三页写入一道错题和一道对题
        b2 = self.client.get(f"/api/batches/{b2_id}").json()
        p_s1 = b2["pages"][0]["id"]
        done_result = {
            "status": "DONE",
            "revision": 1,
            "stats": {"questions": 2, "answers": 2, "correct": 1, "wrong": 1, "partial": 0, "unknown": 0},
            "pages": [{
                "width": 60,
                "height": 80,
                "image_name": "p1.png",
                "questions": [
                    {
                        "index": "1", "title": "解方程 2x=6", "right_answer": "3",
                        "knowledge_points": ["一元一次方程"],
                        "answers": [{"handwriting": "4", "is_correct": False, "box": [[0, 0], [20, 0], [20, 20], [0, 20]]}],
                    },
                    {
                        "index": "2", "title": "计算 1+1", "right_answer": "2",
                        "knowledge_points": ["有理数加法"],
                        "answers": [{"handwriting": "2", "is_correct": True, "box": [[0, 20], [20, 20], [20, 40], [0, 40]]}],
                    },
                ],
            }],
        }
        with self.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', reviewed=0, result=? WHERE id=?",
                       (json.dumps(done_result, ensure_ascii=False), p_s1))

        # 讲评清单应包含错题学生名单和错例学生名
        report = self.client.get(f"/api/batches/{b2_id}/report").json()
        self.assertEqual(len(report["review_checklist"]), 1)
        item = report["review_checklist"][0]
        self.assertEqual([w["display_name"] for w in item["wrong_students"]], ["张三"])
        self.assertEqual(item["examples"][0]["student_name"], "张三")

        # 列表应准确反映待复核数
        listed = self.client.get(f"/api/batches?class_id={self.class1_id}").json()
        b2_summary = next(b for b in listed if b["id"] == b2_id)
        self.assertEqual(b2_summary["unreviewed_count"], 1)

        # 班级台账：2 次作业，张三交了 2 次（最新正确率 0.5），李四交了 1 次（最新缺交 streak=1），王五连缺 2 次（streak=2）
        gb = self.client.get(f"/api/classes/{self.class1_id}/gradebook").json()
        self.assertEqual(len(gb["batches"]), 2)
        by_id = {row["id"]: row for row in gb["students"]}
        self.assertEqual((by_id[s1]["submitted_total"], by_id[s1]["missing_streak"]), (2, 0))
        self.assertEqual(by_id[s1]["cells"][b2_id]["accuracy"], 0.5)
        self.assertEqual((by_id[s2]["submitted_total"], by_id[s2]["missing_streak"]), (1, 1))
        self.assertEqual((by_id[s3]["submitted_total"], by_id[s3]["missing_streak"]), (0, 2))
        # 王五的个人档案也应记录 2 次缺交
        profile_s3 = self.client.get(f"/api/students/{s3}/profile").json()
        self.assertEqual(len(profile_s3["missing_batches"]), 2)
