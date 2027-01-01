# MCP 方式调用（与 Skill 脚本等价）

同一套能力也暴露为 MCP Tools / Resources：

- Streamable HTTP：`POST https://你的域名/mcp`，`Authorization: Bearer twt_…`（与 `TEACHER_WORK_TOKEN` 相同）
- stdio：`python -m app.mcp_stdio`

| 想做的事 | Skill 脚本 | MCP Tool |
|---|---|---|
| 提交批改 | `grade` | `submit_homework(title, files?, images_base64?, subject?, grade?, task_type?, essay_full_score?, step_correction?)` |
| 看进度 | `status` | `get_batch(batch_id)` / `list_batches` |
| 取结果 / 报告 | `result` | `get_batch_result` / `get_learning_report` / `list_mistakes` / `get_page` |
| 跨批次汇总 | `summary` | 逐个 `get_learning_report` 后自行合并（或读 Resource `teacher-work://batches/{id}/report`） |
| 教案 / 通报草稿 | `drafts` | `create_lesson_plan(batch_id, duration)` / `create_parent_notice(batch_id, style, …)` |
| 重试失败页 | — | `retry_page(page_id, allow_resubmit=False)` |
| 班级 / 学生 | — | `list_classes` / `get_student_profile` |

Resources：`teacher-work://batches`、`teacher-work://batches/{id}`、`/result`、`/report`、`/images`（留痕图地址）、`teacher-work://classes`、`teacher-work://students/{id}/profile`。

客户端配置示例（Claude Code / Codex / WorkBuddy）见仓库 `docs/MCP接入.md`。
