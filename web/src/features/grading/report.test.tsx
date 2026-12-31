import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { gradingApi, type LearningReport } from './api'
import { BatchReport } from './report'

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
      examples: [
        {
          answer_index: 1,
          handwriting: '$\\frac{2}{5}$',
          crop: { x: 10, y: 20, w: 160, h: 120 },
        },
        { answer_index: 2, handwriting: '', crop: null },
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
  it('shows accuracy, ranked checklist with cropped examples and download actions', async () => {
    vi.spyOn(gradingApi, 'getReport').mockResolvedValue(report)
    const screen = await show()
    await expect
      .element(screen.getByText('学情报告 · 第五周作业'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('50.0%')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('heading', { name: '讲评清单' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('第1页·第3题', { exact: true }))
      .toBeInTheDocument()
    const crop = screen.getByRole('img', { name: /第1页·第3题 作答1 截图/ })
    await expect.element(crop).toBeInTheDocument()
    expect(crop.element().getAttribute('src')).toBe(
      '/api/pages/page-1/crop?x=10&y=20&w=160&h=120&max=360'
    )
    await expect.element(screen.getByText('云端未返回位置')).toBeInTheDocument()
    // 公式经 KaTeX 渲染，不再是正则替换的纯文本
    expect(document.querySelectorAll('.katex').length).toBeGreaterThan(0)
    await expect.element(screen.getByText('云端失败')).toBeInTheDocument()
    await expect.element(screen.getByText('再细心些')).toBeInTheDocument()
    for (const name of [
      /讲评清单 HTML/,
      /Markdown/,
      /整批留痕图 ZIP/,
      /整班打印 PDF/,
      /打印本页/,
    ]) {
      await expect
        .element(screen.getByRole('button', { name }))
        .toBeInTheDocument()
    }
  })

  it('explains when there is nothing to review and surfaces load errors', async () => {
    vi.spyOn(gradingApi, 'getReport').mockResolvedValue({
      ...report,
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
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
    try {
      await userEvent.click(screen.getByRole('button', { name: /打印本页/ }))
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
