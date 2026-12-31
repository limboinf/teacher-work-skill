import { request, json } from '@/lib/api'

// 个人 API Token（app/auth.py）：明文只在创建时返回一次，服务端只存哈希。

export const TOKEN_SCOPES = [
  'grading:read',
  'grading:write',
  'report:read',
] as const
export type TokenScope = (typeof TOKEN_SCOPES)[number]

export const SCOPE_LABELS: Record<TokenScope, string> = {
  'grading:read': '读取批改',
  'grading:write': '提交与复核',
  'report:read': '学情报告与导出',
}

export const SCOPE_DESCRIPTIONS: Record<TokenScope, string> = {
  'grading:read': '查看自己的批次、页面、结果与原图',
  'grading:write': '创建批次、补传页面、重试、保存复核与改判、重命名和删除批次',
  'report:read': '下载学情报告、讲评清单、整批留痕图与打印 PDF',
}

export type ApiToken = {
  id: string
  user_id: string
  name: string
  prefix: string
  scopes: string[]
  created_at: number
  expires_at: number | null
  revoked_at: number | null
  last_used_at: number | null
  active: boolean
}

export type TokenUsage = {
  created_at: number
  token_id: string
  method: string
  path: string
  status: number
  duration_ms: number
  pages: number
}

export type CreateTokenBody = {
  name: string
  scopes: TokenScope[]
  expires_in_days: number | null
}

export const tokenApi = {
  list: () => request<ApiToken[]>('/api/auth/tokens'),
  create: (body: CreateTokenBody) =>
    request<ApiToken & { token: string }>(
      '/api/auth/tokens',
      json('POST', body)
    ),
  revoke: (id: string) =>
    request<ApiToken>(`/api/auth/tokens/${id}`, { method: 'DELETE' }),
  usage: (id: string) =>
    request<TokenUsage[]>(
      `/api/auth/tokens/usage?token_id=${encodeURIComponent(id)}`
    ),
}

export const EXPIRY_OPTIONS = [
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
  { days: 90, label: '90 天' },
  { days: 365, label: '365 天' },
  { days: null, label: '长期有效' },
]
