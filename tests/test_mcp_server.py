"""MCP Server：Streamable HTTP（/mcp，个人 Token 鉴权）与 stdio 两种传输下的 Tools / Resources。"""
import importlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

EXPECTED_TOOLS = {"submit_homework", "list_batches", "get_batch", "get_page", "get_batch_result", "list_mistakes",
                  "get_learning_report", "retry_page", "list_classes", "get_student_profile", "search_materials",
                  "read_material", "create_lesson_plan", "create_parent_notice"}
EXPECTED_RESOURCES = {"teacher-work://batches", "teacher-work://batches/{batch_id}", "teacher-work://batches/{batch_id}/result",
                      "teacher-work://batches/{batch_id}/report", "teacher-work://batches/{batch_id}/images",
                      "teacher-work://classes", "teacher-work://students/{student_id}/profile"}


def rpc(client: TestClient, method: str, params: dict | None = None, id_: int | None = 1):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": id_, "method": method, **({"params": params} if params else {})},
                       headers={"Accept": "application/json, text/event-stream"})


def call(client: TestClient, name: str, arguments: dict | None = None):
    body = rpc(client, "tools/call", {"name": name, "arguments": arguments or {}}).json()
    if "error" in body:
        raise AssertionError(body["error"])
    result = body["result"]
    text = result["content"][0]["text"]
    return result.get("isError", False), text


class AllowedHostsTests(unittest.TestCase):
    def test_default_hosts_cover_any_port(self):
        from app.mcp_server import allowed_hosts
        with patch.dict(os.environ, {"TEACHER_PUBLIC_ORIGIN": "", "TEACHER_MCP_ALLOWED_HOSTS": ""}):
            hosts = allowed_hosts()
        for entry in ("localhost", "localhost:*", "127.0.0.1:*", "[::1]:*"):
            self.assertIn(entry, hosts)
        self.assertNotIn("::1", hosts)

    def test_origin_and_explicit_port_entries(self):
        from app.mcp_server import allowed_hosts
        with patch.dict(os.environ, {"TEACHER_PUBLIC_ORIGIN": "https://teacher.example.com", "TEACHER_MCP_ALLOWED_HOSTS": "api.example.com:8443, staging.example.com"}):
            hosts = allowed_hosts()
        self.assertIn("teacher.example.com:*", hosts)
        self.assertIn("api.example.com:8443", hosts)
        self.assertNotIn("api.example.com:8443:*", hosts)  # 写了端口就只认这个端口
        self.assertIn("staging.example.com:*", hosts)


class MCPHTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        with patch.dict(os.environ, {"TEACHER_WORK_DATA_DIR": cls.tmp.name, "TEACHER_INSECURE_LOCAL_COOKIE": "1",
                                     "TEACHER_MCP_ALLOWED_HOSTS": "testserver"}):
            cls.api = importlib.reload(importlib.import_module("app.api"))
        cls.auth = cls.api.app.state.auth
        admin = cls.auth.bootstrap_admin("platform@example.com", "平台管理员")
        with cls.auth._db() as db:
            identity = cls.auth._identity(db, admin["id"])
            db.execute("UPDATE auth_users SET must_change_password=0 WHERE id=?", (admin["id"],))
        with cls.auth._db() as db:
            identity = cls.auth._identity(db, admin["id"])
        school = cls.auth.create_school(identity, "甲学校")
        cls.teacher = cls.auth.create_user(identity, "a@example.com", "甲老师", school["id"], "teacher")
        session = TestClient(cls.api.app)
        r = session.post("/api/auth/login", json={"username": cls.teacher["username"], "password": cls.teacher["initial_password"]})
        session.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        r = session.post("/api/auth/change-password", json={"current_password": cls.teacher["initial_password"], "new_password": "Long-synthetic-password-123!"})
        session.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        cls.full_token = session.post("/api/auth/tokens", json={"name": "mcp", "scopes": ["grading:read", "grading:write", "report:read"]}).json()["token"]
        cls.read_token = session.post("/api/auth/tokens", json={"name": "ro", "scopes": ["grading:read"]}).json()["token"]
        cls.client = TestClient(cls.api.app)
        cls.client.__enter__()  # 跑 lifespan，启动 MCP 会话管理器

    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None, None, None)
        cls.tmp.cleanup()

    def use_token(self, token: str | None = "full"):
        self.client.headers.pop("Authorization", None)
        if token == "full":
            self.client.headers["Authorization"] = f"Bearer {self.full_token}"
        elif token == "read":
            self.client.headers["Authorization"] = f"Bearer {self.read_token}"

    def png_b64(self) -> str:
        import base64
        out = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(out, "PNG")
        return base64.b64encode(out.getvalue()).decode()

    def test_1_authentication_and_handshake(self):
        self.use_token(None)
        denied = rpc(self.client, "tools/list")
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(denied.headers["WWW-Authenticate"], "Bearer")
        self.assertIn("未授权", denied.json()["error"]["message"])
        self.assertEqual(self.client.get("/mcp", headers={"Accept": "text/event-stream"}).status_code, 401)
        self.client.headers["Authorization"] = "Bearer twt_deadbeef_nope"
        self.assertEqual(rpc(self.client, "tools/list").status_code, 401)
        self.use_token()
        self.assertEqual(self.client.get("/mcp", headers={"Accept": "text/event-stream"}).status_code, 405)
        init = rpc(self.client, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "0"}})
        self.assertEqual(init.status_code, 200, init.text)
        self.assertEqual(init.headers["content-type"], "application/json")
        result = init.json()["result"]
        self.assertEqual(result["serverInfo"]["name"], "teacher-work")
        self.assertIn("tools", result["capabilities"])
        # 文档与 Nginx 写的都是 POST /mcp：必须直接命中，不能 307 到 /mcp/（精确匹配的 location 接不住）
        direct = self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "0"}}},
            headers={"Accept": "application/json, text/event-stream"}, follow_redirects=False)
        self.assertEqual(direct.status_code, 200, direct.text)
        # Host 带端口（本机 127.0.0.1:8765、Vite 的 localhost:5173）也在白名单内，不能 421
        with_port = self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 3, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "0"}}},
            headers={"Host": "127.0.0.1:8765", "Accept": "application/json, text/event-stream"}, follow_redirects=False)
        self.assertEqual(with_port.status_code, 200, with_port.text)
        self.assertIn("resources", result["capabilities"])
        self.assertIn("submit_homework", result["instructions"])
        self.assertEqual(rpc(self.client, "ping").json()["result"], {})

    def test_2_lists_tools_and_resources_with_schemas(self):
        self.use_token()
        tools = rpc(self.client, "tools/list").json()["result"]["tools"]
        self.assertEqual({t["name"] for t in tools}, EXPECTED_TOOLS)
        submit = next(t for t in tools if t["name"] == "submit_homework")
        self.assertEqual(submit["inputSchema"]["type"], "object")
        self.assertIn("images_base64", submit["inputSchema"]["properties"])
        resources = rpc(self.client, "resources/list").json()["result"]
        templates = rpc(self.client, "resources/templates/list").json()["result"]
        self.assertEqual({r["uri"] for r in resources["resources"]} | {t["uriTemplate"] for t in templates["resourceTemplates"]},
                         EXPECTED_RESOURCES)
        self.assertTrue(all(r["mimeType"] == "application/json" for r in resources["resources"]))

    def test_3_grading_workflow_over_http(self):
        self.use_token()
        with patch.object(self.api.service, "enqueue", return_value=False):
            failed, text = call(self.client, "submit_homework", {"title": "第三单元", "subject": "math", "grade": "g7"})
            self.assertTrue(failed)
            self.assertIn("images_base64", text)
            failed, text = call(self.client, "submit_homework", {"title": "第三单元", "subject": "math", "grade": "g7",
                                                                 "images_base64": [self.png_b64()]})
        self.assertFalse(failed, text)
        batch_id = json.loads(text)["batch_id"]
        failed, text = call(self.client, "get_batch", {"batch_id": batch_id})
        self.assertFalse(failed, text)
        batch = json.loads(text)
        self.assertEqual((batch["status"], batch["total"]), ("pending", 1))
        page_id = batch["pages"][0]["id"]
        self.assertTrue(batch["pages"][0]["marked_image_url"].endswith(f"/api/v1/pages/{page_id}/marked"))
        failed, text = call(self.client, "list_batches", {"limit": 5})
        self.assertEqual(json.loads(text)[0]["id"], batch_id)

        done = {"status": "DONE", "revision": 0, "schema_version": 1, "stats": {}, "pages": [{"width": 8, "height": 8, "questions": [
            {"index": "3", "type": "解答题", "title": "3. 解方程 $2x+1=5$", "knowledge_points": ["一元一次方程"], "right_answer": "x=2",
             "answers": [{"handwriting": "x=3", "is_correct": False, "right_answer": "x=2", "analysis": "", "box": []}]}]}]}
        with self.api.service._db() as db:
            db.execute("UPDATE pages SET status='done', result=? WHERE id=?", (json.dumps(done), page_id))
        failed, text = call(self.client, "get_batch_result", {"batch_id": batch_id})
        self.assertFalse(failed, text)
        result = json.loads(text)
        self.assertEqual(result["result"]["schema_version"], 1)
        self.assertEqual(result["result"]["stats"]["wrong"], 1)
        self.assertNotIn("image_data_url", json.dumps(result))
        failed, text = call(self.client, "get_page", {"page_id": page_id})
        self.assertEqual(len(json.loads(text)["result"]["pages"][0]["questions"]), 1)
        failed, text = call(self.client, "list_mistakes", {"batch_id": batch_id})
        mistakes = json.loads(text)
        self.assertEqual(mistakes["count"], 1)
        self.assertEqual(mistakes["mistakes"][0]["handwriting"], "x=3")
        self.assertEqual(mistakes["mistakes"][0]["knowledge_points"], ["一元一次方程"])
        failed, text = call(self.client, "get_learning_report", {"batch_id": batch_id})
        report = json.loads(text)
        self.assertEqual(report["schema_version"], 1)
        self.assertEqual(report["review_checklist"][0]["index"], "3")
        self.assertNotIn("examples", report["review_checklist"][0])
        self.assertTrue(report["recommendations"])

        failed, text = call(self.client, "create_lesson_plan", {"batch_id": batch_id, "duration": 40})
        self.assertFalse(failed, text)
        plan = json.loads(text)
        self.assertIn("教学目标", plan["text"])
        self.assertTrue(plan["material_id"])
        failed, text = call(self.client, "create_parent_notice", {"batch_id": batch_id, "style": "brief"})
        self.assertFalse(failed, text)
        self.assertIn("已批改完成", json.loads(text)["text"])
        failed, text = call(self.client, "search_materials", {"query": "讲评课"})
        self.assertEqual(len(json.loads(text)), 1)
        failed, text = call(self.client, "read_material", {"material_id": plan["material_id"]})
        self.assertEqual(json.loads(text)["body"], plan["text"])

        # Resources：批次状态、结果、留痕图地址
        body = rpc(self.client, "resources/read", {"uri": f"teacher-work://batches/{batch_id}"}).json()["result"]
        self.assertEqual(json.loads(body["contents"][0]["text"])["status"], "done")
        body = rpc(self.client, "resources/read", {"uri": f"teacher-work://batches/{batch_id}/result"}).json()["result"]
        self.assertEqual(json.loads(body["contents"][0]["text"])["schema_version"], 1)
        body = rpc(self.client, "resources/read", {"uri": f"teacher-work://batches/{batch_id}/images"}).json()["result"]
        images = json.loads(body["contents"][0]["text"])
        self.assertEqual(images["pages"][0]["page_id"], page_id)
        self.assertTrue(images["zip_url"].endswith(f"/api/v1/batches/{batch_id}/export/images.zip"))
        body = rpc(self.client, "resources/read", {"uri": "teacher-work://batches"}).json()["result"]
        self.assertEqual(json.loads(body["contents"][0]["text"])[0]["id"], batch_id)
        self.__class__.batch_id, self.__class__.page_id = batch_id, page_id

    def test_4_tool_level_scopes_and_errors(self):
        self.use_token("read")
        failed, text = call(self.client, "submit_homework", {"title": "t", "images_base64": [self.png_b64()]})
        self.assertTrue(failed)
        self.assertIn("缺少权限 grading:write", text)
        failed, text = call(self.client, "get_batch_result", {"batch_id": self.batch_id})
        self.assertTrue(failed)
        self.assertIn("缺少权限 report:read", text)
        failed, text = call(self.client, "get_batch", {"batch_id": self.batch_id})
        self.assertFalse(failed, text)
        failed, text = call(self.client, "get_batch", {"batch_id": "nope"})
        self.assertTrue(failed)
        self.assertIn("不存在", text)
        self.use_token()
        with patch.object(self.api.service, "enqueue", return_value=False):
            failed, text = call(self.client, "retry_page", {"page_id": self.page_id})
        self.assertFalse(failed, text)
        self.assertEqual(json.loads(text)["batch_id"], self.batch_id)
        self.assertEqual(json.loads(text)["status"], "queued")


