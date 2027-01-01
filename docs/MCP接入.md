# MCP 接入：让 Codex / Claude / WorkBuddy 直接操作作业批改台

批改台内置一个 MCP（Model Context Protocol）Server，把提交批改、查进度、取结果与错题、生成学情摘要、重试失败页、查班级学情、检索资料库、生成讲评课教案与家校通报草稿，都做成标准 Tools / Resources。同一套服务层、同一套个人 Token 权限。

```mermaid
flowchart LR
    A[Codex / Claude Code / WorkBuddy] -- JSON-RPC --> T{传输}
    T -- stdio --> S[python -m app.mcp_stdio<br/>本地直连数据目录]
    T -- Streamable HTTP<br/>POST /mcp --> W[Web 服务<br/>个人 Token 鉴权]
    S & W --> L[同一套 Tools / Resources]
    L --> B[批次 / 结果 / 报告 / 名单 / 资料库]
```

## 两种传输怎么选

| | stdio（本地直连） | Streamable HTTP（远程鉴权） |
|---|---|---|
| 地址 | `python -m app.mcp_stdio` | `https://你的域名/mcp` |
| 鉴权 | 环境变量指定身份 | `Authorization: Bearer twt_…`（设置页「账号安全 → API Token」创建） |
| 数据 | 读写 `TEACHER_WORK_DATA_DIR` | 走 Web 服务，多租户隔离与 Web 一致 |
| 适合 | 本机跑、离线、开发调试 | 服务器部署、多人使用、Agent 在云端 |
| 注意 | 批改 worker 跑在这个进程里；若 Web 服务正用同一数据目录，任务会排队等它空闲，远程请用 HTTP | 服务端只收 POST（无状态模式）；`Host` 需在白名单 |

HTTP 模式的 Host 白名单（防 DNS 重绑定）默认含 `localhost / 127.0.0.1 / [::1]`（任意端口，本机 `127.0.0.1:8765`、Vite 的 `localhost:5173` 都能直连），部署时二选一：设置 `TEACHER_PUBLIC_ORIGIN=https://你的域名`，或 `TEACHER_MCP_ALLOWED_HOSTS=你的域名`（逗号分隔；不带端口的条目匹配任意端口，要限定端口就写 `host:port`）。`POST /mcp` 与 `POST /mcp/` 都可以。

## Tools（14 个）

| Tool | 做什么 | Token 权限 |
|---|---|---|
| `submit_homework(title, files?, images_base64?, subject?, grade?, task_type?, essay_full_score?, step_correction?)` | 提交批改。`files` 是本地路径（stdio），`images_base64` 是图片内容（HTTP） | `grading:write` |
| `list_batches(limit)` / `get_batch(batch_id)` / `get_page(page_id)` | 批次列表、批次与逐页进度、单页结果 | `grading:read`；`get_page` 要 `report:read` |
| `get_batch_result(batch_id)` | 整批结构化结果（带 `schema_version`，不含图片内容，只给图片地址） | `report:read` |
| `list_mistakes(batch_id)` | 错题列表：题号、题干、学生写法、正确答案、知识点、批语；错因统计 | `report:read` |
| `get_learning_report(batch_id)` | 学情 / 讲评摘要：得分率、逐题对错、知识点掌握、讲评清单与建议 | `report:read` |
| `retry_page(page_id, allow_resubmit=False)` | 重试失败页；重新提交云端（可能再次计费）要显式 `allow_resubmit=True` | `grading:write` |
| `list_classes()` / `get_student_profile(student_id)` | 班级列表、学生学情档案 | `grading:read` / `report:read` |
| `search_materials(query, kind?, limit)` / `read_material(material_id)` | 检索 / 读取个人资料库 | `report:read` |
| `create_lesson_plan(batch_id, duration)` | 基于讲评清单生成讲评课教案草稿，自动存入资料库 | `grading:write` |
| `create_parent_notice(batch_id, style, include_praise, include_missing_names)` | 生成班级通报草稿（只生成，不代发；默认不点名未交学生） | `grading:write` |

推荐流程：`submit_homework` → 轮询 `get_batch` 直到 `status ∈ {done, partial, failed}` → `get_batch_result` / `list_mistakes` / `get_learning_report` → 需要时 `create_lesson_plan`。

## Resources（URI）

| URI | 内容 |
|---|---|
| `teacher-work://batches` | 全部批次 |
| `teacher-work://batches/{batch_id}` | 批次状态与逐页进度 |
| `teacher-work://batches/{batch_id}/result` | 合并后的批改结果 JSON |
| `teacher-work://batches/{batch_id}/report` | 学情报告 JSON |
| `teacher-work://batches/{batch_id}/images` | 留痕图地址：每页原图 / 留痕图 URL 与整批 ZIP |
| `teacher-work://classes` · `teacher-work://students/{student_id}/profile` | 班级、学生档案 |

资源里的图片 URL 需要带同一个 Token 请求（`Authorization: Bearer …`）。

## 客户端配置示例

**Claude Code**（HTTP）

```bash
claude mcp add --transport http teacher-work https://你的域名/mcp \
  --header "Authorization: Bearer twt_xxx"
```

Claude Code（stdio，本机）

```bash
claude mcp add teacher-work -- python -m app.mcp_stdio
```

**Codex**（`~/.codex/config.toml`）

```toml
[mcp_servers.teacher-work]
url = "https://你的域名/mcp"
http_headers = { Authorization = "Bearer twt_xxx" }   # 或用 bearer_token_env_var = "TEACHER_WORK_TOKEN"

# stdio 版本：
# [mcp_servers.teacher-work]
# command = "python"
# args = ["-m", "app.mcp_stdio"]
# env = { TEACHER_MCP_SCHOOL_ID = "", TEACHER_MCP_OWNER_USER_ID = "" }
```

**WorkBuddy / 通用 `mcpServers` JSON**（Cursor、Continue、Cline 等同格式）

```json
{
  "mcpServers": {
    "teacher-work": {
      "url": "https://你的域名/mcp",
      "headers": { "Authorization": "Bearer twt_xxx" }
    },
    "teacher-work-local": {
      "command": "python",
      "args": ["-m", "app.mcp_stdio"],
      "cwd": "/path/to/teacher-work-skill",
      "env": { "TEACHER_WORK_DATA_DIR": "reports/workbench" }
    }
  }
}
```

**环境变量（stdio 模式）**：`TEACHER_MCP_SCHOOL_ID` 与 `TEACHER_MCP_OWNER_USER_ID` 同时设置时只能看到该老师的批次；都留空即单租户全量。OCR 密钥等仍从项目 `.env` 读取。

## 权限与边界

- 连接 HTTP 端点的门槛是 `grading:read`；每个 Tool 内部再按上表判定，缺权限会以 Tool 错误返回（`isError: true`），不会静默降级。
- 所有写操作与 Web 端一样受月限额约束（额度不足返回错误，不中断进行中的批改）。
- 通报与沟通草稿只生成不发送；`retry_page` 默认不重新提交云端。
