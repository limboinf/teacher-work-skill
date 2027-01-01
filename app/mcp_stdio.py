"""MCP stdio 入口：`python -m app.mcp_stdio`，本地直连数据目录。

身份用环境变量指定（都留空 = 单租户全量）：
  TEACHER_MCP_SCHOOL_ID / TEACHER_MCP_OWNER_USER_ID
其余与 Web 服务相同：TEACHER_WORK_DATA_DIR、腾讯 OCR 密钥等来自 .env。

注意：stdio 模式下批改 worker 跑在这个进程里；如果 Web 服务正用同一个数据目录，
文件锁会让任务排队等 Web 服务空闲，远程场景请用 Streamable HTTP（/mcp）。
"""
from __future__ import annotations

import os
from pathlib import Path

from .batch_service import BatchService
from .homework_marker import load_dotenv
from .llm_review import reviewer_from_env
from .materials import MaterialStore
from .mcp_server import build_mcp
from .roster import RosterService
from .usage import UsageService


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    load_dotenv(root / ".env")
    data_root = Path(os.environ.get("TEACHER_WORK_DATA_DIR", root / "reports" / "workbench"))
    service = BatchService(data_root, secondary_reviewer=reviewer_from_env())
    roster = RosterService(service.db_path, combined_result=service.combined_result, image_bytes=service.page_image_bytes)
    mcp = build_mcp(service, roster, MaterialStore(service.db_path), UsageService(service.db_path))
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
