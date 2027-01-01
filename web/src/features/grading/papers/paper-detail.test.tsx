import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import {
  paperApi,
  type Paper,
  type PaperVersion,
  type TemplateQuestion,
} from '../answer-key-api'
import { gradingApi, type BatchSummary } from '../api'
import { PaperDetail } from './paper-detail'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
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

const questions: TemplateQuestion[] = [
  {
    question_id: 'q1',
    display_path: ['4'],
    question_summary: '下列等式中是一元一次方程的是',
    expected_slots: 1,
    slots: [
      {
        slot_id: 's1',
        accepted_answers: ['B'],
        rule: { type: 'single_choice' },
        scoring_mode: 'scored',
        max_score: '1',
      },
    ],
  },
  {
    question_id: 'q2',
    display_path: ['5'],
    question_summary: '下列说法正确的是',
    expected_slots: 1,
    slots: [
      {
        slot_id: 's2',
        accepted_answers: ['A', 'C', 'D'],
        rule: { type: 'multiple_choice' },
        scoring_mode: 'scored',
        max_score: '2',
      },
    ],
  },
]

const version: PaperVersion = {
  paper_version_id: 'v1',
  paper_id: 'pp1',
  version_no: 1,
  state: 'draft',
  created_at: '2027-01-01T10:00:00',
  confirmed_at: null,
  template: {
    schema_version: 2,
    paper_id: 'pp1',
    name: '第三单元测试卷',
    edition: 'A 卷',
    state: 'draft',
    questions,
  },
}

const paper: Paper = {
  paper_id: 'pp1',
  name: '第三单元测试卷',
  edition: 'A 卷',
  created_at: '2026-12-31T10:00:00',
  latest_version: null,
  confirmed_versions: 0,
  batch_count: 0,
  versions: [],
}

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <PaperDetail paperId='pp1' />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(gradingApi, 'listBatches').mockResolvedValue([])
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

