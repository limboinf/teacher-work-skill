import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { gradingApi, type GradingOptions, type LearningReport } from './api'
import { BatchReport } from './report'

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({
    to,
    params,
    children,
    ...rest
  }: {
    to: string
    params?: Record<string, string>
    children: React.ReactNode
  }) => {
    const href = params
      ? Object.entries(params).reduce(
          (acc, [key, value]) => acc.replace(`$${key}`, value),
          to
        )
      : to
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    )
  },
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

const mockOptions = {
  subjects: [],
  grades: [],
  task_types: [],
  profiles: {},
} as GradingOptions

const makeWrongStudents = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    student_id: `stu-${i + 1}`,
    display_name: i === 0 ? '张三' : `学生${i + 1}`,
    page_id: `page-${i + 1}`,
  }))

const report: LearningReport = {
  schema_version: 1,
  totals: {
    pages: 2,
    questions: 2,
    answers: 4,
    correct: 2,
    wrong: 2,
    unknown: 0,
    reviewed: 0,
  },
  accuracy: 0.5,
  summary: '本次已纳入2题、4份作答：正确2份，错误2份。',
  knowledge_points: [
    {
      name: '分数加法',
      questions: 2,
      correct: 1,
      wrong: 1,
      unknown: 0,
      references: ['第1页·第3题', '第2页·第3题'],
    },
  ],
  wrong_answers: [],
  unknown_answers: [],
  teacher_comments: [
    { reference: '第1页·第3题·作答1', teacher_comment: '再细心些' },
  ],
  untagged_questions: [],
  recommendations: ['先复核未判定作答。'],
  questions: [],
  review: { reviewed: 0, unreviewed: 4, empty_questions: [] },
  coverage: {
    total: 2,
    done: 1,
    failed: 1,
    pending: 0,
    pages: [
      { reference: '第1页', image_name: 'a.png', status: 'done', error: '' },
      {
        reference: '第2页',
        image_name: 'b.png',
        status: 'failed',
        error: '云端失败',
      },
    ],
  },
  scope: '仅反映本次作业。',
  review_checklist: [
    {
      rank: 1,
      reference: '第1页·第3题',
      page_number: 1,
      page_id: 'page-1',
      image_name: 'a.png',
      index: '3',
      type: '计算题',
      title: '计算 $\\frac{1}{2}+\\frac{1}{3}$',
      right_answer: '$\\frac{5}{6}$',
      knowledge_points: ['分数加法'],
      correct: 0,
      wrong: 2,
      unknown: 0,
      total: 2,
      wrong_students: makeWrongStudents(12),
      examples: [
        {
          answer_index: 1,
          student_name: '张三',
          handwriting: '$\\frac{2}{5}$',
          crop: { x: 10, y: 20, w: 160, h: 120 },
        },
        { answer_index: 2, student_name: null, handwriting: '', crop: null },
      ],
    },
  ],
  essays: [],
  batch: {
    id: 'b1',
    title: '第五周作业',
    mode: 'standard',
    subject_label: '数学',
    grade_label: '五年级',
    task_type: 'general',
    total: 2,
    done: 1,
    class_id: 'c1',
  },
}

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <BatchReport batchId='b1' />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('batch learning report page', () => {
  it('shows accuracy, grouped teacher actions, wrong students and student-named examples', async () => {
    vi.spyOn(gradingApi, 'getReport').mockResolvedValue(report)
    vi.spyOn(gradingApi, 'getOptions').mockResolvedValue(mockOptions)

    const clickedUrls: string[] = []
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedUrls.push(this.getAttribute('href') ?? '')
      })

    try {
      const screen = await show()
      await expect
        .element(screen.getByText('学情报告 · 第五周作业'))
        .toBeInTheDocument()
      await expect.element(screen.getByText('50.0%')).toBeInTheDocument()
      await expect
        .element(screen.getByRole('heading', { name: '讲评清单' }))
        .toBeInTheDocument()
      await expect
        .element(screen.getByRole('link', { name: '第1页·第3题' }))
        .toBeInTheDocument()

      // 顶栏收拢为 3 组教师动作，不再暴露裸露的技术格式按钮
      for (const name of [
        /发回学生/,
        /讲评课教案/,
        /家校通报/,
        /打印 \/ 导出讲评单/,
      ]) {
        await expect
          .element(screen.getByRole('button', { name }))
          .toBeInTheDocument()
      }
      for (const bare of [/讲评清单 HTML/, /^Markdown$/, /整批留痕图 ZIP/]) {
        await expect
          .element(screen.getByRole('button', { name: bare }))
          .not.toBeInTheDocument()
      }

      // 错题学生名单（12 人默认展示前 10 人，可展开其余 2 人）
      await expect
        .element(screen.getByText('错题学生（12 人）'))
        .toBeInTheDocument()
      const zhangSanLink = screen.getByRole('link', { name: '张三' })
      await expect.element(zhangSanLink).toBeInTheDocument()
      expect(zhangSanLink.element().getAttribute('href')).toBe(
        '/classes/students/stu-1'
      )
      await expect
        .element(screen.getByRole('link', { name: '学生11' }))
        .not.toBeInTheDocument()
      await userEvent.click(
        screen.getByRole('button', { name: '展开其余 2 人' })
      )
      await expect
        .element(screen.getByRole('link', { name: '学生11' }))
        .toBeInTheDocument()
      await expect
        .element(screen.getByRole('link', { name: '学生12' }))
        .toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: '收起名单' }))
      await expect
        .element(screen.getByRole('link', { name: '学生11' }))
        .not.toBeInTheDocument()

      // 典型错例：优先展示学生姓名，缺省回退“作答 N：”
      const crop = screen.getByRole('img', { name: /第1页·第3题 张三 截图/ })
      await expect.element(crop).toBeInTheDocument()
      expect(crop.element().getAttribute('src')).toBe(
        '/api/pages/page-1/crop?x=10&y=20&w=160&h=120&max=360'
      )
      await expect.element(screen.getByText('张三：')).toBeInTheDocument()
      await expect.element(screen.getByText('作答 2：')).toBeInTheDocument()
      await expect
        .element(screen.getByText('云端未返回位置'))
        .toBeInTheDocument()
      expect(document.querySelectorAll('.katex').length).toBeGreaterThan(0)
      await expect.element(screen.getByText('云端失败')).toBeInTheDocument()
      await expect.element(screen.getByText('再细心些')).toBeInTheDocument()

      // 「发回学生」下拉：有关联班级时首推按学生打包批注图
      await userEvent.click(screen.getByRole('button', { name: /发回学生/ }))
      await expect
        .element(
          screen.getByRole('menuitem', { name: /按学生打包批注图（推荐）/ })
        )
        .toBeInTheDocument()
      await expect
        .element(screen.getByRole('menuitem', { name: /整班合并打印 PDF/ }))
        .toBeInTheDocument()
      await expect
        .element(screen.getByRole('menuitem', { name: /整批原图留痕包/ }))
        .toBeInTheDocument()
      await userEvent.click(
        screen.getByRole('menuitem', { name: /按学生打包批注图（推荐）/ })
      )
      expect(clickedUrls).toContain('/api/batches/b1/export/by-student.zip')

      // 「讲评课教案」与「家校通报」能正常打开 DraftDialog
      await userEvent.click(screen.getByRole('button', { name: /讲评课教案/ }))
      await expect
        .element(screen.getByRole('heading', { name: '讲评课教案草稿' }))
        .toBeInTheDocument()
      await userEvent.keyboard('{Escape}')
      await expect
        .element(screen.getByRole('heading', { name: '讲评课教案草稿' }))
        .not.toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: /家校通报/ }))
      await expect
        .element(screen.getByRole('heading', { name: '班级通报草稿' }))
        .toBeInTheDocument()
      await userEvent.keyboard('{Escape}')

      // 「打印 / 导出讲评单」下拉
      await userEvent.click(
        screen.getByRole('button', { name: /打印 \/ 导出讲评单/ })
      )
      await userEvent.click(
        screen.getByRole('menuitem', { name: /离线网页版（HTML）/ })
      )
      expect(clickedUrls).toContain('/api/batches/b1/report?format=html')
    } finally {
      anchorClick.mockRestore()
    }
  })

  it('hides by-student zip when no class is bound and supports printing from dropdown', async () => {
    vi.spyOn(gradingApi, 'getReport').mockResolvedValue({
      ...report,
      batch: { ...report.batch, class_id: null },
      review_checklist: [],
      coverage: {
        ...report.coverage,
        failed: 0,
        pages: report.coverage.pages.slice(0, 1),
      },
    })
    const screen = await show()
    await expect
      .element(screen.getByText('本次已判定作答未发现错答，无需安排讲评。'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('heading', { name: '未完成图片' }))
      .not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /发回学生/ }))
    await expect
      .element(
        screen.getByRole('menuitem', { name: /按学生打包批注图（推荐）/ })
      )
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('menuitem', { name: /整班合并打印 PDF/ }))
      .toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
    try {
      await userEvent.click(
        screen.getByRole('button', { name: /打印 \/ 导出讲评单/ })
      )
      await userEvent.click(
        screen.getByRole('menuitem', { name: /打印讲评单/ })
      )
      expect(print).toHaveBeenCalledTimes(1)
    } finally {
      print.mockRestore()
    }
  })

  it('shows the error message when the report cannot be generated', async () => {
    vi.spyOn(gradingApi, 'getReport').mockRejectedValue(new Error('批次不存在'))
    const screen = await show()
    await expect.element(screen.getByText('批次不存在')).toBeInTheDocument()
  })
})
