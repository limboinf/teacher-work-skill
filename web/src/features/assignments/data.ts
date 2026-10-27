import { type Assignment, classStudents, classes } from '@/data/mock'

export type SubmissionStatus = 'submitted' | 'missing' | 'pending' | 'late'

// 收缴状态的展示顺序即按钮顺序
export const submissionMeta: Record<
  SubmissionStatus,
  { label: string; activeClass: string }
> = {
  submitted: { label: '已交', activeClass: 'bg-emerald-600 text-white' },
  missing: { label: '未交', activeClass: 'bg-red-600 text-white' },
  pending: { label: '待补交', activeClass: 'bg-amber-500 text-white' },
  late: { label: '已补交', activeClass: 'bg-sky-600 text-white' },
}

export type GradeStatus = 'waiting' | 'grading' | 'review' | 'done'

export const gradeMeta: Record<
  GradeStatus,
  { label: string; className: string }
> = {
  waiting: { label: '待批改', className: 'bg-muted text-muted-foreground' },
  grading: {
    label: 'AI 批改中',
    className: 'bg-sky-500/15 text-sky-700 dark:text-sky-400',
  },
  review: {
    label: '待复核',
    className: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  },
  done: {
    label: '已批改',
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  },
}

export type Submissions = Record<string, SubmissionStatus>

export const isHandedIn = (s: SubmissionStatus) =>
  s === 'submitted' || s === 'late'

export const className = (id: string) =>
  classes.find((c) => c.id === id)?.name ?? ''

// 按 mock 里的已交人数生成逐人状态：前面的人已交（末尾几个算补交），其余未交/待补交交替
export function seedSubmissions(a: Assignment): Submissions {
  const list = classStudents(a.classId)
  const lateCount = Math.min(2, a.submitted)
  return Object.fromEntries(
    list.map((s, i) => {
      let status: SubmissionStatus
      if (i < a.submitted - lateCount) status = 'submitted'
      else if (i < a.submitted) status = 'late'
      else status = (i - a.submitted) % 2 === 0 ? 'missing' : 'pending'
      return [s.id, status]
    })
  )
}

export function countSubmissions(subs: Submissions) {
  const values = Object.values(subs)
  const count = (s: SubmissionStatus) => values.filter((v) => v === s).length
  return {
    total: values.length,
    handedIn: count('submitted') + count('late'),
    missing: count('missing'),
    pending: count('pending'),
  }
}

// 每个学生的批改状态由作业整体阶段推出；待复核的人按固定间隔挑，保证刷新一致
export function gradeStatusOf(
  a: Assignment,
  index: number,
  hasPhoto: boolean
): GradeStatus {
  if (!hasPhoto || a.status === 'collecting') return 'waiting'
  if (a.status === 'grading') return 'grading'
  if (a.status === 'reviewing' && index % 3 === 0) return 'review'
  return 'done'
}

// 作业流转的阶段，用于详情页顶部的进度条
export const flowSteps = ['布置', '收缴', '上传', 'AI 批改', '复核', '报告']

export function flowIndex(a: Assignment, photoCount: number) {
  switch (a.status) {
    case 'collecting':
      return photoCount > 0 ? 2 : 1
    case 'grading':
      return 3
    case 'reviewing':
      return 4
    case 'done':
      return 5
  }
}
