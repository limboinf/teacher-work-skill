"""分学科、分年级策略路由、作文归一化、本地规则校验与 API 过滤测试。"""
from __future__ import annotations

import importlib
import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from app import batch_service, homework_marker as marker
from app.batch_service import BatchService
from app.grading_profiles import apply_post_rules, list_grading_options, reapply_post_rules, resolve_profile


def png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (600, 800), "white").save(buf, format="PNG")
    return buf.getvalue()


class GradingProfileUnitTests(unittest.TestCase):
    def test_options_focus_on_primary_and_middle_chinese_math_english(self):
        options = list_grading_options()
        self.assertEqual([s["id"] for s in options["subjects"]], ["math", "chinese", "english"])
        self.assertEqual([g["id"] for g in options["grades"]], [f"g{i}" for i in range(1, 10)])
        self.assertEqual([t["id"] for t in options["task_types"]], ["general", "essay"])
        self.assertIn("math:g1:general", options["profiles"])
        self.assertIn("chinese:g5:essay", options["profiles"])
        self.assertNotIn("math:g7:essay", options["profiles"])

    def test_rejects_unsupported_subject_grade_or_math_essay(self):
        with self.assertRaises(ValueError):
            resolve_profile("physics", "g8")
        with self.assertRaises(ValueError):
            resolve_profile("math", "g10")
        with self.assertRaises(ValueError):
            resolve_profile("", "g1")
        with self.assertRaisesRegex(ValueError, "不支持"):
            resolve_profile("math", "g7", "essay")

    def test_cloud_strategy_differs_by_subject_grade_and_task_type(self):
        low_math = resolve_profile("math", "g1")
        self.assertEqual(low_math.engine, "question_mark")
        self.assertFalse(low_math.step_correction)
        self.assertFalse(low_math.enable_deep_think)
        self.assertTrue(low_math.use_coord_assist)
        self.assertFalse(low_math.enable_image_crop)

        high_math = resolve_profile("math", "g5")
        self.assertTrue(high_math.step_correction)
        self.assertFalse(high_math.enable_deep_think)

        mid_math = resolve_profile("math", "g8")
        self.assertTrue(mid_math.step_correction)
        self.assertTrue(mid_math.enable_deep_think)

        # 允许老师手动覆写步骤批改
        low_math_step = resolve_profile("math", "g1", step_correction=True)
        self.assertTrue(low_math_step.step_correction)

        low_essay = resolve_profile("chinese", "g2", "essay")
        self.assertEqual(low_essay.engine, "essay_mark")
        self.assertFalse(low_essay.structure_and_content)

        mid_essay = resolve_profile("english", "g8", "essay")
        self.assertEqual(mid_essay.engine, "essay_mark")
        self.assertTrue(mid_essay.structure_and_content)

    def test_subject_mismatch_escalates_to_review_preserving_ai_verdict(self):
        profile = resolve_profile("math", "g3")
        result = {
            "status": "DONE",
            "error": None,
            "pages": [{
                "questions": [{
                    "index": "1",
                    "subject": "语文",
                    "type": "填空题",
                    "title": "看拼音写词语",
                    "answers": [{"handwriting": "春天", "is_correct": True, "right_answer": "春天", "analysis": ""}],
                }],
            }],
        }
        apply_post_rules(result, profile)
        answer = result["pages"][0]["questions"][0]["answers"][0]
        self.assertIsNone(answer["is_correct"])
        self.assertIs(answer["ai_is_correct"], True)
        self.assertTrue(answer["needs_review"])
        self.assertEqual(result["review_summary"]["subject_mismatches"], 1)
        self.assertTrue(any("学科不匹配" in flag for flag in answer["review_flags"]))

    def test_math_does_not_escalate_or_flag_by_curriculum_keywords(self):
        # 无论所选年级如何，数学常规客观题与解答题不因“超纲关键词”被清空对错或误标待复核
        sample = lambda: {
            "status": "DONE",
            "error": None,
            "pages": [{
                "questions": [
                    {
                        "index": "1",
                        "subject": "数学",
                        "type": "选择题",
                        "title": "相似三角形周长比",
                        "answers": [{"handwriting": "A", "is_correct": True, "right_answer": "A", "analysis": "相似三角形的周长比等于相似比"}],
                    },
                    {
                        "index": "2",
                        "subject": "数学",
                        "type": "填空题",
                        "title": "解方程",
                        "answers": [{"handwriting": "-3", "is_correct": False, "right_answer": "-2", "analysis": "由勾股定理与方程得 x = -2"}],
                    },
                ],
            }],
        }
        for grade in ("g1", "g5", "g9"):
            res = apply_post_rules(sample(), resolve_profile("math", grade))
            q1_ans = res["pages"][0]["questions"][0]["answers"][0]
            q2_ans = res["pages"][0]["questions"][1]["answers"][0]
            self.assertIs(q1_ans["is_correct"], True)
            self.assertIs(q2_ans["is_correct"], False)
            self.assertFalse(q1_ans.get("needs_review"))
            self.assertFalse(q2_ans.get("needs_review"))
            self.assertFalse(q1_ans.get("review_flags"))
            self.assertFalse(q2_ans.get("review_flags"))
            self.assertEqual(res["review_summary"]["escalated_to_review"], 0)

    def test_reapply_post_rules_restores_legacy_escalated_verdicts_and_preserves_manual_and_llm(self):
        legacy_result = {
            "status": "DONE",
            "error": None,
            "pages": [{
                "teacher_annotations": [{"id": "a1", "type": "text", "x": 10, "y": 10, "text": "不错", "color": "#d92d20", "font_size": 20}],
                "questions": [
                    {
                        "index": "1",
                        "subject": "数学",
                        "type": "选择题",
                        "title": "相似三角形周长比",
                        "answers": [{
                            "handwriting": "A",
                            "is_correct": None,
                            "ai_is_correct": True,
                            "needs_review": True,
                            "review_flags": ["疑似超出五年级数学课标（含初中及以上知识点），已转待复核"],
                            "right_answer": "A",
                            "analysis": "相似三角形的周长比等于相似比",
                        }],
                    },
                    {
                        "index": "2",
                        "subject": "数学",
                        "type": "解答题",
                        "title": "老师已手工改判",
                        "answers": [{
                            "handwriting": "3",
                            "is_correct": True,
                            "ai_is_correct": False,
                            "reviewed": True,
                            "needs_review": False,
                            "review_flags": ["疑似超出五年级数学课标（含初中及以上知识点），已转待复核"],
                            "right_answer": "3或3√2",
                            "analysis": "由勾股定理得",
                        }],
                    },
                    {
                        "index": "3",
                        "subject": "数学",
                        "type": "填空题",
                        "title": "LLM 分歧保留",
                        "answers": [{
                            "handwriting": "9:4",
                            "is_correct": None,
                            "ai_is_correct": True,
                            "needs_review": True,
                            "right_answer": "9:4",
                            "analysis": "相似比 3:2",
                            "llm_review": {"model": "vlm", "verdict": False, "agree": False, "reason": "计算有误"},
                        }],
                    },
                ],
            }],
        }
        reapply_post_rules(legacy_result, resolve_profile("math", "g9"))
        q1_ans = legacy_result["pages"][0]["questions"][0]["answers"][0]
        q2_ans = legacy_result["pages"][0]["questions"][1]["answers"][0]
        q3_ans = legacy_result["pages"][0]["questions"][2]["answers"][0]

        self.assertIs(q1_ans["is_correct"], True)
        self.assertFalse(q1_ans.get("needs_review"))
        self.assertFalse(q1_ans.get("review_flags"))

        self.assertIs(q2_ans["is_correct"], True)
        self.assertIs(q2_ans["ai_is_correct"], False)
        self.assertTrue(q2_ans["reviewed"])
        self.assertFalse(q2_ans.get("needs_review"))
        self.assertFalse(q2_ans.get("review_flags"))

        self.assertIsNone(q3_ans["is_correct"])
        self.assertIs(q3_ans["ai_is_correct"], True)
        self.assertTrue(q3_ans["needs_review"])
        self.assertTrue(any("LLM 复核判错" in f for f in q3_ans["review_flags"]))
        self.assertEqual(len(legacy_result["pages"][0]["teacher_annotations"]), 1)
        self.assertEqual(legacy_result["review_summary"]["escalated_to_review"], 1)

    def test_subjective_questions_escalate_but_objective_questions_stay_judged(self):
        # 语文：阅读理解转待复核，选择题保持直判
        cn_res = apply_post_rules({
            "status": "DONE",
            "error": None,
            "pages": [{
                "questions": [
                    {
                        "index": "1",
                        "subject": "语文",
                        "type": "选择题",
                        "title": "下列读音正确的是",
                        "answers": [{"handwriting": "A", "is_correct": True, "right_answer": "A", "analysis": ""}],
                    },
                    {
                        "index": "2",
                        "subject": "语文",
                        "type": "阅读理解",
                        "title": "结合文章谈谈你的理解",
                        "answers": [{"handwriting": "很有道理", "is_correct": False, "right_answer": "略", "analysis": ""}],
                    },
                ],
            }],
        }, resolve_profile("chinese", "g5"))
        q1_ans, q2_ans = cn_res["pages"][0]["questions"][0]["answers"][0], cn_res["pages"][0]["questions"][1]["answers"][0]
        self.assertIs(q1_ans["is_correct"], True)
        self.assertIsNone(q2_ans["is_correct"])
        self.assertIs(q2_ans["ai_is_correct"], False)
        self.assertTrue(q2_ans["needs_review"])

        # 初中数学：几何证明题转待复核
        math_res = apply_post_rules({
            "status": "DONE",
            "error": None,
            "pages": [{
                "questions": [{
                    "index": "1",
                    "subject": "数学",
                    "type": "解答题",
                    "title": "已知 AB=CD，求证：△ABC ≌ △DEF",
                    "answers": [{"handwriting": "证明略", "is_correct": True, "right_answer": "证明过程", "analysis": ""}],
                }],
            }],
        }, resolve_profile("math", "g8"))
        proof_ans = math_res["pages"][0]["questions"][0]["answers"][0]
        self.assertIsNone(proof_ans["is_correct"])
        self.assertIs(proof_ans["ai_is_correct"], True)

    def test_english_case_and_math_unit_hints_flag_without_overwriting_verdict(self):
        en_res = apply_post_rules({
            "status": "DONE",
            "error": None,
            "pages": [{
                "questions": [{
                    "index": "1",
                    "subject": "英语",
                    "type": "填空题",
                    "title": "Fill in the blank",
                    "answers": [{"handwriting": "apple", "is_correct": False, "right_answer": "Apple.", "analysis": ""}],
                }],
            }],
        }, resolve_profile("english", "g4"))
        en_ans = en_res["pages"][0]["questions"][0]["answers"][0]
        self.assertIs(en_ans["is_correct"], False)
        self.assertTrue(en_ans["needs_review"])
        self.assertTrue(any("大小写" in f for f in en_ans["review_flags"]))

        math_res = apply_post_rules({
            "status": "DONE",
            "error": None,
            "pages": [{
                "questions": [{
                    "index": "1",
                    "subject": "数学",
                    "type": "应用题",
                    "title": "求长方形周长",
                    "answers": [{"handwriting": "12", "is_correct": False, "right_answer": "12厘米", "analysis": ""}],
                }],
            }],
        }, resolve_profile("math", "g5"))
        math_ans = math_res["pages"][0]["questions"][0]["answers"][0]
        self.assertIs(math_ans["is_correct"], False)
        self.assertTrue(math_ans["needs_review"])
        self.assertTrue(any("单位" in f for f in math_ans["review_flags"]))

    def test_normalize_essay_result_maps_suggestions_and_positions(self):
        raw = {
            "JobStatus": "DONE",
            "Angle": 0,
            "SentenceSuggests": [
                {
                    "ID": 1,
                    "Type": "词汇",
                    "SubType": "错别字",
                    "Origin": "今天天气真好，我门去公园。",
                    "Replace": "今天天气真好，我们去公园。",
                    "Message": "“我门”应为“我们”。",
                    "Positions": [{"Position": [10, 20, 210, 20, 210, 60, 10, 60]}],
                },
                {
                    "ID": 2,
                    "Type": "语句",
                    "SubType": "优美句子",
                    "Origin": "微风拂过湖面，泛起层层涟漪。",
                    "Replace": "",
                    "Message": "描写细腻生动。",
                    "Positions": [{"Position": [10, 100, 280, 100, 280, 140, 10, 140]}],
                },
                {
                    "ID": 3,
                    "Type": "篇章结构",
                    "SubType": "结构建议",
                    "Origin": "",
                    "Replace": "",
                    "Message": "结尾可以进一步点题。",
                    "Positions": [],
                },
            ],
        }
        result = marker.normalize_essay_result(raw, [("essay.png", "")], width=600, height=800, subject_label="语文")
        self.assertEqual(result["stats"], {"questions": 3, "answers": 3, "correct": 1, "wrong": 1, "partial": 0, "unknown": 1})
        questions = result["pages"][0]["questions"]
        self.assertEqual(questions[0]["answers"][0]["is_correct"], False)
        self.assertEqual(questions[0]["answers"][0]["box"], [(10, 20), (210, 20), (210, 60), (10, 60)])
        self.assertEqual(questions[1]["answers"][0]["is_correct"], True)
        self.assertIsNone(questions[2]["answers"][0]["is_correct"])


class BatchProfileExecutionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.addCleanup(self.temp.cleanup)
        self.client_patch = patch.object(batch_service.marker, "build_client", return_value=object())
        self.client_patch.start()
        self.addCleanup(self.client_patch.stop)

    def finish(self, service: BatchService, batch_id: str):
        deadline = time.monotonic() + 3
        while service.is_running(batch_id) and time.monotonic() < deadline:
            time.sleep(0.005)
        self.assertFalse(service.is_running(batch_id))

    def test_essay_batch_routes_to_essay_agent_and_invokes_secondary_reviewer(self):
        seen_profiles = []

        class SpyReviewer:
            def review(self, result, profile, image_path=None):
                seen_profiles.append((profile.subject, profile.grade, profile.engine, image_path is not None))
                result["secondary_reviewed"] = True
                return result

        service = BatchService(self.root, secondary_reviewer=SpyReviewer())
        batch_id = service.create_batch(
            "五年级记叙文",
            [("essay.png", png_bytes())],
            subject="chinese",
            grade="g5",
            task_type="essay",
        )
        essay_raw = {
            "JobStatus": "DONE",
            "SentenceSuggests": [{
                "ID": 1,
                "Type": "词汇",
                "SubType": "错别字",
                "Origin": "我门",
                "Replace": "我们",
                "Message": "修改错别字",
                "Positions": [{"Position": [10, 10, 80, 10, 80, 40, 10, 40]}],
            }],
        }
        with patch.object(batch_service.marker, "submit_essay_job", return_value=("essay-job", 1, {})) as submit_essay, \
             patch.object(batch_service.marker, "poll_essay_job", return_value=essay_raw) as poll_essay, \
             patch.object(batch_service.marker, "submit_job") as submit_q:
            service.start(batch_id)
            self.finish(service, batch_id)
            submit_essay.assert_called_once()
            poll_essay.assert_called_once()
            submit_q.assert_not_called()
            self.assertTrue(submit_essay.call_args.args[2].structure_and_content)

        page_id = service.get_batch(batch_id)["pages"][0]["id"]
        result = service.get_result(page_id)
        self.assertEqual(seen_profiles, [("chinese", "g5", "essay_mark", True)])
        self.assertTrue(result["secondary_reviewed"])
        self.assertEqual(result["profile"]["engine"], "essay_mark")
        self.assertTrue(result["pages"][0]["questions"][0]["answers"][0]["needs_review"])

    def test_math_grade_routes_cloud_args_accurately(self):
        service = BatchService(self.root)
        low_id = service.create_batch("一年级口算", [("1.png", png_bytes())], subject="math", grade="g1")
        mid_id = service.create_batch("八年级方程", [("2.png", png_bytes())], subject="math", grade="g8")

        captured = []

        def fake_submit(_client, _path, args):
            captured.append((args.step_correction, args.enable_deep_think, args.use_coord_assist, args.enable_image_crop))
            return (f"job-{len(captured)}", 1, {})

        with patch.object(batch_service, "SUBMIT_INTERVAL", 0), \
             patch.object(batch_service.marker, "submit_job", side_effect=fake_submit), \
             patch.object(batch_service.marker, "poll_job", return_value={"JobStatus": "DONE", "QuestionInfo": [{"Width": 600, "Height": 800, "ResultList": []}]}):
            service.start(low_id)
            self.finish(service, low_id)
            service.start(mid_id)
            self.finish(service, mid_id)

        self.assertEqual(captured[0], (False, False, True, False))
        self.assertEqual(captured[1], (True, True, False, False))

    def test_legacy_database_without_profile_columns_migrates_safely(self):
        db_path = self.root / "batches.sqlite3"
        with sqlite3.connect(db_path) as db:
            db.executescript("""
                CREATE TABLE batches (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, mode TEXT NOT NULL);
                CREATE TABLE pages (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, position INTEGER NOT NULL,
                    name TEXT NOT NULL, image_path TEXT, width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, job_id TEXT, error TEXT,
                    result TEXT, reviewed INTEGER NOT NULL DEFAULT 0);
                INSERT INTO batches VALUES ('legacy1', '历史批次', '2026-10-01T00:00:00+00:00', 'standard');
            """)
        service = BatchService(self.root)
        batches = service.list_batches()
        self.assertEqual(len(batches), 1)
        self.assertIsNone(batches[0]["subject"])
        self.assertIsNone(batches[0]["grade"])
        self.assertIsNone(batches[0]["subject_label"])


class GradingProfileAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1"}):
            import app.api as api_mod
            cls.api = importlib.reload(api_mod)
        auth = cls.api.app.state.auth
        admin = auth.bootstrap_admin("admin@example.com", "管理员")
        with auth._db() as db:
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
            admin_id = auth._identity(db, admin["id"])
        school = auth.create_school(admin_id, "测试学校")
        teacher = auth.create_user(admin_id, "t1@example.com", "张老师", school["id"], "teacher")
        cls.client = TestClient(cls.api.app)
        res = cls.client.post("/api/auth/login", json={"username": teacher["username"], "password": teacher["initial_password"]})
        cls.client.headers["X-CSRF-Token"] = res.json()["csrf_token"]
        res = cls.client.post("/api/auth/change-password", json={
            "current_password": teacher["initial_password"],
            "new_password": "Valid-Teacher-Password-2026!",
        })
        cls.client.headers["X-CSRF-Token"] = res.json()["csrf_token"]

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.tmp.cleanup()

    def test_options_validation_and_filtering_endpoints(self):
        opts = self.client.get("/api/grading/options")
        self.assertEqual(opts.status_code, 200)
        self.assertEqual([s["id"] for s in opts.json()["subjects"]], ["math", "chinese", "english"])

        # 缺学科或年级应返回 400
        missing = self.client.post("/api/batches", files={"files": ("a.png", png_bytes(), "image/png")})
        self.assertEqual(missing.status_code, 400)
        self.assertIn("学科", missing.json()["detail"])

        bad_combo = self.client.post(
            "/api/batches",
            data={"subject": "math", "grade": "g7", "task_type": "essay"},
            files={"files": ("a.png", png_bytes(), "image/png")},
        )
        self.assertEqual(bad_combo.status_code, 400)

        with patch.object(self.api.service, "enqueue", return_value=False):
            b1 = self.client.post(
                "/api/batches",
                data={"title": "一年级数学", "subject": "math", "grade": "g1"},
                files={"files": ("1.png", png_bytes(), "image/png")},
            )
            b2 = self.client.post(
                "/api/batches",
                data={"title": "五年级作文", "subject": "chinese", "grade": "g5", "task_type": "essay"},
                files={"files": ("2.png", png_bytes(), "image/png")},
            )
        self.assertEqual(b1.status_code, 200)
        self.assertEqual(b2.status_code, 200)

        only_math = self.client.get("/api/batches?subject=math").json()
        self.assertEqual([b["id"] for b in only_math], [b1.json()["id"]])
        self.assertEqual(only_math[0]["subject_label"], "数学")
        self.assertEqual(only_math[0]["grade_label"], "一年级")
        self.assertEqual(only_math[0]["mode"], "standard")

        only_g5 = self.client.get("/api/batches?grade=g5").json()
        self.assertEqual([b["id"] for b in only_g5], [b2.json()["id"]])
        self.assertEqual(only_g5[0]["engine"], "essay_mark")
        self.assertEqual(only_g5[0]["mode"], "essay")

        bad_filter = self.client.get("/api/batches?subject=physics")
        self.assertEqual(bad_filter.status_code, 400)

        # 保存人工复核后清除 needs_review 但保留 ai_is_correct
        page_id = self.client.get(f"/api/batches/{b1.json()['id']}").json()["pages"][0]["id"]
        sample = apply_post_rules({
            "status": "DONE",
            "revision": 0,
            "pages": [{
                "image_name": "1.png",
                "width": 600,
                "height": 800,
                "questions": [{
                    "index": "1",
                    "subject": "语文",
                    "type": "填空题",
                    "title": "看拼音写词语",
                    "answers": [{"handwriting": "春天", "is_correct": True, "right_answer": "春天", "analysis": "", "box": []}],
                }],
            }],
        }, resolve_profile("math", "g1"))
        with self.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE id=?", (json.dumps(sample, ensure_ascii=False), page_id))

        res_before = self.client.get(f"/api/pages/{page_id}/result").json()
        self.assertEqual(res_before["profile"]["grade"], "g1")
        self.assertTrue(res_before["pages"][0]["questions"][0]["answers"][0]["needs_review"])

        save = self.client.put(f"/api/pages/{page_id}/canvas", json={
            "expected_revision": 0,
            "event_id": "review-1",
            "verdicts": [{"question_index": 0, "answer_index": 0, "is_correct": False}],
        })
        self.assertEqual(save.status_code, 200)
        res_after = self.client.get(f"/api/pages/{page_id}/result").json()
        ans_after = res_after["pages"][0]["questions"][0]["answers"][0]
        self.assertIs(ans_after["is_correct"], False)
        self.assertIs(ans_after["ai_is_correct"], True)
        self.assertFalse(ans_after["needs_review"])

    def test_patch_batch_profile_updates_grade_and_recomputes_locally(self):
        with patch.object(self.api.service, "enqueue", return_value=False):
            created = self.client.post(
                "/api/batches",
                data={"title": "相似三角形误选五年级", "subject": "math", "grade": "g5"},
                files={"files": ("1.png", png_bytes(), "image/png")},
            )
        self.assertEqual(created.status_code, 200)
        batch_id = created.json()["id"]
        page_id = self.client.get(f"/api/batches/{batch_id}").json()["pages"][0]["id"]
        legacy_payload = {
            "status": "DONE",
            "revision": 2,
            "stats": {"questions": 1, "answers": 1, "correct": 0, "wrong": 0, "unknown": 1},
            "profile": resolve_profile("math", "g5").to_dict(),
            "review_summary": {"flagged_answers": 1, "escalated_to_review": 1, "subject_mismatches": 0},
            "pages": [{
                "image_name": "1.png",
                "width": 600,
                "height": 800,
                "questions": [{
                    "index": "1",
                    "subject": "数学",
                    "type": "选择题",
                    "title": "相似三角形周长比",
                    "answers": [{
                        "handwriting": "A",
                        "is_correct": None,
                        "ai_is_correct": True,
                        "needs_review": True,
                        "review_flags": ["疑似超出五年级数学课标（含初中及以上知识点），已转待复核"],
                        "right_answer": "A",
                        "analysis": "相似三角形周长比等于相似比",
                        "box": [],
                    }],
                }],
            }],
        }
        with self.api.service._db() as db:
            db.execute(
                "UPDATE pages SET status='done', result=? WHERE id=?",
                (json.dumps(legacy_payload, ensure_ascii=False), page_id),
            )

        bad_grade = self.client.patch(f"/api/batches/{batch_id}/profile", json={"grade": "g12"})
        self.assertEqual(bad_grade.status_code, 400)

        with patch.object(batch_service.marker, "submit_job") as submit_mock:
            patched = self.client.patch(f"/api/batches/{batch_id}/profile", json={"grade": "g9"})
            submit_mock.assert_not_called()
        self.assertEqual(patched.status_code, 200)
        body = patched.json()
        self.assertEqual(body["updated_pages"], 1)
        self.assertEqual(body["batch"]["grade"], "g9")
        self.assertEqual(body["batch"]["grade_label"], "九年级")
        self.assertEqual(body["profile"]["grade"], "g9")

        reloaded = self.client.get(f"/api/pages/{page_id}/result").json()
        self.assertEqual(reloaded["revision"], 3)
        self.assertEqual(reloaded["profile"]["grade"], "g9")
        self.assertEqual(reloaded["stats"]["correct"], 1)
        self.assertEqual(reloaded["stats"]["unknown"], 0)
        ans = reloaded["pages"][0]["questions"][0]["answers"][0]
        self.assertIs(ans["is_correct"], True)
        self.assertFalse(ans.get("needs_review"))
        self.assertFalse(ans.get("review_flags"))


if __name__ == "__main__":
    unittest.main()
