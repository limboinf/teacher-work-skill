import { identityKey, useAuthStore } from '@/stores/auth-store'
import { request, json } from '@/lib/api'

export { ApiError } from '@/lib/api'

// 批改后端（api.py / grading_profiles.py）的类型与请求；字段与持久化结构一一对应。

export const UPLOAD_ACCEPT = [
  'image/jpeg',
  'image/png',
  'image/bmp',
  'application/pdf',
]

// 浏览器识别不出 PDF 的 MIME 时（部分安卓机型）按扩展名兜底
export const isUploadAccepted = (file: File) =>
  UPLOAD_ACCEPT.includes(file.type) || file.name.toLowerCase().endsWith('.pdf')

export const UNSUPPORTED_HINT = '只支持 JPG、PNG、BMP 图片或 PDF'

export type SubjectId = 'math' | 'chinese' | 'english'

export type GradeId =
  | 'g1'
  | 'g2'
  | 'g3'
  | 'g4'
  | 'g5'
  | 'g6'
  | 'g7'
  | 'g8'
  | 'g9'

export type StageId = 'primary_low' | 'primary_high' | 'middle'

export type TaskTypeId = 'general' | 'essay'

export type SubjectOption = { id: SubjectId; label: string }

export type GradeOption = {
  id: GradeId
  label: string
  stage: StageId
  stage_label: string
}

export type TaskTypeOption = {
  id: TaskTypeId
  label: string
  subjects: SubjectId[]
}

export type GradingProfile = {
  subject: SubjectId
  subject_label: string
  grade: GradeId
  grade_label: string
  stage: StageId
  stage_label: string
  task_type: TaskTypeId
  task_type_label: string
  engine: 'question_mark' | 'essay_mark'
  step_correction: boolean
  default_step_correction: boolean
  enable_deep_think: boolean
  use_coord_assist: boolean
  enable_image_crop: boolean
  knowledge_points: boolean
  true_answer: boolean
  structure_and_content: boolean
  summary: string
  rules: string[]
}

export type GradingOptions = {
  subjects: SubjectOption[]
  grades: GradeOption[]
  task_types: TaskTypeOption[]
  profiles: Record<string, GradingProfile>
}

export type ReviewSummary = {
  flagged_answers: number
  escalated_to_review: number
  subject_mismatches: number
}

// 多模态 LLM 的第二意见；agree=null 表示模型也无法确认
export type LlmReview = {
  model?: string
  verdict?: boolean | null
  confidence?: 'high' | 'medium' | 'low'
  student_answer?: string
  reference_answer?: string
  reason?: string
  solution?: string
  agree?: boolean | null
  error?: string
}

export type LlmSummary = {
  model?: string
  reviewed?: number
  agreed?: number
  disagreed?: number
  unclear?: number
  failed?: number
  error?: string
}

export type EssayIssue = {
  type: string
  origin: string
  replace: string
  message: string
}

export type EssayReview = {
  status: 'done' | 'failed'
  model?: string
  title?: string
  full_score: number | null
  total?: number | null
  level?: string | null
  dimensions?: {
    name: string
    max: number | null
    score: number | null
    comment: string
  }[]
  comment?: string
  extra_issues?: EssayIssue[]
  error?: string
}

// 老师确认后的作文评分；AI 原建议保留在 essay_review 用于对照
export type EssayTeacherReview = {
  status: 'done'
  source: 'teacher'
  full_score: number | null
  total: number | null
  level: string | null
  dimensions: {
    name: string
    max: number | null
    score: number | null
    comment: string
  }[]
  comment: string
  ai_total: number | null
  ai_level: string | null
  confirmed_at: string
}

export type EssayReviewUpdate = {
  total?: number | null
  level?: string | null
  comment?: string | null
  dimensions?: { name: string; score: number | null }[]
}

export type PageStatus =
  | 'pending'
  | 'submitting'
  | 'polling'
  | 'timeout'
  | 'joint_wait'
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
  mode: 'standard' | 'step' | 'essay' | 'imported'
  subject?: SubjectId | null
  subject_label?: string | null
  grade?: GradeId | null
  grade_label?: string | null
  stage?: StageId | null
  stage_label?: string | null
  task_type?: TaskTypeId | null
  task_type_label?: string | null
  engine?: 'question_mark' | 'essay_mark' | null
  profile_summary?: string | null
  total: number
  done: number
  failed: number
  pending: number
  class_id?: string | null
  class_name?: string | null
  submitted_count?: number
  missing_count?: number | null
  unreviewed_count?: number
}

