import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { answerKeyApi, paperApi } from './answer-key-api'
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
vi.mock('./editor/question-strip', () => ({
  QuestionStrip: ({
    readOnly,
    pages,
  }: {
    readOnly?: boolean
    pages: { id: string }[]
  }) => <p>{`按题视图 ${pages.length} 页 ${readOnly ? '只读' : '可编辑'}`}</p>,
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
  useAuthStore.getState().auth.setSession({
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
      done: 1,
      pages: [{ ...batch.pages[0], status: 'done' }],
    })
    const screen = await showBatch()
    await expect.element(screen.getByText('只读详情')).toBeInTheDocument()
    // 只读查看者可以看学情讲评，但不能重命名、补传或删除
    await expect.element(screen.getByText('学情讲评')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '批次操作' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '更多工具' }))
      .not.toBeInTheDocument()
  })

  it('lets the owner rename the batch from the header menu', async () => {
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue({
      ...batch,
      owner_user_id: 'admin1',
      can_edit: true,
      done: 1,
      pages: [{ ...batch.pages[0], status: 'done' }],
    })
    const rename = vi
      .spyOn(gradingApi, 'renameBatch')
      .mockResolvedValue({ id: 'b1', title: '第五周作业' })
    const screen = await showBatch()
    await userEvent.click(screen.getByRole('button', { name: '批次操作' }))
    await userEvent.click(screen.getByText('重命名批次'))
    const input = screen.getByLabelText('批次名称')
    await expect.element(input).toHaveValue('本校作业')
    await userEvent.fill(input, '  第五周作业  ')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(rename).toHaveBeenCalledWith('b1', '第五周作业')
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
  })

  it('appends uploaded pages to the batch from the owner menu', async () => {
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue({
      ...batch,
      owner_user_id: 'admin1',
      can_edit: true,
      done: 1,
      pages: [{ ...batch.pages[0], status: 'done' }],
    })
    const addPages = vi
      .spyOn(gradingApi, 'addPages')
      .mockResolvedValue({ ids: ['p2'], running: true })
    const screen = await showBatch()
    await userEvent.upload(screen.getByLabelText('补传作业页'), [
      new File(['x'], '补传.png', { type: 'image/png' }),
      new File(['y'], '说明.txt', { type: 'text/plain' }),
    ])
    expect(addPages).toHaveBeenCalledTimes(1)
    expect(addPages.mock.calls[0][0]).toBe('b1')
    expect(addPages.mock.calls[0][1].map((f) => f.name)).toEqual(['补传.png'])
  })

  it('switches between per-page review and the by-question strip', async () => {
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue({
      ...batch,
      owner_user_id: 'admin1',
      can_edit: true,
      done: 1,
      pages: [{ ...batch.pages[0], status: 'done' }],
    })
    const screen = await showBatch()
    await expect.element(screen.getByText('可编辑详情')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '按题复核' }))
    await expect
      .element(screen.getByText('按题视图 1 页 可编辑'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('可编辑详情')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '逐页复核' }))
    await expect.element(screen.getByText('可编辑详情')).toBeInTheDocument()
  })

  it('shows class badge, folds advanced tools into 更多工具, and filters left thumbnails', async () => {
    vi.spyOn(paperApi, 'listPapers').mockResolvedValue([])
    vi.spyOn(answerKeyApi, 'submissions').mockResolvedValue({
      groups: [],
      suggested: [],
    })
    vi.spyOn(gradingApi, 'getBatch').mockResolvedValue({
      ...batch,
      owner_user_id: 'admin1',
      can_edit: true,
      class_id: 'c1',
      class_name: '初二(3)班',
      total: 3,
      done: 2,
      failed: 0,
      pending: 1,
      pages: [
        {
          ...batch.pages[0],
          id: 'p1',
          position: 0,
          name: 'scan-001.png',
          status: 'done',
          reviewed: true,
          student_id: 's1',
          student_name: '张三',
        },
        {
          ...batch.pages[0],
          id: 'p2',
          position: 1,
          name: 'scan-002.png',
          status: 'done',
          reviewed: false,
          student_id: null,
          student_name: null,
        },
        {
          ...batch.pages[0],
          id: 'p3',
          position: 2,
          name: 'scan-003.png',
          status: 'pending',
          reviewed: false,
          student_id: 's2',
          student_name: '李四',
        },
      ],
    })

    const screen = await showBatch()

    // 顶栏显示班级徽章，且低频工具收纳在「更多工具」下
    await expect.element(screen.getByText('初二(3)班')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '更多工具' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '标准答案' }))
      .not.toBeInTheDocument()

    // 左侧缩略图突出学生名与未认领标签
    await expect.element(screen.getByText('张三')).toBeInTheDocument()
    await expect.element(screen.getByText('李四')).toBeInTheDocument()
    await expect.element(screen.getByText('scan-002.png')).toBeInTheDocument()

    // 筛选「待复核」（done && !reviewed）只剩 p2
    const filterBar = screen.getByRole('group', { name: '筛选作业页' })
    await userEvent.click(filterBar.getByRole('button', { name: /待复核/ }))
    await expect.element(screen.getByText('scan-002.png')).toBeInTheDocument()
    await expect
      .element(screen.getByText('scan-001.png'))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText('scan-003.png'))
      .not.toBeInTheDocument()

    // 筛选「未认领」（!student_id）只剩 p2
    await userEvent.click(filterBar.getByRole('button', { name: /未认领/ }))
    await expect.element(screen.getByText('scan-002.png')).toBeInTheDocument()
    await expect.element(screen.getByText('张三')).not.toBeInTheDocument()

    // 切回「全部」
    await userEvent.click(filterBar.getByRole('button', { name: /全部/ }))
    await expect.element(screen.getByText('张三')).toBeInTheDocument()
    await expect.element(screen.getByText('李四')).toBeInTheDocument()

    // 从「更多工具」打开「标准答案批改」和「跨页合并批改」
    await userEvent.click(screen.getByRole('button', { name: '更多工具' }))
    await userEvent.click(screen.getByText('标准答案批改'))
    await expect
      .element(screen.getByRole('heading', { name: '标准答案批改' }))
      .toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await expect
      .element(screen.getByRole('heading', { name: '标准答案批改' }))
      .not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '更多工具' }))
    await userEvent.click(screen.getByText('跨页合并批改'))
    await expect
      .element(screen.getByRole('heading', { name: '跨页合并批改' }))
      .toBeInTheDocument()
  })
})
