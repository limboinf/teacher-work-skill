// Agent 接入页的演示数据：对应 PRD M11-2（MCP Server）与 M11-3（官方 Skill 包），均为虚构。

export const MCP_URL = 'https://mcp.pigaitai.example/mcp'
export const SERVER_NAME = 'pigaitai'
export const TOKEN_PLACEHOLDER = '<你的访问令牌>'

export type Permission = 'read' | 'draft' | 'write'

export const permissionMeta: Record<
  Permission,
  { label: string; hint: string }
> = {
  read: { label: '只读', hint: '查学情、查批改结果、检索知识库' },
  draft: {
    label: '只读 + 生成草稿',
    hint: '额外允许生成讲评课、家长话术等草稿，不改动任何数据',
  },
  write: {
    label: '完全访问',
    hint: '额外允许提交作业、修改批改结论，建议仅在信任的 Agent 上开启',
  },
}

export type McpTool = {
  name: string
  title: string
  description: string
  level: Permission
}

export const mcpTools: McpTool[] = [
  {
    name: 'get_class_overview',
    title: '班级学情概览',
    description: '正确率趋势、薄弱知识点、需关注学生',
    level: 'read',
  },
  {
    name: 'get_grading_result',
    title: '查询批改结果',
    description: '某次作业的逐题统计、错因分布',
    level: 'read',
  },
  {
    name: 'get_student_profile',
    title: '学生学情档案',
    description: '单个学生的错题与掌握度（默认按学号脱敏）',
    level: 'read',
  },
  {
    name: 'search_knowledge',
    title: '检索知识库',
    description: '教案、课件、题库，结果带出处',
    level: 'read',
  },
  {
    name: 'generate_review_lesson',
    title: '生成讲评课',
    description: '基于本次作业错因生成讲评课草稿',
    level: 'draft',
  },
  {
    name: 'draft_parent_message',
    title: '生成家长话术',
    description: '基于学生真实错题生成沟通草稿',
    level: 'draft',
  },
  {
    name: 'submit_homework',
    title: '提交作业批改',
    description: '上传作业图片并发起批改任务',
    level: 'write',
  },
]

export type Skill = {
  id: string
  name: string
  description: string
  example: string
  tools: string[]
}

export const skills: Skill[] = [
  {
    id: 'review-lesson',
    name: '讲评课设计',
    description: '读取最近一次作业的错因，按“先共性后个性”编排讲评课',
    example: '帮我给初二(3)班昨天的方程作业设计一节讲评课',
    tools: ['get_grading_result', 'search_knowledge', 'generate_review_lesson'],
  },
  {
    id: 'parent-message',
    name: '家校沟通',
    description: '针对单个学生的真实错题，写出具体、不吓人的家长沟通话术',
    example: '给 3 班 12 号学生的家长写一段本周作业情况说明',
    tools: ['get_student_profile', 'draft_parent_message'],
  },
  {
    id: 'weekly-report',
    name: '学情周报',
    description: '汇总一周作业数据，生成可直接发到教研群的周报',
    example: '把这周两个班的数学学情整理成周报',
    tools: ['get_class_overview', 'get_grading_result'],
  },
  {
    id: 'practice',
    name: '错题巩固练习',
    description: '按薄弱知识点从题库挑相似题，组一份 10 分钟小练习',
    example: '根据 5 班移项错误最多的学生，出一份巩固练习',
    tools: ['get_class_overview', 'search_knowledge'],
  },
]

export type ClientId = 'codex' | 'workbuddy' | 'claude' | 'other'

type Guide = {
  steps: string[]
  code?: { lang: string; text: string }
}

export type AgentClient = {
  id: ClientId
  name: string
  vendor: string
  auth: 'oauth' | 'token'
  mcp: Guide
  skill: Guide
}