export type PageInfo = {
  id: string
  position: number
  name: string
  status: PageStatus
  // 多图联合批改：同一任务的页共享 group；leader 负责提交/轮询，member 跟随
  joint_group?: string | null
  joint_role?: 'leader' | 'member' | null
  job_id: string | null
  error: string | null
  reviewed: boolean
  width: number
  height: number
  // 进度信号：提交时识别出的题数、云端状态、提交时刻（ISO）
  question_count: number | null
  cloud_status: 'WAIT' | 'RUN' | 'DONE' | 'FAIL' | null
  submitted_at: string | null
  // 名单绑定：所属学生及其展示名（姓名 > 化名 > 学号）
  student_id?: string | null
  student_name?: string | null
}

export type Batch = BatchSummary & {
  pages: PageInfo[]
  running: boolean
  // 同模式近期单页耗时中位数，用来估算剩余时间
  eta_seconds: number
  class_id?: string | null
  class_name?: string | null
  // 标准答案批改：ai_only（默认）/ answer_key；绑定的模板版本与生效运行
  grading_mode?: 'ai_only' | 'answer_key'
  paper_version_id?: string | null
  grading_run_id?: string | null
  batch_revision?: number
}

// 单次作业学情报告（app/learning_report.py）；只反映本次作业，不做长期推断
export type CropRect = { x: number; y: number; w: number; h: number }

export type ReportExample = {
  answer_index: number
  handwriting: string
  crop: CropRect | null
  image?: string
  student_name?: string | null
}

export type WrongStudent = {
  student_id: string
  display_name: string
  page_id: string
}

export type ReportQuestion = {
  reference: string
  page_number: number
  page_id: string
  image_name: string
  index: string
  type: string
  title: string
  right_answer: string
  knowledge_points: string[]
  correct: number
  wrong: number
  unknown: number
  total: number
  wrong_examples: ReportExample[]
  wrong_students?: WrongStudent[]
}

export type ChecklistItem = Omit<ReportQuestion, 'wrong_examples'> & {
  rank: number
  examples: ReportExample[]
}

export type ReportKnowledgePoint = {
  name: string
  questions: number
  correct: number
  wrong: number
  unknown: number
  references: string[]
}

export type ReportEvidence = {
  reference: string
  image_name: string
  title: string
  handwriting: string
  right_answer: string
  analysis: string
  teacher_comment: string
  reviewed: boolean
  knowledge_points: string[]
}

export type EssaySummary = {
  reference: string
  page_id: string
  image_name: string
  status: string
  total: number | null
  full_score: number | null
  level: string
  error: string
}

export type LearningReport = {
  schema_version: number
  totals: Record<string, number>
  accuracy: number | null
  summary: string
  knowledge_points: ReportKnowledgePoint[]
  wrong_answers: ReportEvidence[]
  unknown_answers: ReportEvidence[]
  teacher_comments: { reference: string; teacher_comment: string }[]
  untagged_questions: string[]
  recommendations: string[]
  questions: ReportQuestion[]
  review: { reviewed: number; unreviewed: number; empty_questions: string[] }
  coverage: {
    total: number
    done: number
    failed: number
    pending: number
    pages: {
      reference: string
      image_name: string
      status: string
      error: string
    }[]
  }
  scope: string
  review_checklist: ChecklistItem[]
  essays: EssaySummary[]
  batch: {
    id: string
    title: string
    mode: string
    subject_label: string | null
    grade_label: string | null
    task_type: string | null
    total: number
    done: number
    class_id?: string | null
  }
}

export type Point = [number, number]

// 卷面上判定勾叉的摆放：相对默认位置的偏移与显隐，不影响对错
export type MarkPlacement = { dx: number; dy: number; hidden: boolean }

export const DEFAULT_MARK: MarkPlacement = { dx: 0, dy: 0, hidden: false }

// 判定四态：true 对 / false 错 / 'partial' 半对 / null 待定（半对来自老师改判或 LLM 复核）
export type Verdict = boolean | 'partial' | null

