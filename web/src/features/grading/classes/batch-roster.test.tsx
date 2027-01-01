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

const student = (id: string, name: string) => ({
  id,
  class_id: 'c1',
  name,
  student_no: '',
  alias: '',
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
      ...student('s1', '张三'),
      pages: [{ id: 'p1', name: '张三.png', position: 0, status: 'done' }],
    },
    { ...student('s2', '李四'), pages: [] },
    { ...student('s3', '王五'), pages: [] },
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
  await userEvent.click(screen.getByRole('button', { name: '名单与进度' }))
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

  it('binds a page to a student from the table', async () => {
    vi.spyOn(rosterApi, 'setBatchClass')
    vi.spyOn(rosterApi, 'batchRoster').mockResolvedValue(progress)
    const bind = vi
      .spyOn(rosterApi, 'setPageStudent')
      .mockResolvedValue({ page_id: 'p2', student_id: 's2' })
    const screen = await showRoster()

    await userEvent.click(
      screen.getByRole('combobox', { name: '未知.jpg 的学生' })
    )
    await userEvent.click(screen.getByRole('option', { name: '李四' }))
    await vi.waitFor(() => expect(bind).toHaveBeenCalledWith('p2', 's2'))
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
    await userEvent.click(screen.getByRole('option', { name: '王五' }))
    await expect.element(screen.getByText('学生不存在')).toBeInTheDocument()
  })
})