describe('PaperDetail', () => {
  it('parses pasted answers into an editable draft, saves and confirms it', async () => {
    vi.spyOn(paperApi, 'getPaper')
      .mockResolvedValueOnce(paper)
      .mockResolvedValue({
        ...paper,
        latest_version: 1,
        versions: [{ ...version }],
      })
    const parseSpy = vi.spyOn(paperApi, 'parseAnswers').mockResolvedValue({
      slots: [
        {
          display_path: ['4'],
          accepted_answers: ['B'],
          rule: { type: 'single_choice' },
        },
        {
          display_path: ['5'],
          accepted_answers: ['A', 'C', 'D'],
          rule: { type: 'multiple_choice' },
        },
      ],
    })
    const saveSpy = vi.spyOn(paperApi, 'saveDraft').mockResolvedValue(version)
    const confirmSpy = vi.spyOn(paperApi, 'confirm').mockResolvedValue({
      ...version,
      state: 'confirmed',
      confirmed_at: '2027-01-01T10:05:00',
    })
    const screen = await show()

    await expect.element(screen.getByText(/还没有确认版本/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '新建草稿' }))
    await userEvent.type(screen.getByLabelText('粘贴答案'), '4 B\n5 ACD')
    await userEvent.click(screen.getByRole('button', { name: '解析为草稿' }))
    await vi.waitFor(() => expect(parseSpy).toHaveBeenCalledWith('4 B\n5 ACD'))
    await expect.element(screen.getByText(/已解析 2 道题/)).toBeInTheDocument()

    // 规则按答案形态猜：单选 / 多选；题干摘要需要老师补
    await expect
      .element(screen.getByRole('textbox', { name: '第 1 题认可答案' }))
      .toHaveValue('B')
    await expect
      .element(screen.getByRole('combobox', { name: '第 2 题规则' }))
      .toHaveTextContent('多选')
    await userEvent.type(
      screen.getByRole('textbox', { name: '第 1 题题干' }),
      '下列等式中是一元一次方程的是'
    )
    await userEvent.fill(
      screen.getByRole('textbox', { name: '第 2 题分值' }),
      '2'
    )
    // 保存前不能确认
    await expect
      .element(screen.getByRole('button', { name: '确认版本' }))
      .toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: '保存草稿' }))
    await vi.waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1))
    const saved = saveSpy.mock.calls[0][1].questions
    expect(saved.map((q) => q.display_path)).toEqual([['4'], ['5']])
    expect(saved[0].question_summary).toBe('下列等式中是一元一次方程的是')
    expect(saved[0].slots[0]).toMatchObject({
      accepted_answers: ['B'],
      rule: { type: 'single_choice' },
      max_score: '1',
    })
    expect(saved[1].slots[0]).toMatchObject({
      accepted_answers: ['A', 'C', 'D'],
      rule: { type: 'multiple_choice', max_score: '2' },
      max_score: '2',
    })
    await expect
      .element(screen.getByText('草稿已保存（v1）'))
      .toBeInTheDocument()

    await vi.waitFor(() =>
      expect(
        screen.getByRole('button', { name: '确认版本（v1）' })
      ).toBeEnabled()
    )
    await userEvent.click(
      screen.getByRole('button', { name: '确认版本（v1）' })
    )
    await vi.waitFor(() => expect(confirmSpy).toHaveBeenCalledWith('pp1', 'v1'))
    await expect
      .element(screen.getByText(/已确认 v1，可以绑定到批次了/))
      .toBeInTheDocument()
  })

  it('imports a photographed answer sheet from a finished batch', async () => {
    const sheet: BatchSummary = {
      owner_user_id: 'u1',
      owner_name: '王老师',
      can_edit: true,
      id: 'b1',
      title: '第三单元答案卷',
      created_at: '2027-01-01T09:00:00',
      mode: 'standard',
      total: 1,
      done: 1,
      failed: 0,
      pending: 0,
    }
    vi.spyOn(gradingApi, 'listBatches').mockResolvedValue([
      sheet,
      { ...sheet, id: 'b2', title: '还没批完', done: 0 },
    ])
    vi.spyOn(paperApi, 'getPaper').mockResolvedValue({
      ...paper,
      latest_version: 1,
      versions: [{ ...version }],
    })
    const importSpy = vi
      .spyOn(paperApi, 'importFromBatch')
      .mockResolvedValue(version)
    const screen = await show()
    await userEvent.click(screen.getByRole('tab', { name: '新建草稿' }))
    await expect
      .element(screen.getByRole('button', { name: '导入为草稿' }))
      .toBeDisabled()
    // 只列出已批完的批次
    await userEvent.click(screen.getByRole('combobox', { name: '答案卷批次' }))
    await expect
      .element(screen.getByRole('option', { name: '第三单元答案卷 · 1/1 页' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('option', { name: /还没批完/ }))
      .not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('option', { name: '第三单元答案卷 · 1/1 页' })
    )
    await userEvent.click(screen.getByRole('button', { name: '导入为草稿' }))
    await vi.waitFor(() => expect(importSpy).toHaveBeenCalledWith('pp1', 'b1'))
    await expect
      .element(screen.getByText(/已从答案卷导入 2 道题/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('textbox', { name: '第 1 题认可答案' }))
      .toHaveValue('B')
  })

  it('shows the confirmed version read-only with its history', async () => {
    const confirmed: PaperVersion = {
      ...version,
      state: 'confirmed',
      confirmed_at: '2027-01-01T10:05:00',
    }
    vi.spyOn(paperApi, 'getPaper').mockResolvedValue({
      ...paper,
      latest_version: 1,
      confirmed_versions: 1,
      latest_confirmed: confirmed,
      versions: [{ ...confirmed }],
    })
    const screen = await show()
    await expect
      .element(screen.getByText('当前已确认 v1 · 2 道题'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('textbox', { name: '第 2 题认可答案' }))
      .toHaveValue('A | C | D')
    await expect.element(screen.getByText('多选')).toBeInTheDocument()
    await expect
      .element(screen.getByText('已确认', { exact: true }))
      .toBeInTheDocument()
    await expect.element(screen.getByText('版本历史')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '删除' })).not.toBeInTheDocument()
  })
})