export const ERROR_TYPES = {
  calculation: '计算错误',
  concept: '概念不清',
  misread: '审题错误',
  steps: '步骤缺失',
  handwriting: '书写不规范',
} as const
export type ErrorType = keyof typeof ERROR_TYPES

export type Answer = {
  handwriting: string
  is_correct: Verdict
  ai_is_correct?: boolean | null
  right_answer: string
  analysis: string
  box: Point[]
  reviewed?: boolean
  needs_review?: boolean
  review_flags?: string[]
  consistency_conflict?: boolean
  llm_review?: LlmReview
  mark?: MarkPlacement
  teacher_comment?: string
  // 错因（AI 规则分类，老师可改）；full_score 为该空分值（默认 1）
  error_type?: ErrorType | null
  error_type_label?: string | null
  error_types?: ErrorType[]
  _error_type_touched?: boolean
  full_score?: number
}

export type Question = {
  index: string
  subject?: string
  type: string
  title: string
  options?: string[]
  right_answer?: string
  analysis?: string
  box?: Point[] | null
  knowledge_points: string[]
  review_flags?: string[]
  answers: Answer[]
  score?: number
  full_score?: number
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
  score?: number
  full_score?: number
}

export type PageResult = {
  page_id: string
  name: string
  status: PageStatus
  revision: number
  stats: Record<string, number>
  profile?: GradingProfile | null
  review_summary?: ReviewSummary | null
  llm_summary?: LlmSummary | null
  essay_review?: EssayReview | null
  essay_review_teacher?: EssayTeacherReview | null
  pages: ResultPage[]
}

// 一次复核动作：改判、仅确认、写批语可任意组合；is_correct 为 null 表示待定
export type VerdictChange = {
  question_index: number
  answer_index: number
  is_correct?: Verdict
  confirm?: boolean
  teacher_comment?: string
  error_type?: ErrorType | null
}

export type MarkChange = MarkPlacement & {
  question_index: number
  answer_index: number
}

export type CreateBatchParams = {
  files: File[]
  title: string
  subject?: SubjectId | ''
  grade?: GradeId | ''
  taskType: TaskTypeId
  stepCorrection?: boolean
  essayFullScore?: number
  classId?: string | null
  studentIds?: (string | null)[]
  paperVersionId?: string | null
}

export const FALLBACK_SUBJECTS: SubjectOption[] = [
  { id: 'math', label: '数学' },
  { id: 'chinese', label: '语文' },
  { id: 'english', label: '英语' },
]

export const FALLBACK_GRADES: GradeOption[] = [
  {
    id: 'g1',
    label: '一年级',
    stage: 'primary_low',
    stage_label: '小学低年级',
  },
  {
    id: 'g2',
    label: '二年级',
    stage: 'primary_low',
    stage_label: '小学低年级',
  },
  {
    id: 'g3',
    label: '三年级',
    stage: 'primary_low',
    stage_label: '小学低年级',
  },
  {
    id: 'g4',
    label: '四年级',
    stage: 'primary_high',
    stage_label: '小学高年级',
  },
  {
    id: 'g5',
    label: '五年级',
    stage: 'primary_high',
    stage_label: '小学高年级',
  },
  {
    id: 'g6',
    label: '六年级',
    stage: 'primary_high',
    stage_label: '小学高年级',
  },
  { id: 'g7', label: '七年级', stage: 'middle', stage_label: '初中' },
  { id: 'g8', label: '八年级', stage: 'middle', stage_label: '初中' },
  { id: 'g9', label: '九年级', stage: 'middle', stage_label: '初中' },
]

export const FALLBACK_TASK_TYPES: TaskTypeOption[] = [
  {
    id: 'general',
    label: '常规作业 / 试卷',
    subjects: ['math', 'chinese', 'english'],
  },
  { id: 'essay', label: '作文批改', subjects: ['chinese', 'english'] },
]

export const gradingKey = (...parts: string[]) => [
  'grading',
  identityKey(useAuthStore.getState().auth.user),
  ...parts,
]

