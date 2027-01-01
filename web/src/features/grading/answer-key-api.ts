import { json, request } from '@/lib/api'
import { gradingKey } from './api'

// 标准答案批改后端（app/paper_templates.py / app/answer_key.py / app/grading_rules.py）的类型与请求。

export type RuleType =
  | 'single_choice'
  | 'boolean'
  | 'multiple_choice'
  | 'text_set'
  | 'numeric'
  | 'rubric'

export const RULE_TYPE_LABELS: Record<RuleType, string> = {
  single_choice: '单选',
  boolean: '判断',
  multiple_choice: '多选',
  text_set: '固定文字',
  numeric: '数值',
  rubric: '评分点（人工）',
}

export type Rule = {
  type: RuleType
  accepted_answers?: string[]
  scoring_mode?: 'scored' | 'unscored'
  max_score?: string | number | null
  // numeric
  canonical_value?: string
  canonical_unit?: string
  unit_required?: boolean
  allowed_unit_factors?: Record<string, string>
  absolute_tolerance?: string
  required_form?:
    | 'any_numeric'
    | 'fraction'
    | 'decimal'
    | 'simplest_fraction'
    | 'integer'
  // text_set
  ignore_case?: boolean
  ignore_space?: boolean
  ignore_punct?: boolean
}

export type Slot = {
  slot_id: string
  accepted_answers: string[]
  rule: Rule
  scoring_mode: 'scored' | 'unscored'
  max_score: string | null
  source_ref?: unknown
}

export type TemplateQuestion = {
  question_id: string
  display_path: string[]
  question_summary: string
  question_type?: string
  expected_slots: number
  slots: Slot[]
}

export type Template = {
  schema_version: number
  paper_id: string
  name: string
  edition: string
  state: 'draft' | 'confirmed'
  questions: TemplateQuestion[]
}

export type PaperVersion = {
  paper_version_id: string
  paper_id: string
  version_no: number
  state: 'draft' | 'confirmed'
  created_at: string
  confirmed_at: string | null
  template: Template
}

export type Paper = {
  paper_id: string
  name: string
  edition: string | null
  created_at: string
  latest_version: number | null
  confirmed_versions: number
  batch_count: number
  versions?: Omit<PaperVersion, 'template'>[]
  latest_confirmed?: PaperVersion | null
}

export type Submission = {
  submission_id: string
  batch_id: string
  label: string
  position: number
  pages: {
    id: string
    position: number
    name: string
    status: string
    submission_page: number | null
  }[]
}

export type RuleResult = {
  status: 'correct' | 'wrong' | 'pending_review' | 'ungraded'
  score: string | null
  max_score: string | null
  reason_code: string | null
  normalized: string | null
}

export type SnapshotSlot = {
  slot_id: string
  page_id: string | null
  page_number?: number
  question_index?: number
  answer_index?: number
  recognized_text_raw?: string
  recognized_text_effective?: string
  rule_result: RuleResult
  cloud_result?: { status: string | null } | null
  teacher_override: boolean
  teacher_value?: boolean | 'partial' | null
}

export type SnapshotItem = {
  submission_id: string
  label: string
  question_id: string
  display_path: string[]
  match_status: 'matched' | 'needs_review' | 'unmatched'
  match_reason: string | null
  match_candidates: number[]
  slots: SnapshotSlot[]
}

export type Impact = {
  submissions: number
  slots: number
  counts: {
    correct: number
    wrong: number
    pending_review: number
    ungraded: number
  }
  teacher_overrides: number
  score: number
  max_score: number
  complete: boolean
}

export type Preview = {
  grading_run_id: string
  input_digest: string
  snapshot: {
    paper_version_id: string
    rules_version: number
    items: SnapshotItem[]
  }
  impact: Impact
  current_run_id: string | null
  target_version_id: string
}

export const paperKey = (...parts: string[]) => gradingKey('papers', ...parts)

