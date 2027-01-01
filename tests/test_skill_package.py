"""teacher-work Skill 包：SKILL.md 规范、本地模式命令、远程模式（真实 HTTP 到 /api/v1）、缺配置时的指引。"""
import importlib
import io
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SKILL = ROOT / "skills" / "teacher-work"
SCRIPT = SKILL / "scripts" / "teacher_work.py"


def png_bytes() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (8, 8), "white").save(out, "PNG")
    return out.getvalue()


def load_script():
    spec = importlib.util.spec_from_file_location("teacher_work", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def synth_result(handwriting: str, correct, point: str = "一元一次方程") -> str:
    return json.dumps({"status": "DONE", "revision": 0, "schema_version": 1, "stats": {}, "pages": [{"width": 8, "height": 8, "questions": [
        {"index": "3", "type": "解答题", "title": "3. 解方程 $2x+1=5$", "knowledge_points": [point], "right_answer": "x=2",
         "answers": [{"handwriting": handwriting, "is_correct": correct, "right_answer": "x=2", "analysis": "", "box": []}]}]}]})


class SkillPackageLayoutTests(unittest.TestCase):
    def test_skill_md_follows_agent_skills_spec(self):
        text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        match = re.match(r"^---\n(.*?)\n---\n", text, re.S)
        self.assertIsNotNone(match, "SKILL.md 需要 YAML frontmatter")
        front = match.group(1)
        self.assertIn("name: teacher-work", front)
        self.assertRegex(front, r"description: .{40,}")
        self.assertEqual(SKILL.name, "teacher-work")
        for rel in ("scripts/teacher_work.py", "references/io-schemas.md", "references/installation.md", "references/mcp-tools.md",
                    "schemas/result.schema.json", "schemas/report.schema.json"):
            self.assertTrue((SKILL / rel).is_file(), rel)
        versions = json.loads((SKILL / "schemas" / "versions.json").read_text())
        self.assertEqual(versions, {"result": 1, "report": 1})
        for name in ("result", "report"):
            schema = json.loads((SKILL / "schemas" / f"{name}.schema.json").read_text())
            self.assertEqual(schema["$schema"], "http://json-schema.org/draft-07/schema#")


class SkillLocalModeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.env = {"TEACHER_WORK_DATA_DIR": str(Path(self.tmp.name) / "data"), "TEACHER_WORK_BASE_URL": "", "TEACHER_WORK_TOKEN": "",
                    "TEACHER_MCP_ALLOWED_HOSTS": "testserver"}
        self.patches = [patch.dict(os.environ, self.env), patch.dict(os.environ, {"TENCENTCLOUD_SECRET_ID": "", "TENCENTCLOUD_SECRET_KEY": ""})]
        for p in self.patches:
            p.start()
        self.module = load_script()
        self.out = Path(self.tmp.name) / "out"
        self.redirect = patch("sys.stdout", new_callable=io.StringIO)
        self.stdout = self.redirect.start()

    def tearDown(self):
        self.redirect.stop()
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def run_cmd(self, *argv) -> tuple[int, dict]:
        code = self.module.main([str(a) for a in argv])
        lines = [line for line in self.stdout.getvalue().splitlines() if line.strip()]
        return code, json.loads(lines[-1])

    def make_batch(self, api, results: list[str], title="第三单元") -> str:
        batch_id = api.service.create_batch(title, [(f"p{i}.png", png_bytes()) for i in range(len(results))], subject="math", grade="g7")
        with api.service._db() as db:
            for i, result in enumerate(results):
                db.execute("UPDATE pages SET status='done', result=? WHERE batch_id=? AND position=?", (result, batch_id, i))
        return batch_id

    def test_schema_status_result_summary_drafts(self):
        code, out = self.run_cmd("schema", "--out", self.out / "schemas")
        self.assertEqual((code, out["ok"]), (0, True))
        self.assertTrue((self.out / "schemas" / "result.schema.json").is_file())

        api = self.module.backend()
        b1 = self.make_batch(api, [synth_result("x=3", False), synth_result("x=2", True, point="合并同类项")], title="第一单元")
        b2 = self.make_batch(api, [synth_result("x=5", False)], title="第二单元")

        code, out = self.run_cmd("status", b1)
        self.assertEqual((code, out["ok"], out["status"], out["total"]), (0, True, "done", 2))

        code, out = self.run_cmd("result", b1, "--out", self.out / "r1")
        self.assertEqual(code, 0, out)
        result = json.loads((self.out / "r1" / "result.json").read_text())
        self.assertEqual(result["schema_version"], 1)
        self.assertEqual(result["result"]["stats"]["wrong"], 1)
        self.assertNotIn("image_data_url", json.dumps(result))
        report = json.loads((self.out / "r1" / "report.json").read_text())
        self.assertEqual(report["mistakes"][0]["knowledge_point"], "一元一次方程")
        md = (self.out / "r1" / "report.md").read_text()
        self.assertIn("学情报告", md)
        self.assertIn("讲评清单", md)
        self.assertTrue((self.out / "r1" / "summary.md").is_file())

        code, out = self.run_cmd("summary", b1, b2, "--out", self.out / "s")
        self.assertEqual(code, 0, out)
        summary = json.loads((self.out / "s" / "summary.json").read_text())
        self.assertEqual(summary["totals"]["batches"], 2)
        self.assertEqual(summary["totals"]["wrong"], 2)
        self.assertEqual([p["name"] for p in summary["knowledge_points"][:2]], ["一元一次方程", "合并同类项"])
        self.assertEqual(summary["knowledge_points"][0]["batches"], ["第一单元", "第二单元"])
        self.assertIn("错题学情汇总（2 次作业）", (self.out / "s" / "summary.md").read_text())

        code, out = self.run_cmd("drafts", b1, "--out", self.out / "d", "--style", "brief")
        self.assertEqual(code, 0, out)
        self.assertIn("教学目标", (self.out / "d" / "lesson_plan.md").read_text())
        notice = (self.out / "d" / "notice.txt").read_text()
        self.assertIn("已批改完成", notice)
        self.assertEqual(out["weak_points"], ["一元一次方程"])

    def test_grade_without_keys_gives_guidance_not_mock(self):
        folder = Path(self.tmp.name) / "photos"
        folder.mkdir()
        (folder / "a.png").write_bytes(png_bytes())
        code, out = self.run_cmd("grade", folder, "--title", "t", "--wait", "--out", self.out)
        self.assertEqual(code, 3)
        self.assertFalse(out["ok"])
        self.assertIn("TENCENTCLOUD_SECRET_ID", out["error"])
        self.assertIn("TEACHER_WORK_TOKEN", out["error"])

    def test_partial_config_is_rejected(self):
        with patch.dict(os.environ, {"TEACHER_WORK_BASE_URL": "https://x.example"}):
            code, out = self.run_cmd("status", "b")
        self.assertEqual(code, 3)
        self.assertIn("同时设置", out["error"])

    def test_usage_error_for_missing_files(self):
        code, out = self.run_cmd("grade", Path(self.tmp.name) / "empty", "--out", self.out)
        self.assertEqual(code, 3)
        self.assertIn("没有找到", out["error"])


class SkillRemoteModeTests(unittest.TestCase):
    """真实 HTTP：起 uvicorn 跑完整服务，用子进程跑 Skill 脚本（远程模式）。"""

    @classmethod
    def setUpClass(cls):
        import uvicorn
        cls.tmp = tempfile.TemporaryDirectory()
        cls.env_patch = patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1",
                                                "TEACHER_MCP_ALLOWED_HOSTS": "127.0.0.1,localhost",
                                                # 测试进程里绝不能真调云端：清空密钥，批改 worker 会直接以「缺密钥」失败
                                                "TENCENTCLOUD_SECRET_ID": "", "TENCENTCLOUD_SECRET_KEY": ""})
        cls.env_patch.start()
        cls.api = importlib.reload(importlib.import_module("app.api"))
        # 服务端不跑批改 worker：批次停在 pending，由测试写入结果（必须在 reload 之后 patch 新实例）
        cls.enqueue_patch = patch.object(cls.api.service, "enqueue", return_value=False)
        cls.enqueue_patch.start()
        auth = cls.api.app.state.auth
        admin = auth.bootstrap_admin("platform@example.com", "平台管理员")
        with auth._db() as db:
            identity = auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with auth._db() as db:
            identity = auth._identity(db, admin["id"])
        school = auth.create_school(identity, "甲学校")
        cls.teacher = auth.create_user(identity, "a@example.com", "甲老师", school["id"], "teacher")
        with auth._db() as db:
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (cls.teacher["id"],))
        with auth._db() as db:
            actor = auth._identity(db, cls.teacher["id"])
        cls.token = auth.create_token(actor, "skill", ["grading:read", "grading:write", "report:read"], None)["token"]
        cls.read_only = auth.create_token(actor, "ro", ["grading:read"], None)["token"]
        cls.port = cls.free_port()
        config = uvicorn.Config(cls.api.app, host="127.0.0.1", port=cls.port, log_level="error", lifespan="on")
        cls.server = uvicorn.Server(config)
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()
        for _ in range(100):
            if cls.server.started:
                break
            time.sleep(0.1)
        assert cls.server.started, "uvicorn 没有启动"

    @staticmethod
    def free_port() -> int:
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(timeout=10)
        cls.enqueue_patch.stop()
        cls.env_patch.stop()
        cls.tmp.cleanup()

    def run_cli(self, *argv, token: str | None = None) -> tuple[int, dict, str]:
        env = {k: v for k, v in os.environ.items() if k.lower() not in {"http_proxy", "https_proxy", "all_proxy"}}
        env.update(TEACHER_WORK_BASE_URL=f"http://127.0.0.1:{self.port}", TEACHER_WORK_TOKEN=token or self.token,
                   NO_PROXY="127.0.0.1,localhost", PYTHONPATH=str(ROOT))
        proc = subprocess.run([sys.executable, str(SCRIPT), *map(str, argv)], capture_output=True, text=True, timeout=120, env=env,
                              cwd=self.tmp.name)
        lines = [line for line in proc.stdout.splitlines() if line.strip()]
        return proc.returncode, (json.loads(lines[-1]) if lines else {}), proc.stderr

    def test_remote_workflow_against_real_server(self):
        folder = Path(self.tmp.name) / "photos"
        folder.mkdir()
        (folder / "张三-1.png").write_bytes(png_bytes())
        code, out, err = self.run_cli("grade", folder, "--title", "第三单元", "--subject", "math", "--grade", "g7", "--out", "reports")
        self.assertEqual(code, 0, err)
        self.assertTrue(out["ok"], out)
        batch_id = out["batch_id"]
        self.assertEqual(out["pages"], 1)
        code, out, err = self.run_cli("status", batch_id)
        self.assertEqual((code, out["status"], out["total"]), (0, "pending", 1), out)
        # 写入识别结果（不请求云端）
        with self.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE batch_id=?", (synth_result("x=3", False), batch_id))
        code, out, err = self.run_cli("status", batch_id)
        self.assertEqual(out["status"], "done")
        code, out, err = self.run_cli("result", batch_id, "--out", "reports/r")
        self.assertEqual(code, 0, err)
        report = json.loads((Path(self.tmp.name) / "reports" / "r" / "report.json").read_text())
        self.assertEqual(report["mistakes"][0]["knowledge_point"], "一元一次方程")
        self.assertTrue((Path(self.tmp.name) / "reports" / "r" / "report.md").is_file())
        self.assertIn("讲评清单", (Path(self.tmp.name) / "reports" / "r" / "report.md").read_text())
        code, out, err = self.run_cli("summary", batch_id, "--out", "reports/summary")
        self.assertEqual(code, 0, err)
        self.assertEqual(out["top_points"], ["一元一次方程"])
        code, out, err = self.run_cli("drafts", batch_id, "--out", "reports/drafts")
        self.assertEqual(code, 0, err)
        self.assertIn("教学目标", (Path(self.tmp.name) / "reports" / "drafts" / "lesson_plan.md").read_text())
        code, out, err = self.run_cli("schema", "--out", "schemas")
        self.assertEqual((code, out["versions"]["result"]), (0, 1))

    def test_remote_errors_are_actionable(self):
        code, out, err = self.run_cli("status", "nope")
        self.assertEqual(code, 4)
        self.assertIn("404", out["error"])
        code, out, err = self.run_cli("drafts", "any", token=self.read_only)
        self.assertEqual(code, 4)
        self.assertIn("403", out["error"])
        self.assertIn("缺少权限", out["error"])
        code, out, err = self.run_cli("status", "x", token="twt_deadbeef_nope")
        self.assertEqual(code, 4)
        self.assertIn("重新创建", out["error"])


if __name__ == "__main__":
    unittest.main()