export const gradingApi = {
  getOptions: () => request<GradingOptions>('/api/grading/options'),
  listBatches: (filters?: {
    subject?: string
    grade?: string
    classId?: string
  }) => {
    const query = new URLSearchParams()
    if (filters?.subject) query.set('subject', filters.subject)
    if (filters?.grade) query.set('grade', filters.grade)
    if (filters?.classId) query.set('class_id', filters.classId)
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return request<BatchSummary[]>(`/api/batches${suffix}`)
  },
  getBatch: (id: string) => request<Batch>(`/api/batches/${id}`),
  updateBatchProfile: (batchId: string, body: { grade: GradeId }) =>
    request<{ batch: Batch; profile: GradingProfile; updated_pages: number }>(
      `/api/batches/${batchId}/profile`,
      json('PATCH', body)
    ),
  createBatch: ({
    files,
    title,
    subject,
    grade,
    taskType,
    stepCorrection,
    essayFullScore,
    classId,
    studentIds,
    paperVersionId,
  }: CreateBatchParams) => {
    const form = new FormData()
    files.forEach((f) => form.append('files', f))
    form.append('title', title)
    if (subject) form.append('subject', subject)
    if (grade) form.append('grade', grade)
    form.append('task_type', taskType)
    if (classId) form.append('class_id', classId)
    if (studentIds && studentIds.length > 0) {
      form.append('student_ids', JSON.stringify(studentIds))
    }
    if (paperVersionId) form.append('paper_version_id', paperVersionId)
    if (taskType === 'general' && stepCorrection !== undefined) {
      form.append('step_correction', String(stepCorrection))
    }
    if (taskType === 'essay' && essayFullScore) {
      form.append('essay_full_score', String(essayFullScore))
    }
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
  saveEssayReview: (pageId: string, body: EssayReviewUpdate) =>
    request<{ revision: number; essay_review_teacher: EssayTeacherReview }>(
      `/api/pages/${pageId}/essay-review`,
      json('PUT', body)
    ),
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
  renameBatch: (batchId: string, title: string) =>
    request<{ id: string; title: string }>(
      `/api/batches/${batchId}`,
      json('PATCH', { title })
    ),
  deleteBatch: (batchId: string) =>
    request<void>(`/api/batches/${batchId}`, { method: 'DELETE' }),
  addPages: (batchId: string, files: File[]) => {
    const form = new FormData()
    files.forEach((f) => form.append('files', f))
    return request<{ ids: string[]; running: boolean }>(
      `/api/batches/${batchId}/pages`,
      { method: 'POST', body: form }
    )
  },
  getReport: (batchId: string) =>
    request<LearningReport>(`/api/batches/${batchId}/report`),
  reportDownloadUrl: (batchId: string, format: 'html' | 'markdown') =>
    `/api/batches/${batchId}/report?format=${format}`,
  exportZipUrl: (batchId: string) =>
    `/api/batches/${batchId}/export/images.zip`,
  exportPdfUrl: (batchId: string) => `/api/batches/${batchId}/export/print.pdf`,
  gradeJointly: (batchId: string, pageIds: string[]) =>
    request<{ group: string; page_ids: string[]; running: boolean }>(
      `/api/batches/${batchId}/joint`,
      json('POST', { page_ids: pageIds })
    ),
  cropUrl: (pageId: string, crop: CropRect, max = 480) => {
    const query = new URLSearchParams({
      x: String(crop.x),
      y: String(crop.y),
      w: String(crop.w),
      h: String(crop.h),
      max: String(max),
    })
    return `/api/pages/${pageId}/crop?${query.toString()}`
  },
}

export const inProgress = (status: PageStatus) =>
  status === 'pending' ||
  status === 'submitting' ||
  status === 'polling' ||
  status === 'joint_wait'

export const pageStatusLabel: Record<PageStatus, string> = {
  pending: '排队中',
  submitting: '提交中',
  polling: 'AI 批改中',
  joint_wait: '联合批改中',
  timeout: '查询中断',
  done: '已批改',
  failed: '批改失败',
  uncertain: '提交状态未知',
}

export function batchProfileLabel(
  batch: Pick<
    BatchSummary,
    'grade_label' | 'subject_label' | 'task_type' | 'task_type_label'
  >
) {
  if (!batch.subject_label || !batch.grade_label) return null
  const base = `${batch.grade_label} · ${batch.subject_label}`
  return batch.task_type === 'essay' ? `${base} · 作文` : base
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
