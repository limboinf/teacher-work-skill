import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import {
  rosterApi,
  type CollectionProgress,
  type RosterClass,
} from '../roster-api'
import { BatchRoster } from './batch-roster'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}))

const rosterClass: RosterClass = {
  id: 'c1',
  name: '三(2)班',
  grade: 'g3',
  subject: null,
  mode: 'name',
  mode_label: '实名',
  privacy_confirmed: true,
  created_at: '2026-12-01T10:00:00',
  student_count: 3,
  can_edit: true,
}

const student = (
  id: string,
  name: string,
  extra?: { student_no?: string; alias?: string }
) => ({
  id,
  class_id: 'c1',
  name,
  student_no: extra?.student_no ?? '',
  alias: extra?.alias ?? '',
  seat: '',
  active: true,
  position: 0,
  display_name: name,
})

const progress: CollectionProgress = {
  batch_id: 'b1',
  class_id: 'c1',
  class: rosterClass,
  students: [
    {
      ...student('s1', '张三', { student_no: '01' }),
      pages: [{ id: 'p1', name: '张三.png', position: 0, status: 'done' }],
    },
    { ...student('s2', '李四', { student_no: '02' }), pages: [] },
    {
      ...student('s3', '王五', { student_no: '03', alias: '小王' }),
      pages: [],
    },
  ],
  submitted: [],
  missing: [],
  unbound: [{ id: 'p2', name: '未知.jpg', position: 1, status: 'pending' }],
}
progress.submitted = [progress.students[0]]
progress.missing = [progress.students[1], progress.students[2]]

const showRoster = async () => {
  const screen = await render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <BatchRoster batchId='b1' batchTitle='口算练习' />
    </QueryClientProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: '名单与收齐' }))
  return screen
}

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
  vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([rosterClass])
})

describe('BatchRoster', () => {
  it('links a class, matches pages by file name and shows who is missing', async () => {
    let linked = false
    const setClass = vi
      .spyOn(rosterApi, 'setBatchClass')
      .mockImplementation(async () => {
        linked = true
        return { batch_id: 'b1', class_id: 'c1' }
      })
    const autoBind = vi
      .spyOn(rosterApi, 'autoBind')
      .mockResolvedValue({ bound: 1, ambiguous: [] })
    vi.spyOn(rosterApi, 'batchRoster').mockImplementation(async () =>
      linked ? progress : { ...progress, class_id: null, class: null }
    )
    const screen = await showRoster()

    await expect.element(screen.getByText(/关联班级后/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '班级' }))
    await userEvent.click(
      screen.getByRole('option', { name: '三(2)班（3 人）' })
    )
    await vi.waitFor(() => expect(setClass).toHaveBeenCalledWith('b1', 'c1'))

    // 关联后进度刷新，出现匹配按钮与缺交名单
    await vi.waitFor(() =>
      expect(
        screen.getByRole('button', { name: /按文件名匹配/ })
      ).toBeInTheDocument()
    )

    await userEvent.click(screen.getByRole('button', { name: /按文件名匹配/ }))
    await vi.waitFor(() => expect(autoBind).toHaveBeenCalledWith('b1'))
    await expect
      .element(screen.getByText(/已按文件名匹配 1 页/))
      .toBeInTheDocument()
    await expect.element(screen.getByText('已交 1')).toBeInTheDocument()
    await expect.element(screen.getByText('缺交 2')).toBeInTheDocument()
    await expect
      .element(screen.getByText(/缺交：李四、王五/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText(/未绑定：未知.jpg/))
      .toBeInTheDocument()
    expect(screen.getByRole('link', { name: /管理名单/ })).toHaveAttribute(
      'href',
      '/classes/$classId'
    )
  })

  it('previews page thumbnails inside the dialog without opening a new tab', async () => {
    vi.spyOn(rosterApi, 'batchRoster').mockResolvedValue(progress)
    const screen = await showRoster()

    await userEvent.click(screen.getByRole('button', { name: '预览 张三.png' }))
    const preview = screen.getByRole('region', { name: '作业大图预览' })
    await expect.element(preview).toBeInTheDocument()
    await expect
      .element(screen.getByAltText('张三.png 大图预览'))
      .toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '下一页' }))
    await expect
      .element(screen.getByAltText('未知.jpg 大图预览'))
      .toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '关闭预览' }))
    await expect.element(preview).not.toBeInTheDocument()
  })

  it('searches students by name/student_no/alias, shows bound counts and binds a page', async () => {
    vi.spyOn(rosterApi, 'setBatchClass')
    vi.spyOn(rosterApi, 'batchRoster').mockResolvedValue(progress)
    const bind = vi
      .spyOn(rosterApi, 'setPageStudent')
      .mockResolvedValue({ page_id: 'p2', student_id: 's3' })
    const screen = await showRoster()

    await userEvent.click(
      screen.getByRole('combobox', { name: '未知.jpg 的学生' })
    )
    // 显示已绑页数
    await expect
      .element(screen.getByText('张三 · 01（已绑 1 页）'))
      .toBeInTheDocument()

    // 按化名搜索过滤
    await userEvent.fill(
      screen.getByPlaceholder('搜索姓名、学号、化名…'),
      '小王'
    )
    await expect.element(screen.getByText('王五 · 03')).toBeInTheDocument()
    await expect
      .element(screen.getByText('张三 · 01（已绑 1 页）'))
      .not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('option', { name: /王五 · 03/ }))
    await vi.waitFor(() => expect(bind).toHaveBeenCalledWith('p2', 's3'))
  })

  it('copies the missing student list with one click and shows a toast', async () => {
    vi.spyOn(rosterApi, 'batchRoster').mockResolvedValue(progress)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const screen = await showRoster()

    await userEvent.click(
      screen.getByRole('button', { name: /一键复制缺交名单/ })
    )
    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        '《口算练习》缺交（2人）：李四、王五'
      )
    )
    await expect.element(screen.getByText('已复制缺交名单')).toBeInTheDocument()
  })

  it('reports a failed binding as a toast', async () => {
    vi.spyOn(rosterApi, 'batchRoster').mockResolvedValue(progress)
    vi.spyOn(rosterApi, 'setPageStudent').mockRejectedValue(
      new Error('学生不存在')
    )
    const screen = await showRoster()

    await userEvent.click(
      screen.getByRole('combobox', { name: '张三.png 的学生' })
    )
    await userEvent.click(screen.getByRole('option', { name: /王五 · 03/ }))
    await expect.element(screen.getByText('学生不存在')).toBeInTheDocument()
  })
})