const jsonConfig = (token: string) =>
  JSON.stringify(
    {
      mcpServers: {
        [SERVER_NAME]: {
          url: MCP_URL,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2
  )

// 生成某个客户端的接入说明；token 为空时用占位符
export function agentClients(token: string | null): AgentClient[] {
  const t = token ?? TOKEN_PLACEHOLDER
  return [
    {
      id: 'codex',
      name: 'Codex',
      vendor: 'OpenAI · CLI / IDE 插件',
      auth: 'token',
      mcp: {
        steps: [
          '在下方生成访问令牌，并保存到环境变量 PIGAITAI_TOKEN',
          '在终端运行下面的命令，把批改台注册为 MCP 服务',
          '重启 Codex，输入 /mcp 能看到 pigaitai 即为成功',
        ],
        code: {
          lang: 'bash',
          text: `export PIGAITAI_TOKEN="${t}"\ncodex mcp add ${SERVER_NAME} \\\n  --url ${MCP_URL} \\\n  --bearer-token-env-var PIGAITAI_TOKEN`,
        },
      },
      skill: {
        steps: [
          '先完成 MCP 接入（Skill 需要通过 MCP 读取数据）',
          '下载 Skill 包，解压到 Codex 的 skills 目录',
          '重启 Codex，直接用自然语言描述任务即可触发',
        ],
        code: {
          lang: 'bash',
          text: 'mkdir -p ~/.codex/skills\nunzip pigaitai-skills.zip -d ~/.codex/skills/',
        },
      },
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      vendor: '腾讯 · 桌面智能体',
      auth: 'token',
      mcp: {
        steps: [
          '打开 WorkBuddy，进入「设置 → MCP 服务 → 添加服务」',
          '选择「JSON 配置」，粘贴下面的内容并保存',
          '回到对话框，看到「批改台」工具图标亮起即为成功',
        ],
        code: { lang: 'json', text: jsonConfig(t) },
      },
      skill: {
        steps: [
          '先完成 MCP 接入（Skill 需要通过 MCP 读取数据）',
          '下载 Skill 包，在 WorkBuddy「技能 → 导入技能」中上传',
          '在对话中输入 / 即可看到批改台的技能列表',
        ],
      },
    },
    {
      id: 'claude',
      name: 'Claude',
      vendor: 'Anthropic · 桌面版 / Claude Code',
      auth: 'oauth',
      mcp: {
        steps: [
          '桌面版：进入「设置 → Connectors → 添加自定义连接器」，填入服务地址',
          '点击连接后跳转批改台授权页，勾选班级与权限后确认',
          'Claude Code 用户可直接运行下面的命令，首次调用时自动弹出授权',
        ],
        code: {
          lang: 'bash',
          text: `claude mcp add --transport http ${SERVER_NAME} ${MCP_URL}`,
        },
      },
      skill: {
        steps: [
          '先完成 MCP 接入（Skill 需要通过 MCP 读取数据）',
          '桌面版：在「设置 → Skills」上传 Skill 包',
          'Claude Code：解压到 skills 目录',
        ],
        code: {
          lang: 'bash',
          text: 'unzip pigaitai-skills.zip -d ~/.claude/skills/',
        },
      },
    },
    {
      id: 'other',
      name: '其他 Agent',
      vendor: 'Cursor、Cherry Studio 等',
      auth: 'token',
      mcp: {
        steps: [
          '确认你的 Agent 支持「Streamable HTTP」类型的远程 MCP',
          '在它的 MCP 配置里粘贴下面的通用 JSON',
          '如只支持本地 stdio，可用 mcp-remote 做一层转接',
        ],
        code: { lang: 'json', text: jsonConfig(t) },
      },
      skill: {
        steps: [
          'Skill 包遵循开放的 SKILL.md 格式，支持该格式的 Agent 都能用',
          '解压后放到该 Agent 约定的 skills 目录',
        ],
      },
    },
  ]
}

export type Connection = {
  id: string
  client: string
  credential: string
  scope: string
  permission: Permission
  lastUsed: string
  calls: number
}

export const connections: Connection[] = [
  {
    id: 'cn1',
    client: 'Codex',
    credential: 'pgt_••••a3f9',
    scope: '初二(3)班、初二(5)班',
    permission: 'draft',
    lastUsed: '12 分钟前',
    calls: 96,
  },
  {
    id: 'cn2',
    client: 'WorkBuddy',
    credential: 'pgt_••••71c2',
    scope: '初二(3)班',
    permission: 'read',
    lastUsed: '昨天 21:40',
    calls: 32,
  },
]

export type CallLog = {
  time: string
  client: string
  tool: string
  summary: string
  ok: boolean
}

export const callLogs: CallLog[] = [
  {
    time: '10-27 14:02',
    client: 'Codex',
    tool: 'generate_review_lesson',
    summary: '初二(3)班 · 一元一次方程作业',
    ok: true,
  },
  {
    time: '10-27 14:01',
    client: 'Codex',
    tool: 'get_grading_result',
    summary: '初二(3)班 · 一元一次方程作业',
    ok: true,
  },
  {
    time: '10-26 21:40',
    client: 'WorkBuddy',
    tool: 'draft_parent_message',
    summary: '无“生成草稿”权限，已拒绝',
    ok: false,
  },
  {
    time: '10-26 21:39',
    client: 'WorkBuddy',
    tool: 'get_student_profile',
    summary: '初二(3)班 · 学号 12',
    ok: true,
  },
]
