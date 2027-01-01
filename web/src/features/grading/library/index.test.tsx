import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { type MaterialSummary, teachingApi } from '../teaching-api'
import { Library } from './index'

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
  }: {
    title: string
    children: React.ReactNode
  }) => (
    <section>
      <h1>{title}</h1>
      {children}
    </section>
  ),
}))

const material: MaterialSummary = {
  id: 'm1',
  school_id: 's1',
  owner_user_id: 'u1',
  kind: 'lesson_plan',
  kind_label: '讲评课教案',
  title: '第三单元测试·讲评课教案',
  source_batch_id: 'b1',
  batch_title: '第三单元测试',
  meta: { polished: false },
  created_at: '2027-01-01T10:00:00',
  updated_at: '2027-01-01T10:00:00',
  can_edit: true,
  summary: '# 第三单元测试·讲评课教案 学科：数学…',
}

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <Library />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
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

describe('Library', () => {
  it('lists materials, filters by kind and searches', async () => {
    const list = vi
      .spyOn(teachingApi, 'materials')
      .mockResolvedValue([material])
    const screen = await show()
    await expect
      .element(screen.getByRole('button', { name: /第三单元测试·讲评课教案/ }))
      .toBeInTheDocument()
    await expect
      .element(
        screen
          .getByRole('button', { name: /第三单元测试·讲评课教案/ })
          .getByText('讲评课教案', { exact: true })
      )
      .toBeInTheDocument()
    await expect
      .element(screen.getByText(/来自批次「第三单元测试」/))
      .toBeInTheDocument()
    expect(list).toHaveBeenCalledWith({})

    await userEvent.click(screen.getByRole('tab', { name: '班级通报草稿' }))
    await vi.waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ kind: 'notice', q: undefined })
    )
    await userEvent.click(screen.getByRole('tab', { name: '全部' }))
    await userEvent.type(
      screen.getByRole('textbox', { name: '搜索资料' }),
      '方程'
    )
    await vi.waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ kind: undefined, q: '方程' })
    )
  })

  it('opens a material for editing, copies and deletes it', async () => {
    vi.spyOn(teachingApi, 'materials').mockResolvedValue([material])
    vi.spyOn(teachingApi, 'material').mockResolvedValue({
      ...material,
      body: '# 第三单元测试·讲评课教案\n\n学科：数学',
    })
    const update = vi.spyOn(teachingApi, 'updateMaterial').mockResolvedValue({
      ...material,
      body: '改过的正文',
    })
    const remove = vi
      .spyOn(teachingApi, 'deleteMaterial')
      .mockResolvedValue({ ok: true })
    const screen = await show()
    await userEvent.click(
      screen.getByRole('button', { name: /第三单元测试·讲评课教案/ })
    )
    const body = screen.getByRole('textbox', { name: '资料正文' })
    await expect
      .element(body)
      .toHaveValue('# 第三单元测试·讲评课教案\n\n学科：数学')
    await expect
      .element(screen.getByRole('link', { name: '第三单元测试' }))
      .toHaveAttribute('href', '/grading/$batchId:{"batchId":"b1"}')

    await userEvent.fill(body, '改过的正文')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith('m1', { body: '改过的正文' })
    )
    await expect.element(screen.getByText('已保存')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '复制' }))
    await vi.waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('改过的正文')
    )

    await userEvent.click(screen.getByRole('button', { name: '删除' }))
    await expect.element(screen.getByText('删除这份资料？')).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: '删除', exact: true }).last()
    )
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('m1'))
  })

  it('shows an empty hint when nothing has been saved yet', async () => {
    vi.spyOn(teachingApi, 'materials').mockResolvedValue([])
    const screen = await show()
    await expect.element(screen.getByText(/这里还没有资料/)).toBeInTheDocument()
  })
})
