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
import {
  type ClassGradebook,
  rosterApi,
  type RosterClass,
  type Student,
} from '../roster-api'
import { ClassDetail } from './class-detail'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    search,
    children,
    className,
    title,
  }: {
    to: string
    params?: Record<string, string>
    search?: Record<string, string | undefined>
    children: React.ReactNode
    className?: string
    title?: string
  }) => {
    let href = to
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        href = href.replace(`$${k}`, v)
      }
    }
    const query = search
      ? new URLSearchParams(
          Object.entries(search).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        ).toString()
      : ''
    return (
      <a href={query ? `${href}?${query}` : href} className={className} title={title}>
        {children}
      </a>
    )
  },
}))

vi.mock('@/components/layout/page-layout', () => ({
  PageLayout: ({
    title,
    description,
    children,
    actions,
  }: {
    title: string
    description?: string
    children: React.ReactNode
    actions?: React.ReactNode
  }) => (
    <section>
      <h1>{title}</h1>
      {description && <p>{description}</p>}
      <div>{actions}</div>
      {children}
    </section>
  ),
}))

const mockClass: RosterClass = {
  id: 'c1',
  name: '初二(1)班',
  grade: 'g8',
  subject: 'math',
  mode: 'name',
  mode_label: '实名',
  privacy_confirmed: true,
  created_at: '2026-12-01T10:00:00',
  student_count: 3,
  can_edit: true,
}

const mockStudents: Student[] = [
  {
    id: 's1',
    class_id: 'c1',
    name: '张三',
    student_no: '01',
    alias: '',
    seat: '1组1号',
    active: true,
    position: 0,
    display_name: '张三',
  },
  {
    id: 's2',
    class_id: 'c1',
    name: '李四',
    student_no: '02',
    alias: '',
    seat: '1组2号',
    active: true,
    position: 1,
    display_name: '李四',
  },
  {
    id: 's3',
    class_id: 'c1',
    name: '王五',
    student_no: '03',
    alias: '',
    seat: '2组1号',
    active: true,
    position: 2,
    display_name: '王五',
  },
]

const mockGradebook: ClassGradebook = {
  class: mockClass,
  scope: '仅统计已绑定学生的页面。',
  batches: [
    {
      id: 'b2',
      title: '二次根式练习',
      created_at: '2026-12-10T09:00:00',
      subject: 'math',
      grade: 'g8',
      submitted_count: 2,
      missing_count: 1,
      accuracy: 0.7,
    },
    {
      id: 'b1',
      title: '勾股定理小测',
      created_at: '2026-12-08T09:00:00',
      subject: 'math',
      grade: 'g8',
      submitted_count: 2,
      missing_count: 1,
      accuracy: 0.85,
    },
  ],
  students: [
    {
      id: 's1',
      display_name: '张三',
      student_no: '01',
      seat: '1组1号',
      submitted_total: 2,
      missing_total: 0,
      missing_streak: 0,
      accuracy: 0.9,
      delta: 0.1,
      cells: {
        b2: {
          status: 'submitted',
          page_ids: ['p10'],
          accuracy: 0.95,
          wrong: 1,
          answers: 20,
        },
        b1: {
          status: 'submitted',
          page_ids: ['p01'],
          accuracy: null,
          wrong: 0,
          answers: 0,
        },
      },
    },
    {
      id: 's2',
      display_name: '李四',
      student_no: '02',
      seat: '1组2号',
      submitted_total: 0,
      missing_total: 2,
      missing_streak: 2,
      accuracy: null,
      delta: null,
      cells: {
        b2: {
          status: 'missing',
          page_ids: [],
          accuracy: null,
          wrong: 0,
          answers: 0,
        },
        b1: {
          status: 'missing',
          page_ids: [],
          accuracy: null,
          wrong: 0,
          answers: 0,
        },
      },
    },
    {
      id: 's3',
      display_name: '王五',
      student_no: '03',
      seat: '2组1号',
      submitted_total: 2,
      missing_total: 0,
      missing_streak: 0,
      accuracy: 0.72,
      delta: -0.15,
      cells: {
        b2: {
          status: 'submitted',
          page_ids: ['p12'],
          accuracy: 0.55,
          wrong: 9,
          answers: 20,
        },
        b1: {
          status: 'submitted',
          page_ids: ['p03'],
          accuracy: 0.85,
          wrong: 3,
          answers: 20,
        },
      },
    },
  ],
}

const showClassDetail = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <ClassDetail classId='c1' />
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
  vi.spyOn(rosterApi, 'getClass').mockResolvedValue(mockClass)
  vi.spyOn(rosterApi, 'listStudents').mockResolvedValue(mockStudents)
  vi.spyOn(rosterApi, 'classGradebook').mockResolvedValue(mockGradebook)
})