export const paperApi = {
  listPapers: () => request<Paper[]>('/api/papers'),
  createPaper: (body: { name: string; edition?: string | null }) =>
    request<Paper>('/api/papers', json('POST', body)),
  getPaper: (paperId: string) => request<Paper>(`/api/papers/${paperId}`),
  saveDraft: (
    paperId: string,
    body: { name?: string; edition?: string; questions: TemplateQuestion[] }
  ) =>
    request<PaperVersion>(
      `/api/papers/${paperId}/versions`,
      json('POST', body)
    ),
  confirm: (paperId: string, versionId: string) =>
    request<PaperVersion>(
      `/api/papers/${paperId}/versions/${versionId}/confirm`,
      { method: 'POST' }
    ),
  // 拍照上传的标准答案卷：先当普通批次识别，再把识别结果导入为草稿
  importFromBatch: (paperId: string, batchId: string) =>
    request<PaperVersion>(
      `/api/papers/${paperId}/versions/from-batch`,
      json('POST', { batch_id: batchId })
    ),
  parseAnswers: (text: string) =>
    request<{
      slots: {
        display_path: string[]
        accepted_answers: string[]
        rule: Rule
      }[]
    }>('/api/papers/parse-answers', json('POST', { text })),
}

export const answerKeyApi = {
  submissions: (batchId: string) =>
    request<{
      groups: Submission[]
      suggested: { label: string; page_ids: string[] }[]
    }>(`/api/batches/${batchId}/answer-key/submissions`),
  group: (batchId: string, groups: { label: string; page_ids: string[] }[]) =>
    request<{ groups: Submission[] }>(
      `/api/batches/${batchId}/answer-key/submissions`,
      json('PUT', { groups })
    ),
  bind: (batchId: string, paperVersionId: string) =>
    request<{
      batch_id: string
      grading_mode: string
      paper_version_id: string
    }>(
      `/api/batches/${batchId}/answer-key/bind`,
      json('POST', { paper_version_id: paperVersionId })
    ),
  preview: (batchId: string, paperVersionId?: string | null) =>
    request<Preview>(
      `/api/batches/${batchId}/answer-key/preview`,
      json('POST', { paper_version_id: paperVersionId ?? null })
    ),
  publish: (batchId: string, gradingRunId: string) =>
    request<{
      grading_run_id: string
      status: string
      pages_written?: number
      unchanged?: boolean
    }>(
      `/api/batches/${batchId}/answer-key/publish`,
      json('POST', { grading_run_id: gradingRunId })
    ),
  current: (batchId: string) =>
    request<{
      snapshot: {
        grading_run_id: string
        paper_version_id: string
        published_at: string
        impact: Impact
        snapshot: Preview['snapshot']
      } | null
    }>(`/api/batches/${batchId}/answer-key`),
}

export const statusLabel = (s: string | null | undefined) =>
  s === 'correct'
    ? '对'
    : s === 'wrong'
      ? '错'
      : s === 'pending_review'
        ? '待复核'
        : s === 'ungraded'
          ? '未作答'
          : '—'

export const matchReasonText = (reason: string | null | undefined) => {
  switch (reason) {
    case 'MATCH_AMBIGUOUS':
      return '题号重复或候选不唯一'
    case 'TITLE_MISMATCH':
      return '题号相同但题干不同（可能是不同卷版）'
    case 'SLOT_COUNT_MISMATCH':
      return '作答数量与模板空位数不一致'
    case 'NO_CANDIDATE':
      return '卷面上没找到这道题'
    case 'MISSING_PAGE':
      return '缺少页面'
    default:
      return reason ?? ''
  }
}

export const reasonText = (code: string | null | undefined) => {
  switch (code) {
    case 'READING_AMBIGUOUS':
      return '识别有歧义'
    case 'NO_TEACHER_KEY':
      return '没有老师答案'
    case 'UNSUPPORTED_RULE':
      return '规则不支持自动判定'
    case 'BLANK_ANSWER':
      return '未识别到作答'
    default:
      return code ?? ''
  }
}
