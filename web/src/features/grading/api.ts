import { identityKey, useAuthStore } from '@/stores/auth-store'
import { request, json } from '@/lib/api'

export { ApiError } from '@/lib/api'

// 批改后端（api.py）的类型与请求；字段与 BatchService 的持久化结构一一对应。

export type PageStatus =
  | 'pending'
  | 'submitting'
  | 'polling'
  | 'timeout'
  | 'done'
  | 'failed'
  | 'uncertain'

export type BatchSummary = {
  owner_user_id: string
  owner_name: string
  can_edit: boolean
  id: string
  title: string
  created_at: string
  mode: 'standard' | 'step' | 'imported'
  total: number
  done: number
  failed: number
  pending: number
}

export type PageInfo = {
  id: string
  position: number
  name: string
  status: PageStatus
  job_id: string | null
  error: string | null
  reviewed: boolean
  width: number
  height: number
  // 进度信号：提交时识别出的题数、云端状态、提交时刻（ISO）
  question_count: number | null
  cloud_status: 'WAIT' | 'RUN' | 'DONE' | 'FAIL' | null
  submitted_at: string | null
}

export type Batch = BatchSummary & {
  pages: PageInfo[]
  running: boolean
  // 同模式近期单页耗时中位数，用来估算剩余时间
  eta_seconds: number
}

export type Point = [number, number]

// 卷面上判定勾叉的摆放：相对默认位置的偏移与显隐，不影响对错
export type MarkPlacement = { dx: number; dy: number; hidden: boolean }

export const DEFAULT_MARK: MarkPlacement = { dx: 0, dy: 0, hidden: false }

export type Answer = {
  handwriting: string
  is_correct: boolean | null
  ai_is_correct?: boolean | null
  right_answer: string
  analysis: string
  box: Point[]
  reviewed?: boolean
  mark?: MarkPlacement
}

export type Question = {
  index: string
  type: string
  title: string
  knowledge_points: string[]
  answers: Answer[]
}

export type PathAnnotation = {
  id: string
  type: 'path'
  d: string
  fill: string
  stroke: string
  stroke_width: number
  opacity?: number
}

export type TextAnnotation = {
  id: string
  type: 'text'
  x: number
  y: number
  text: string
  color: string
  font_size: number
}

export type Annotation = PathAnnotation | TextAnnotation

export type ResultPage = {
  image_name: string
  width: number
  height: number
  questions: Question[]
  teacher_annotations?: Annotation[]
}

export type PageResult = {
  page_id: string
  name: string
  status: PageStatus
  revision: number
  stats: Record<string, number>
  pages: ResultPage[]
}

export type VerdictChange = {
  question_index: number
  answer_index: number
  is_correct: boolean | null
}

export type MarkChange = MarkPlacement & {
  question_index: number
  answer_index: number
}

export const gradingKey = (...parts: string[]) => [
  'grading',
  identityKey(useAuthStore.getState().auth.user),
  ...parts,
]

export const gradingApi = {
  listBatches: () => request<BatchSummary[]>('/api/batches'),
  getBatch: (id: string) => request<Batch>(`/api/batches/${id}`),
  createBatch: (files: File[], title: string, stepCorrection: boolean) => {
    const form = new FormData()
    files.forEach((f) => form.append('files', f))
    form.append('title', title)
    form.append('step_correction', String(stepCorrection))
    return request<{ id: string }>('/api/batches', {
      method: 'POST',
      body: form,
    })
  },
  retryPage: (pageId: string, allowResubmit: boolean) =>
    request<{ running: boolean }>(
      `/api/pages/${pageId}/retry`,
      json('POST', { allow_resubmit: allowResubmit })
    ),
  getResult: (pageId: string) =>
    request<PageResult>(`/api/pages/${pageId}/result`),
  imageUrl: (pageId: string) => `/api/pages/${pageId}/image`,
  saveCanvas: (
    pageId: string,
    body: {
      expected_revision: number
      event_id: string
      annotations: Annotation[]
      verdicts: VerdictChange[]
      marks: MarkChange[]
    }
  ) =>
    request<{ revision: number }>(
      `/api/pages/${pageId}/canvas`,
      json('PUT', body)
    ),
}

export const inProgress = (status: PageStatus) =>
  status === 'pending' || status === 'submitting' || status === 'polling'

export const pageStatusLabel: Record<PageStatus, string> = {
  pending: '排队中',
  submitting: '提交中',
  polling: 'AI 批改中',
  timeout: '查询中断',
  done: '已批改',
  failed: '批改失败',
  uncertain: '提交状态未知',
}

// 缺少归属时保持只读，避免旧响应或未载入状态意外开放编辑。
export const canEditBatch = (
  batch: Pick<BatchSummary, 'owner_user_id' | 'can_edit'> | undefined
) => {
  const user = useAuthStore.getState().auth.user
  return (
    !!user &&
    user.role !== 'platform_admin' &&
    batch?.can_edit === true &&
    batch.owner_user_id === user.id
  )
}
