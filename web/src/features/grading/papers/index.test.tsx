import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { paperApi, type Paper } from '../answer-key-api'
import { Papers } from './index'

const navigate = vi.fn()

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
  useNavigate: () => navigate,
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

const paper: Paper = {
  paper_id: 'pp1',
  name: '第三单元测试卷',
  edition: 'A 卷',
  created_at: '2026-12-31T10:00:00',
  latest_version: 2,
  confirmed_versions: 1,
  batch_count: 3,
}

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <Papers />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  navigate.mockReset()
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

describe('Papers', () => {
  it('lists papers with version and usage badges', async () => {
    vi.spyOn(paperApi, 'listPapers').mockResolvedValue([
      paper,
      {
        ...paper,
        paper_id: 'pp2',
        name: '第四单元测试卷',
        edition: null,
        latest_version: null,
        confirmed_versions: 0,
        batch_count: 0,
      },
    ])
    const screen = await show()
    await expect.element(screen.getByText('第三单元测试卷')).toBeInTheDocument()
    await expect.element(screen.getByText('已确认 1 版')).toBeInTheDocument()
    await expect.element(screen.getByText('最新 v2')).toBeInTheDocument()
    await expect.element(screen.getByText('3 个批次在用')).toBeInTheDocument()
    await expect.element(screen.getByText('草稿中')).toBeInTheDocument()
    await expect
      .element(screen.getByText('卷版 A 卷 · 2026-12-31'))
      .toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /第三单元测试卷/ })
    ).toHaveAttribute('href', '/papers/$paperId:{"paperId":"pp1"}')
  })

  it('creates a paper and opens it for answer entry', async () => {
    const createSpy = vi.spyOn(paperApi, 'createPaper').mockResolvedValue({
      ...paper,
      paper_id: 'pp9',
      name: '期中卷',
      edition: 'B 卷',
      latest_version: null,
      confirmed_versions: 0,
      batch_count: 0,
    })
    vi.spyOn(paperApi, 'listPapers').mockResolvedValue([])
    const screen = await show()
    await expect.element(screen.getByText(/还没有答案模板/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '新建试卷' }))
    await userEvent.type(screen.getByLabelText('试卷名称'), '期中卷')
    await userEvent.type(screen.getByLabelText('卷版（可选）'), 'B 卷')
    await userEvent.click(
      screen.getByRole('button', { name: '创建并录入答案' })
    )

    await vi.waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith({
        name: '期中卷',
        edition: 'B 卷',
      })
    )
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/papers/$paperId',
        params: { paperId: 'pp9' },
      })
    )
    await expect
      .element(screen.getByText(/已创建「期中卷」/))
      .toBeInTheDocument()
  })
})
