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
    search,
    children,
    className,
  }: {
    to: string
    params?: Record<string, string>
    search?: Record<string, string | undefined>
    children: React.ReactNode
    className?: string
  }) => {
    const query = search
      ? new URLSearchParams(
          Object.entries(search).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        ).toString()
      : ''
    const base = params ? `${to}:${JSON.stringify(params)}` : to
    return (
      <a href={query ? `${base}?${query}` : base} className={className}>
        {children}
      </a>
    )
  },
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
  name: '初二(1)班',
  grade: 'g8',
  subject: 'math',
  mode: 'name',
  mode_label: '实名',
  privacy_confirmed: true,
  created_at: '2026-12-01T10:00:00',
  student_count: 42,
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
      school_name: '实验中学',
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
  it('lists classes with grade, subject, student count, mode and quick links', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([rosterClass])
    const screen = await showClasses()

    await expect.element(screen.getByText('初二(1)班')).toBeInTheDocument()
    await expect.element(screen.getByText('42 名学生')).toBeInTheDocument()
    await expect.element(screen.getByText('实名名单')).toBeInTheDocument()
    await expect.element(screen.getByText('八年级 · 数学')).toBeInTheDocument()

    expect(screen.getByRole('link', { name: '初二(1)班' })).toHaveAttribute(
      'href',
      expect.stringContaining('c1')
    )
    expect(screen.getByRole('link', { name: '收作业' })).toHaveAttribute(
      'href',
      '/grading?classId=c1'
    )
    expect(screen.getByRole('link', { name: '连拍' })).toHaveAttribute(
      'href',
      '/grading/capture?classId=c1'
    )
  })

  it('defaults to real-name mode, supports subject selection and insists on consent', async () => {
    const createSpy = vi
      .spyOn(rosterApi, 'createClass')
      .mockResolvedValue(rosterClass)
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
    const screen = await showClasses()

    await expect.element(screen.getByText(/还没有班级/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '新建班级' }))

    // 默认选中实名模式，未勾选隐私授权前不可提交
    await expect
      .element(screen.getByRole('radio', { name: /实名/ }))
      .toBeChecked()
    await userEvent.type(screen.getByLabelText('班级名称'), '初二(1)班')
    await userEvent.click(
      screen.getByRole('combobox', { name: '年级（可选）' })
    )
    await userEvent.click(screen.getByRole('option', { name: '八年级' }))
    await userEvent.click(
      screen.getByRole('combobox', { name: '学科（可选）' })
    )
    await userEvent.click(screen.getByRole('option', { name: '数学' }))

    await expect
      .element(screen.getByRole('button', { name: '创建' }))
      .toBeDisabled()
    await userEvent.click(screen.getByLabelText('隐私授权确认'))
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy).toHaveBeenCalledWith({
      name: '初二(1)班',
      grade: 'g8',
      subject: 'math',
      mode: 'name',
      privacy_confirmed: true,
    })
    await expect.element(screen.getByText(/已创建/)).toBeInTheDocument()
  })

  it('allows switching to alias mode without the consent checkbox', async () => {
    const createSpy = vi.spyOn(rosterApi, 'createClass').mockResolvedValue({
      ...rosterClass,
      name: '小兔班',
      grade: 'g7',
      subject: 'english',
      mode: 'alias',
      mode_label: '化名',
      privacy_confirmed: false,
    })
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
    const screen = await showClasses()

    await userEvent.click(screen.getByRole('button', { name: '新建班级' }))
    await userEvent.type(screen.getByLabelText('班级名称'), '小兔班')
    await userEvent.click(
      screen.getByRole('combobox', { name: '年级（可选）' })
    )
    await userEvent.click(screen.getByRole('option', { name: '七年级' }))
    await userEvent.click(
      screen.getByRole('combobox', { name: '学科（可选）' })
    )
    await userEvent.click(screen.getByRole('option', { name: '英语' }))
    await userEvent.click(screen.getByRole('radio', { name: /化名/ }))
    await userEvent.click(screen.getByRole('button', { name: '创建' }))

    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy).toHaveBeenCalledWith({
      name: '小兔班',
      grade: 'g7',
      subject: 'english',
      mode: 'alias',
      privacy_confirmed: false,
    })
  })
})
