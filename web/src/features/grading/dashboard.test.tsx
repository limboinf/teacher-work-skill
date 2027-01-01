import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { useAuthStore } from '@/stores/auth-store'
import { type BatchSummary, gradingApi } from './api'
import { TeacherDashboard } from './dashboard'
import { rosterApi, type RosterClass } from './roster-api'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    search,
    children,
  }: {
    to: string
    params?: Record<string, string>
    search?: Record<string, string>
    children: React.ReactNode
  }) => {
    const query = search ? `?${new URLSearchParams(search).toString()}` : ''
    const suffix = params ? `:${JSON.stringify(params)}` : ''
    return <a href={`${to}${suffix}${query}`}>{children}</a>
  },
}))

vi.mock('@/components/layout/page-layout', () => ({
  PageLayout: ({
    title,
    actions,
    children,
  }: {
    title: string
    actions?: React.ReactNode
    children: React.ReactNode
  }) => (
    <section>
      <h1>{title}</h1>
      {actions}
      {children}
    </section>
  ),
}))

const class1: RosterClass = {
  id: 'c1',
  name: '初二(1)班',
  grade: 'g8',
  subject: 'math',
  mode: 'name',
  mode_label: '实名',
  privacy_confirmed: true,
  created_at: '2026-12-01T10:00:00',
  student_count: 45,
  can_edit: true,
}

const batch1: BatchSummary = {
  id: 'b1',
  title: '一元一次方程练习',
  created_at: '2026-12-10T18:00:00',
  mode: 'step',
  owner_user_id: 'u1',
  owner_name: '王老师',
  can_edit: true,
  subject: 'math',
  subject_label: '数学',
  grade: 'g8',
  grade_label: '八年级',
  total: 43,
  done: 43,
  failed: 0,
  pending: 0,
  class_id: 'c1',
  class_name: '初二(1)班',
  submitted_count: 43,
  missing_count: 2,
  unreviewed_count: 6,
}

const showDashboard = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TeacherDashboard />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  useAuthStore.getState().auth.setSession({
    user: {
      id: 'u1',
      username: 'teacher@example.com',
      display_name: '王老师',
      role: 'teacher',
      school_id: 's1',
      school_name: '示范初中',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })
})

describe('TeacherDashboard', () => {
  it('guides a new teacher to create the first class when none exist', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
    vi.spyOn(gradingApi, 'listBatches').mockResolvedValue([])
    const screen = await showDashboard()

    await expect.element(screen.getByText('王老师的工作台')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('link', { name: /去新建第一个班级/ }))
      .toHaveAttribute('href', '/classes')
  })

  it('shows class cards with latest homework progress and pending action items', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([class1])
    vi.spyOn(gradingApi, 'listBatches').mockResolvedValue([batch1])
    const screen = await showDashboard()

    await expect
      .element(screen.getByRole('link', { name: '初二(1)班', exact: true }))
      .toBeInTheDocument()
    await expect.element(screen.getByText('八年级 · 数学')).toBeInTheDocument()
    await expect.element(screen.getByText('实交 43/45')).toBeInTheDocument()
    await expect
      .element(screen.getByText('缺交 2').first())
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('待复核 6').first())
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('link', { name: /收今天作业/ }))
      .toHaveAttribute('href', '/grading?classId=c1')
    await expect
      .element(screen.getByRole('link', { name: '连拍', exact: true }))
      .toHaveAttribute('href', '/grading/capture?classId=c1')
    await expect
      .element(screen.getByRole('link', { name: /看台账/ }))
      .toHaveAttribute('href', expect.stringContaining('c1'))
  })
})
