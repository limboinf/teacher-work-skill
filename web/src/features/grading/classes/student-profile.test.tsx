import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { useAuthStore } from '@/stores/auth-store'
import { gradingApi } from '../api'
import { rosterApi, type StudentProfile } from '../roster-api'
import { StudentProfilePage } from './student-profile'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/components/layout/page-layout', () => ({
  PageLayout: ({
    title,
    children,
    actions,
  }: {
    title: string
    children: React.ReactNode
    actions?: React.ReactNode
  }) => (
    <section>
      <h1>{title}</h1>
      {actions}
      {children}
    </section>
  ),
}))
vi.mock('../editor/rich-text', () => ({
  RichText: ({ text }: { text: string }) => <span>{text}</span>,
}))

const profile: StudentProfile = {
  student: {
    id: 's1',
    class_id: 'c1',
    class_name: '三(2)班',
    name: '李四',
    student_no: '02',
    alias: '',
    seat: '',
    active: true,
    position: 1,
    display_name: '李四',
  },
  scope: '只统计已绑定学生的页面。',
  batches: [
    {
      id: 'b1',
      title: '口算练习',
      created_at: '2026-12-02T08:00:00',
      subject: 'math',
      grade: 'g3',
      answers: 2,
      correct: 1,
      wrong: 1,
      accuracy: 0.5,
    },
  ],
  knowledge_points: [{ label: '20以内加法', total: 2, correct: 1, wrong: 1 }],
  mistakes: [
    {
      batch_id: 'b1',
      batch_title: '口算练习',
      created_at: '2026-12-02T08:00:00',
      page_id: 'p1',
      page_name: '李四.png',
      page_number: 1,
      question_index: '1',
      question_title: '计算 1+1',
      answer: '3',
      right_answer: '2',
      analysis: '',
      knowledge_points: ['20以内加法'],
      teacher_comment: '再检查一遍',
      box: { x: 40, y: 55, w: 160, h: 120 },
    },
  ],
  totals: { batches: 1, answers: 2, correct: 1, wrong: 1, accuracy: 0.5 },
}

describe('StudentProfilePage', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAuthStore.getState().auth.setSession({
      user: {
        id: 'u1',
        username: 'teacher@example.com',
        display_name: '王老师',
        role: 'teacher',
        school_id: 's1',
        school_name: '实验小学',
        must_change_password: false,
      },
      csrf_token: 'csrf',
    })
  })

  it('shows the cross-batch profile, knowledge points and mistake book', async () => {
    vi.spyOn(rosterApi, 'studentProfile').mockResolvedValue(profile)
    const screen = await render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <StudentProfilePage studentId='s1' />
      </QueryClientProvider>
    )

    await expect
      .element(screen.getByText('李四 的学情档案'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('50.0%').first()).toBeInTheDocument()
    await expect
      .element(screen.getByText('口算练习').first())
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('20以内加法').first())
      .toBeInTheDocument()
    await expect.element(screen.getByText('错题（1）')).toBeInTheDocument()
    await expect.element(screen.getByText('3')).toBeInTheDocument()
    await expect
      .element(screen.getByText('老师批语：再检查一遍'))
      .toBeInTheDocument()
    expect(screen.getByRole('img', { name: /错题截图/ })).toHaveAttribute(
      'src',
      gradingApi.cropUrl('p1', profile.mistakes[0].box!, 640)
    )
    expect(screen.getByRole('button', { name: '错题本 PDF' })).toBeEnabled()
  })

  it('explains when nothing is bound yet', async () => {
    vi.spyOn(rosterApi, 'studentProfile').mockResolvedValue({
      ...profile,
      batches: [],
      knowledge_points: [],
      mistakes: [],
      totals: { batches: 0, answers: 0, correct: 0, wrong: 0, accuracy: null },
    })
    const screen = await render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <StudentProfilePage studentId='s1' />
      </QueryClientProvider>
    )

    await expect
      .element(screen.getByText(/还没有绑定到任何已批改的作业页/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '错题本 PDF' }))
      .toBeDisabled()
  })
})
