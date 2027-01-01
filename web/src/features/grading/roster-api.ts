import { json, request } from '@/lib/api'
import { gradingKey, type PageStatus } from './api'

// 班级与名单后端（app/roster.py）的类型与请求。

export type ClassMode = 'name' | 'alias' | 'id'

export type RosterClass = {
  id: string
  school_id?: string
  owner_user_id?: string
  name: string
  grade: string | null
  subject: string | null
  mode: ClassMode
  mode_label: string
  privacy_confirmed: boolean
  created_at: string
  student_count?: number
  owner_name?: string
  can_edit?: boolean
}

export type Student = {
  id: string
  class_id: string
  name: string
  student_no: string
  alias: string
  seat: string
  active: boolean
  position: number
  display_name: string
  class_name?: string
}

export type StudentInput = Partial<
  Pick<Student, 'name' | 'student_no' | 'alias' | 'seat'>
>

export type ImportResult = {
  parsed?: number
  added: (StudentInput & { id: string })[]
  skipped: unknown[]
  students: Student[]
}

export type PageBinding = {
  id: string
  name: string
  position: number
  status: PageStatus
}

export type CollectionProgress = {
  batch_id: string
  class_id: string | null
  class: RosterClass | null
  students: (Student & { pages: PageBinding[] })[]
  submitted: (Student & { pages: PageBinding[] })[]
  missing: (Student & { pages: PageBinding[] })[]
  unbound: PageBinding[]
}

export type BatchAccuracy = {
  id: string
  title: string
  created_at: string
  subject: string | null
  grade: string | null
  answers: number
  correct: number
  wrong: number
  accuracy: number | null
}

export type KnowledgePoint = {
  label: string
  total: number
  correct: number
  wrong: number
  accuracy?: number | null
  struggling?: {
    student_id: string
    display_name: string
    wrong: number
    total: number
  }[]
}

export type ClassMap = {
  class: RosterClass
  scope: string
  batches: BatchAccuracy[]
  points: KnowledgePoint[]
  students: {
    id: string
    display_name: string
    total: number
    correct: number
    wrong: number
    accuracy: number | null
    weak_points: string[]
  }[]
}

export type Mistake = {
  batch_id: string
  batch_title: string
  created_at: string
  page_id: string | null
  page_name: string
  page_number: number
  question_index: string | number | null
  question_title: string
  answer: string
  right_answer: string
  analysis: string
  knowledge_points: string[]
  teacher_comment: string
  box: { x: number; y: number; w: number; h: number } | null
}

export type GradebookCell = {
  status: 'submitted' | 'missing'
  page_ids: string[]
  accuracy: number | null
  wrong: number
  answers: number
}

export type GradebookBatch = {
  id: string
  title: string
  created_at: string
  subject: string | null
  grade: string | null
  submitted_count: number
  missing_count: number
  accuracy: number | null
}

export type GradebookStudent = {
  id: string
  display_name: string
  student_no: string
  seat: string
  submitted_total: number
  missing_total: number
  missing_streak: number
  accuracy: number | null
  delta: number | null
  cells: Record<string, GradebookCell>
}

export type ClassGradebook = {
  class: RosterClass
  scope: string
  batches: GradebookBatch[]
  students: GradebookStudent[]
}

export type StudentProfile = {
  student: Student
  scope: string
  batches: BatchAccuracy[]
  missing_batches?: { id: string; title: string; created_at: string }[]
  knowledge_points: KnowledgePoint[]
  mistakes: Mistake[]
  totals: {
    batches: number
    answers: number
    correct: number
    wrong: number
    accuracy: number | null
  }
}

export const rosterKey = (...parts: string[]) => gradingKey('roster', ...parts)

export const rosterApi = {
  listClasses: () => request<RosterClass[]>('/api/classes'),
  getClass: (classId: string) =>
    request<RosterClass>(`/api/classes/${classId}`),
  createClass: (body: {
    name: string
    grade?: string | null
    subject?: string | null
    mode: ClassMode
    privacy_confirmed: boolean
  }) => request<RosterClass>('/api/classes', json('POST', body)),
  updateClass: (classId: string, body: Record<string, unknown>) =>
    request<RosterClass>(`/api/classes/${classId}`, json('PATCH', body)),
  deleteClass: (classId: string) =>
    request<{ ok: boolean }>(`/api/classes/${classId}`, { method: 'DELETE' }),

  listStudents: (classId: string) =>
    request<Student[]>(`/api/classes/${classId}/students`),
  replaceStudents: (classId: string, items: StudentInput[], append: boolean) =>
    request<ImportResult>(
      `/api/classes/${classId}/students`,
      json('POST', { items, append })
    ),
  importStudents: async (
    classId: string,
    input: { text?: string; file?: File; append: boolean }
  ) => {
    const form = new FormData()
    form.append('append', String(input.append))
    if (input.text !== undefined) form.append('text', input.text)
    if (input.file) form.append('file', input.file)
    return request<ImportResult>(`/api/classes/${classId}/students/import`, {
      method: 'POST',
      body: form,
    })
  },
  updateStudent: (
    studentId: string,
    body: StudentInput & { active?: boolean }
  ) => request<Student>(`/api/students/${studentId}`, json('PATCH', body)),
  deleteStudent: (studentId: string) =>
    request<{ ok: boolean }>(`/api/students/${studentId}`, {
      method: 'DELETE',
    }),

  classBatches: (classId: string) =>
    request<
      {
        id: string
        title: string
        created_at: string
        subject: string | null
        grade: string | null
      }[]
    >(`/api/classes/${classId}/batches`),
  classMap: (classId: string) =>
    request<ClassMap>(`/api/classes/${classId}/map`),
  classGradebook: (classId: string, limit = 10) =>
    request<ClassGradebook>(
      `/api/classes/${classId}/gradebook?limit=${encodeURIComponent(limit)}`
    ),
  studentProfile: (studentId: string) =>
    request<StudentProfile>(`/api/students/${studentId}/profile`),

  batchRoster: (batchId: string) =>
    request<CollectionProgress>(`/api/batches/${batchId}/roster`),
  setBatchClass: (batchId: string, classId: string | null) =>
    request<{ batch_id: string; class_id: string | null }>(
      `/api/batches/${batchId}/class`,
      json('PUT', { class_id: classId })
    ),
  autoBind: (batchId: string) =>
    request<{ bound: number; ambiguous: string[] }>(
      `/api/batches/${batchId}/roster/auto-bind`,
      { method: 'POST' }
    ),
  setPageStudent: (pageId: string, studentId: string | null) =>
    request<{ page_id: string; student_id: string | null }>(
      `/api/pages/${pageId}/student`,
      json('PUT', { student_id: studentId })
    ),
}

// 服务端已鉴权的 GET 下载：同源 Cookie 随链接发送
export const downloadUrl = (url: string) => {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.appendChild(link)
  link.click()
  link.remove()
}

export const byStudentZipUrl = (batchId: string) =>
  `/api/batches/${batchId}/export/by-student.zip`
export const mistakesUrl = (studentId: string, format: 'html' | 'pdf') =>
  `/api/students/${studentId}/mistakes?format=${format}`

export const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`
