import { json, request } from '@/lib/api'
import { gradingKey } from './api'

// 延伸闭环后端（app/teaching.py / app/materials.py / app/usage.py / app/knowledge_tree.py）的类型与请求。

export type DraftStyle = 'brief' | 'formal' | 'warm'

export const DRAFT_STYLE_LABELS: Record<DraftStyle, string> = {
  brief: '简短',
  formal: '正式',
  warm: '温和',
}

export type DraftBody = {
  style?: DraftStyle
  include_praise?: boolean
  include_missing_names?: boolean
  polish?: boolean
  instructions?: string
  duration?: number
}

export type Draft = {
  title: string
  style?: DraftStyle
  text: string
  polished: boolean
  material_id: string
  weak_points?: string[]
  knowledge_points?: string[]
  duration?: number
  tree?: Record<string, { id: string | null; path: string | null }>
}

export type MaterialKind = 'lesson_plan' | 'notice' | 'message' | 'report'

export const MATERIAL_KIND_LABELS: Record<MaterialKind, string> = {
  lesson_plan: '讲评课教案',
  notice: '班级通报草稿',
  message: '个别沟通草稿',
  report: '学情报告',
}

export type MaterialSummary = {
  id: string
  school_id: string | null
  owner_user_id: string | null
  kind: MaterialKind
  kind_label: string
  title: string
  source_batch_id: string | null
  batch_title: string | null
  meta: Record<string, unknown>
  created_at: string
  updated_at: string
  can_edit: boolean
  summary: string
}

export type Material = MaterialSummary & { body: string }

export type UsageTeacher = {
  user_id: string
  name: string
  pages: number
  questions: number
  batches: number
  quota: number | null
}

export type Usage = {
  month: string
  pages: number
  questions: number
  batches: number
  quota: number | null
  remaining: number | null
  ratio: number | null
  warn: boolean
  exhausted: boolean
  teachers?: UsageTeacher[]
  school_quota: number | null
}

export type TreeNode = {
  id: string
  label: string
  stage?: string
  children: TreeNode[]
}

export const teachingKey = (...parts: (string | number | null | undefined)[]) =>
  gradingKey('teaching', ...parts.map((p) => String(p)))

export const teachingApi = {
  notice: (batchId: string, body: DraftBody) =>
    request<Draft>(
      `/api/batches/${batchId}/communication/notice`,
      json('POST', body)
    ),
  studentMessage: (studentId: string, body: DraftBody) =>
    request<Draft>(
      `/api/students/${studentId}/communication/message`,
      json('POST', body)
    ),
  lessonPlan: (batchId: string, body: DraftBody) =>
    request<Draft>(`/api/batches/${batchId}/lesson-plan`, json('POST', body)),
  materials: (
    params: { kind?: MaterialKind; q?: string; batchId?: string } = {}
  ) => {
    const query = new URLSearchParams()
    if (params.kind) query.set('kind', params.kind)
    if (params.q) query.set('q', params.q)
    if (params.batchId) query.set('batch_id', params.batchId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return request<MaterialSummary[]>(`/api/materials${suffix}`)
  },
  material: (id: string) => request<Material>(`/api/materials/${id}`),
  createMaterial: (body: {
    kind: MaterialKind
    title: string
    body: string
    source_batch_id?: string | null
  }) => request<Material>('/api/materials', json('POST', body)),
  updateMaterial: (id: string, body: { title?: string; body?: string }) =>
    request<Material>(`/api/materials/${id}`, json('PATCH', body)),
  deleteMaterial: (id: string) =>
    request<{ ok: boolean }>(`/api/materials/${id}`, { method: 'DELETE' }),
  knowledgeTree: (subject: string, grade?: string | null) =>
    request<{
      subject: string
      stage: string | null
      nodes: TreeNode[]
      llm_available: boolean
    }>(
      `/api/knowledge/tree?subject=${subject}${grade ? `&grade=${grade}` : ''}`
    ),
  usage: (month?: string) =>
    request<Usage>(`/api/usage${month ? `?month=${month}` : ''}`),
  setQuota: (body: {
    scope: 'school' | 'user'
    id: string
    monthly_pages: number | null
  }) =>
    request<{ scope: string; target_id: string; monthly_pages: number | null }>(
      '/api/admin/quota',
      json('PUT', body)
    ),
}

// 复制到剪贴板；非安全上下文没有 clipboard API 时退回 execCommand
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall through */
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  area.remove()
  return ok
}