describe('ClassDetail', () => {
  it('renders top action links, edit class dialog, and default gradebook with filters', async () => {
    const updateClassSpy = vi
      .spyOn(rosterApi, 'updateClass')
      .mockResolvedValue({ ...mockClass, name: '初二(1)班数学', subject: 'english' })
    const screen = await showClassDetail()

    // 顶部直发作业和连拍链接
    await expect
      .element(screen.getByRole('link', { name: '收今天作业' }))
      .toHaveAttribute('href', '/grading?classId=c1')
    await expect
      .element(screen.getByRole('link', { name: '手机连拍' }))
      .toHaveAttribute('href', '/grading/capture?classId=c1')

    // 默认选中作业台账 Tab
    await expect
      .element(screen.getByRole('tab', { name: '作业台账' }))
      .toHaveAttribute('aria-selected', 'true')

    // 汇总指标与台账单元格
    await expect.element(screen.getByText('1 人')).toBeInTheDocument()
    await expect.element(screen.getByText('连缺 2 次')).toBeInTheDocument()
    await expect.element(screen.getByText('+10.0%')).toBeInTheDocument()
    await expect.element(screen.getByText('-15.0%')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('link', { name: '95.0%' }))
      .toHaveAttribute('href', '/grading/b2?page=p10')
    await expect
      .element(screen.getByRole('link', { name: '已交' }))
      .toHaveAttribute('href', '/grading/b1?page=p01')
    await expect
      .element(screen.getByRole('link', { name: '张三' }))
      .toHaveAttribute('href', '/classes/students/s1')

    // 筛选：有缺交 -> 仅剩李四
    await userEvent.click(screen.getByRole('button', { name: /有缺交/ }))
    await expect.element(screen.getByRole('link', { name: '李四' })).toBeInTheDocument()
    await expect
      .element(screen.getByRole('link', { name: '张三' }))
      .not.toBeInTheDocument()

    // 筛选：重点关注 -> 李四（连续缺交 >= 2）与王五（退步 > 10%）
    await userEvent.click(screen.getByRole('button', { name: /重点关注/ }))
    await expect.element(screen.getByRole('link', { name: '李四' })).toBeInTheDocument()
    await expect.element(screen.getByRole('link', { name: '王五' })).toBeInTheDocument()
    await expect
      .element(screen.getByRole('link', { name: '张三' }))
      .not.toBeInTheDocument()

    // 编辑班级
    await userEvent.click(screen.getByRole('button', { name: '编辑班级' }))
    const nameInput = screen.getByLabelText('班级名称')
    await userEvent.clear(nameInput)
    await userEvent.type(nameInput, '初二(1)班数学')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await vi.waitFor(() => expect(updateClassSpy).toHaveBeenCalledTimes(1))
    expect(updateClassSpy).toHaveBeenCalledWith('c1', {
      name: '初二(1)班数学',
      grade: 'g8',
      subject: 'math',
    })
  })

  it('supports searching, adding a single student, and editing a student in the roster tab', async () => {
    const replaceSpy = vi
      .spyOn(rosterApi, 'replaceStudents')
      .mockResolvedValue({
        added: [{ id: 's4', name: '赵六', student_no: '04', seat: '2组2号' }],
        skipped: [],
        students: mockStudents,
      })
    const updateStudentSpy = vi
      .spyOn(rosterApi, 'updateStudent')
      .mockResolvedValue({
        ...mockStudents[0],
        name: '张三丰',
        seat: '3组1号',
        display_name: '张三丰',
      })

    const screen = await showClassDetail()

    // 切到名单 Tab
    await userEvent.click(screen.getByRole('tab', { name: '名单' }))
    await expect.element(screen.getByText('张三').first()).toBeInTheDocument()

    // 搜索过滤
    const searchInput = screen.getByLabelText('搜索学生')
    await userEvent.type(searchInput, '2组1号')
    await expect.element(screen.getByText('王五').first()).toBeInTheDocument()
    await expect.element(screen.getByText('张三')).not.toBeInTheDocument()
    await userEvent.clear(searchInput)

    // 单个新增转学生
    await userEvent.click(screen.getByRole('button', { name: '新增学生' }))
    await userEvent.type(screen.getByLabelText(/姓名/), '赵六')
    await userEvent.type(screen.getByLabelText(/学号/), '04')
    await userEvent.type(screen.getByLabelText(/座号/), '2组2号')
    await userEvent.click(screen.getByRole('button', { name: '添加' }))

    await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledTimes(1))
    expect(replaceSpy).toHaveBeenCalledWith(
      'c1',
      [{ name: '赵六', student_no: '04', alias: '', seat: '2组2号' }],
      true
    )

    // 编辑第一位学生
    await userEvent.click(
      screen.getByRole('button', { name: '编辑', exact: true }).first()
    )
    const editName = screen.getByLabelText('姓名')
    await userEvent.clear(editName)
    await userEvent.type(editName, '张三丰')
    const editSeat = screen.getByLabelText('座号')
    await userEvent.clear(editSeat)
    await userEvent.type(editSeat, '3组1号')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await vi.waitFor(() => expect(updateStudentSpy).toHaveBeenCalledTimes(1))
    expect(updateStudentSpy).toHaveBeenCalledWith('s1', {
      name: '张三丰',
      student_no: '01',
      alias: '',
      seat: '3组1号',
    })
  })
})