class MCPStdioTests(unittest.TestCase):
    def test_stdio_entry_point_speaks_json_rpc(self):
        """真实子进程：python -m app.mcp_stdio，按行读 JSON-RPC，身份来自环境变量。"""
        tmp = tempfile.TemporaryDirectory()
        try:
            env = {**os.environ, "TEACHER_WORK_DATA_DIR": tmp.name, "TEACHER_MCP_SCHOOL_ID": "", "TEACHER_MCP_OWNER_USER_ID": "",
                   "PYTHONPATH": str(Path(__file__).resolve().parent.parent)}
            messages = [
                {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                                                                                 "clientInfo": {"name": "t", "version": "0"}}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_batches", "arguments": {}}},
                {"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "teacher-work://classes"}},
            ]
            import queue
            import threading
            proc = subprocess.Popen([sys.executable, "-m", "app.mcp_stdio"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, text=True, env=env)
            out: "queue.Queue[str]" = queue.Queue()
            threading.Thread(target=lambda: [out.put(line) for line in proc.stdout], daemon=True).start()
            for message in messages:
                proc.stdin.write(json.dumps(message) + "\n")
            proc.stdin.flush()
            replies = {}
            deadline = time.monotonic() + 30
            wanted = {1, 2, 3, 4}
            while wanted and time.monotonic() < deadline:
                line = out.get(timeout=30)
                payload = json.loads(line)
                if "id" in payload:
                    replies[payload["id"]] = payload
                    wanted.discard(payload["id"])
            proc.stdin.close()
            proc.wait(timeout=30)
        finally:
            tmp.cleanup()

    def test_in_memory_session_enforces_scope_by_identity(self):
        import asyncio
        from mcp.shared.memory import create_connected_server_and_client_session
        from app.mcp_server import build_mcp, current_identity
        from app.auth import Identity
        tmp = tempfile.TemporaryDirectory()
        try:
            from app.batch_service import BatchService
            from app.materials import MaterialStore
            from app.roster import RosterService
            from app.usage import UsageService
            service = BatchService(Path(tmp.name) / "work", secondary_reviewer=None)
            roster = RosterService(service.db_path, combined_result=service.combined_result, image_bytes=service.page_image_bytes)
            mcp = build_mcp(service, roster, MaterialStore(service.db_path), UsageService(service.db_path))

            # 身份必须在会话建立前放进 contextvar：服务端任务在创建时复制上下文
            current_identity.set(Identity("u1", "u", "老师", "teacher", "s1", "校", False, token_id="t", token_scopes=("grading:read",)))

            async def run():
                async with create_connected_server_and_client_session(mcp._mcp_server) as session:
                    tools = await session.list_tools()
                    self.assertEqual({t.name for t in tools.tools}, EXPECTED_TOOLS)
                    # 只读 Token：读操作放行，写操作在 Tool 层被拒绝
                    result = await session.call_tool("list_batches", {})
                    self.assertFalse(result.isError)
                    result = await session.call_tool("submit_homework", {"title": "t", "images_base64": ["AAAA"]})
                    self.assertTrue(result.isError)
                    self.assertIn("缺少权限 grading:write", result.content[0].text)
            asyncio.run(run())
        finally:
            current_identity.set(None)
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main()
