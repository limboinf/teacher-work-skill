import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { gradingApi, type Batch } from './api'
import { GradingBatch } from './batch'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))
vi.mock('@/components/ui/sidebar', () => ({
  useSidebar: () => ({ open: true, setOpen: vi.fn() }),
}))
vi.mock('@/components/layout/header', () => ({
  Header: ({ children }: { children: React.ReactNode }) => (
    <header>{children}</header>
  ),
}))
vi.mock('@/components/layout/main', () => ({
  Main: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}))
vi.mock('@/components/config-drawer', () => ({ ConfigDrawer: () => null }))
vi.mock('@/components/profile-dropdown', () => ({
  ProfileDropdown: () => null,
}))
vi.mock('@/components/theme-switch', () => ({ ThemeSwitch: () => null }))
vi.mock('./editor/paper-editor', () => ({
  PaperEditor: ({ readOnly }: { readOnly?: boolean }) => (
    <p>{readOnly ? '只读详情' : '可编辑详情'}</p>
  ),
}))

const batch: Batch = {
  id: 'b1',
  title: '本校作业',
  created_at: '',
  mode: 'step',
  total: 1,
  done: 0,
  failed: 1,
  pending: 0,
  owner_user_id: 'teacher2',
  owner_name: '李老师',
  can_edit: false,
  running: false,
  eta_seconds: 0,
  pages: [
    {
      id: 'p1',
      position: 0,
      name: '1.png',
      status: 'failed',
      job_id: null,
      error: '批改失败',
      reviewed: false,
      width: 300,
      height: 400,
      question_count: null,
      cloud_status: null,
      submitted_at: null,
    },
  ],
}
const showBatch = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <GradingBatch batchId='b1' />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  useAuthStore
    .getState()
    .auth.setSession({
      user: {
        id: 'admin1',
        username: 'admin',
        display_name: '管理员',
        role: 'school_admin',
        school_id: 's1',
        school_name: '学校',
        must_change_password: false,
      },
      csrf_token: 'csrf',
    })
})

describe('school administrator grading detail permissions', () => {
  it("hides failed-page retry when viewing another teacher's batch", async () => {
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue(batch)
    const retry = vi.spyOn(gradingApi, 'retryPage')
    const screen = await showBatch()
    await expect
      .element(screen.getByText('李老师的作业 · 只读'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: /重新提交/ }))
      .not.toBeInTheDocument()
    expect(retry).not.toHaveBeenCalled()
  })

  it("keeps retry enabled for the administrator's own batch", async () => {
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue({
      ...batch,
      owner_user_id: 'admin1',
      can_edit: true,
    })
    const retry = vi
      .spyOn(gradingApi, 'retryPage')
      .mockResolvedValue({ running: true })
    const screen = await showBatch()
    await userEvent.click(screen.getByRole('button', { name: /重新提交/ }))
    expect(retry).toHaveBeenCalledWith('p1', true)
  })

  it("passes read-only mode into the result editor for another teacher's completed work", async () => {
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue({
      ...batch,
      pages: [{ ...batch.pages[0], status: 'done' }],
    })
    const screen = await showBatch()
    await expect.element(screen.getByText('只读详情')).toBeInTheDocument()
  })
})
