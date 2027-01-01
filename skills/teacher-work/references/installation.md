# 安装到各 Agent（跨 Agent 通用）

Skill 包就是本目录（`SKILL.md` + `scripts/` + `references/` + `schemas/`），符合 Agent Skills 规范，任何读 `SKILL.md` 的 Agent 都能用。两种装法：**软链 / 复制到 Agent 的 skills 目录**，或 **直接把目录路径告诉 Agent**。

## 通用（`~/.agents/skills`，Codex / Claude Code / 其它遵循 agentskills 约定的 Agent 都会扫描）

```bash
git clone https://github.com/limboinf/teacher-work-skill.git
mkdir -p ~/.agents/skills
ln -s "$(pwd)/teacher-work-skill/skills/teacher-work" ~/.agents/skills/teacher-work
```

## Claude Code

```bash
# 项目级
cp -R skills/teacher-work .claude/skills/teacher-work
# 或用户级
cp -R skills/teacher-work ~/.claude/skills/teacher-work
```

## Codex

```bash
# Codex 读取仓库内的 .agents/skills/ 或全局 ~/.agents/skills/，用上面的软链即可
codex   # 在会话里说「用 teacher-work 批改 ./作业照片」
```

## WorkBuddy / 其它读 mcpServers 的客户端

不想装 Skill、只要工具级调用，可以接 MCP（同一套能力）：见 `mcp-tools.md`。

## 配置

| 变量 | 必填 | 说明 |
|---|---|---|
| `TEACHER_WORK_BASE_URL` | 远程必填 | 如 `https://teacher.example.com` |
| `TEACHER_WORK_TOKEN` | 远程必填 | 个人 API Token（批改台 → 设置 → 账号安全 → API Token；勾选 `grading:read` `grading:write` `report:read`） |
| `TENCENTCLOUD_SECRET_ID` / `KEY` | 本地必填 | 本地模式直接调腾讯 OCR；也可放在仓库 `.env` |
| `TEACHER_WORK_DATA_DIR` | 可选 | 本地模式数据目录（默认仓库 `reports/workbench`） |

本地模式请用仓库的虚拟环境运行脚本：`<仓库>/.venv/bin/python scripts/teacher_work.py …`。远程模式任意 Python ≥ 3.9。

## 验证安装

```bash
python ~/.agents/skills/teacher-work/scripts/teacher_work.py schema --out /tmp/tw-schemas
# {"ok": true, "command": "schema", "versions": {"result": 1, "report": 1}, …}
```
