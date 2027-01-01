import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  FALLBACK_TASK_TYPES,
  gradingApi,
} from '../api'
import { rosterApi, type RosterClass } from '../roster-api'
import { Classes } from './index'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    children,
  }: {
    to: string
    params?: Record<string, string>
    children: React.ReactNode
  }) => (
    <a href={params ? `${to}:${JSON.stringify(params)}` : to}>{children}</a>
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

const rosterClass: RosterClass = {
  id: 'c1',
  name: '三(2)班',
  grade: 'g3',
  subject: null,
  mode: 'alias',
  mode_label: '化名',
  privacy_confirmed: false,
  created_at: '2026-12-01T10:00:00',
  student_count: 3,
  can_edit: true,
}

const showClasses = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <Classes />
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
      school_name: '实验小学',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })
  vi.spyOn(gradingApi, 'getOptions').mockResolvedValue({
    subjects: FALLBACK_SUBJECTS,
    grades: FALLBACK_GRADES,
    task_types: FALLBACK_TASK_TYPES,
    profiles: {},
  })
})

describe('Classes', () => {
  it('lists classes with student count and roster mode', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([rosterClass])
    const screen = await showClasses()

    await expect.element(screen.getByText('三(2)班')).toBeInTheDocument()
    await expect.element(screen.getByText('3 名学生')).toBeInTheDocument()
    await expect.element(screen.getByText('化名名单')).toBeInTheDocument()
    await expect.element(screen.getByText('三年级')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /三\(2\)班/ })).toHaveAttribute(
      'href',
      expect.stringContaining('c1')
    )
  })

  it('creates a class and insists on consent for real names', async () => {
    const createSpy = vi.spyOn(rosterApi, 'createClass').mockResolvedValue({
      ...rosterClass,
      mode: 'name',
      mode_label: '实名',
      privacy_confirmed: true,
    })
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
    const screen = await showClasses()

    await expect.element(screen.getByText(/还没有班级/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '新建班级' }))
    await userEvent.type(screen.getByLabelText('班级名称'), '四年级 1 班')

    // 默认化名模式可直接创建；切到实名校验授权勾选
    await userEvent.click(screen.getByRole('radio', { name: /实名/ }))
    await expect
      .element(screen.getByRole('button', { name: '创建' }))
      .toBeDisabled()
    await userEvent.click(screen.getByLabelText('隐私授权确认'))
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy).toHaveBeenCalledWith({
      name: '四年级 1 班',
      grade: null,
      mode: 'name',
      privacy_confirmed: true,
    })
    await expect.element(screen.getByText(/已创建/)).toBeInTheDocument()
  })

  it('creates an alias-mode class without the consent checkbox', async () => {
    const createSpy = vi
      .spyOn(rosterApi, 'createClass')
      .mockResolvedValue(rosterClass)
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
    const screen = await showClasses()

    await userEvent.click(screen.getByRole('button', { name: '新建班级' }))
    await userEvent.type(screen.getByLabelText('班级名称'), '小兔班')
    await userEvent.click(
      screen.getByRole('combobox', { name: '年级（可选）' })
    )
    await userEvent.click(screen.getByRole('option', { name: '二年级' }))
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy).toHaveBeenCalledWith({
      name: '小兔班',
      grade: 'g2',
      mode: 'alias',
      privacy_confirmed: false,
    })
  })
})
