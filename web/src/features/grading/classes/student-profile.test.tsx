import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { gradingApi, type GradingOptions } from '../api'
import { rosterApi, type StudentProfile } from '../roster-api'
import { StudentProfilePage } from './student-profile'

vi.mock('@tanstack/react-router', () => ({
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
      {actions}
      {children}
    </section>
  ),
}))
vi.mock('../editor/rich-text', () => ({
  RichText: ({ text }: { text: string }) => <span>{text}</span>,
}))

const mockOptions = {
  subjects: [],
  grades: [],
  task_types: [],
  profiles: {},
} as GradingOptions

const profile: StudentProfile = {
  student: {
    id: 's1',
    class_id: 'c1',
    class_name: '三(2)班',
    name: '李四',
    student_no: '02',
    alias: '',
    seat: '',
    active: true,
    position: 1,
    display_name: '李四',
  },
  scope: '只统计已绑定学生的页面。',
  batches: [
    {
      id: 'b1',
      title: '口算练习',
      created_at: '2026-12-02T08:00:00',
      subject: 'math',
      grade: 'g3',
      answers: 2,
      correct: 1,
      wrong: 1,
      accuracy: 0.5,
    },
  ],
  missing_batches: [
    {
      id: 'b2',
      title: '周三计算巩固',
      created_at: '2026-12-03T08:00:00',
    },
    {
      id: 'b3',
      title: '周五应用题测验',
      created_at: '2026-12-05T08:00:00',
    },
  ],
  knowledge_points: [{ label: '20以内加法', total: 2, correct: 1, wrong: 1 }],
  mistakes: [
    {
      batch_id: 'b1',
      batch_title: '口算练习',
      created_at: '2026-12-02T08:00:00',
      page_id: 'p1',
      page_name: '李四.png',
      page_number: 1,
      question_index: '1',
      question_title: '计算 1+1',
      answer: '3',
      right_answer: '2',
      analysis: '',
      knowledge_points: ['20以内加法'],
      teacher_comment: '再检查一遍',
      box: { x: 40, y: 55, w: 160, h: 120 },
    },
  ],
  totals: { batches: 1, answers: 2, correct: 1, wrong: 1, accuracy: 0.5 },
}

const renderPage = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <StudentProfilePage studentId='s1' />
    </QueryClientProvider>
  )

describe('StudentProfilePage', () => {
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
  })

  it('shows missing batches, grouped mistake-book dropdown, and home-school draft dialog', async () => {
    vi.spyOn(rosterApi, 'studentProfile').mockResolvedValue(profile)
    vi.spyOn(gradingApi, 'getOptions').mockResolvedValue(mockOptions)

    const clickedUrls: string[] = []
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedUrls.push(this.getAttribute('href') ?? '')
      })

    try {
      const screen = await renderPage()

      await expect
        .element(screen.getByText('李四 的学情档案'))
        .toBeInTheDocument()
      await expect
        .element(screen.getByText('50.0%').first())
        .toBeInTheDocument()
      await expect
        .element(screen.getByText('口算练习').first())
        .toBeInTheDocument()
      await expect
        .element(screen.getByText('20以内加法').first())
        .toBeInTheDocument()
      await expect.element(screen.getByText('错题（1）')).toBeInTheDocument()
      await expect
        .element(screen.getByText('3', { exact: true }))
        .toBeInTheDocument()
      await expect
        .element(screen.getByText('老师批语：再检查一遍'))
        .toBeInTheDocument()
      expect(screen.getByRole('img', { name: /错题截图/ })).toHaveAttribute(
        'src',
        gradingApi.cropUrl('p1', profile.mistakes[0].box!, 640)
      )

      // 缺交统计卡与缺交作业清单（直达对应作业）
      await expect.element(screen.getByText('缺交次数')).toBeInTheDocument()
      await expect
        .element(screen.getByRole('heading', { name: '缺交作业（2 次）' }))
        .toBeInTheDocument()
      const missingLink = screen.getByRole('link', { name: '周三计算巩固' })
      await expect.element(missingLink).toBeInTheDocument()
      expect(missingLink.element().getAttribute('href')).toBe('/grading/b2')
      const secondMissing = screen.getByRole('link', {
        name: '周五应用题测验',
      })
      await expect.element(secondMissing).toBeInTheDocument()
      expect(secondMissing.element().getAttribute('href')).toBe('/grading/b3')

      // 顶栏不再暴露独立 HTML/PDF 按钮，合并进「导出错题本」下拉，保留主按钮「家校沟通草稿」
      await expect
        .element(screen.getByRole('button', { name: '错题本 HTML' }))
        .not.toBeInTheDocument()
      await expect
        .element(screen.getByRole('button', { name: '错题本 PDF' }))
        .not.toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: /导出错题本/ }))
      const pdfItem = screen.getByRole('menuitem', {
        name: /打印版错题本（PDF）/,
      })
      await expect.element(pdfItem).toBeInTheDocument()
      expect(pdfItem.element().getAttribute('aria-disabled')).not.toBe('true')
      await userEvent.click(pdfItem)
      expect(clickedUrls).toContain('/api/students/s1/mistakes?format=pdf')

      await userEvent.click(screen.getByRole('button', { name: /导出错题本/ }))
      await userEvent.click(
        screen.getByRole('menuitem', { name: /离线网页版（HTML）/ })
      )
      expect(clickedUrls).toContain('/api/students/s1/mistakes?format=html')

      // 主按钮「家校沟通草稿」能正常打开对话框
      await userEvent.click(
        screen.getByRole('button', { name: /家校沟通草稿/ })
      )
      await expect
        .element(screen.getByRole('heading', { name: '个别沟通草稿' }))
        .toBeInTheDocument()
    } finally {
      anchorClick.mockRestore()
    }
  })

  it('hides missing card when none missing and disables PDF mistake book when no mistakes', async () => {
    vi.spyOn(rosterApi, 'studentProfile').mockResolvedValue({
      ...profile,
      batches: [],
      missing_batches: [],
      knowledge_points: [],
      mistakes: [],
      totals: { batches: 0, answers: 0, correct: 0, wrong: 0, accuracy: null },
    })
    const screen = await renderPage()

    await expect
      .element(screen.getByText(/还没有绑定到任何已批改的作业页/))
      .toBeInTheDocument()
    await expect.element(screen.getByText('缺交次数')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /导出错题本/ }))
    const pdfItem = screen.getByRole('menuitem', {
      name: /打印版错题本（PDF）/,
    })
    await expect.element(pdfItem).toBeInTheDocument()
    expect(pdfItem.element().getAttribute('aria-disabled')).toBe('true')
    const htmlItem = screen.getByRole('menuitem', {
      name: /离线网页版（HTML）/,
    })
    expect(htmlItem.element().getAttribute('aria-disabled')).not.toBe('true')
  })
})
