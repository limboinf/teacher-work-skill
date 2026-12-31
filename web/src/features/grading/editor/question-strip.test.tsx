import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { Toaster } from '@/components/ui/sonner'
import { gradingApi, type PageInfo, type PageResult, type Point } from '../api'
import { QuestionStrip } from './question-strip'

const navigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))

const page = (id: string, position: number, name: string): PageInfo => ({
  id,
  position,
  name,
  status: 'done',
  job_id: null,
  error: null,
  reviewed: false,
  width: 400,
  height: 600,
  question_count: null,
  cloud_status: 'DONE',
  submitted_at: null,
})

const answer = (fields: object) => ({
  handwriting: 'x',
  is_correct: true,
  right_answer: 'x',
  analysis: '',
  box: [
    [100, 100],
    [140, 100],
    [140, 130],
    [100, 130],
  ] as Point[],
  ...fields,
})

const pageResult = (
  pageId: string,
  answers: object[],
  extra: object = {}
): PageResult => ({
  page_id: pageId,
  name: `${pageId}.png`,
  revision: 3,
  status: 'done',
  stats: {},
  pages: [
    {
      image_name: `${pageId}.png`,
      width: 400,
      height: 600,
      teacher_annotations: [
        {
          id: 'stroke',
          type: 'path',
          d: 'M0 0',
          fill: 'none',
          stroke: '#f00',
          stroke_width: 2,
        },
      ],
      questions: [
        {
          index: '10',
          type: '计算',
          title: '$1+1$',
          right_answer: '2',
          knowledge_points: ['加法'],
          answers: answers.map((fields) => answer(fields)),
        },
        {
          index: '2',
          type: '填空',
          title: '第二大题',
          knowledge_points: [],
          answers: [answer({})],
        },
      ],
      ...extra,
    },
  ],
})

const results: Record<string, PageResult> = {
  p1: pageResult('p1', [
    { is_correct: false, needs_review: true },
    { is_correct: true },
  ]),
  p2: pageResult('p2', [
    { is_correct: true },
    {
      is_correct: false,
      llm_review: { verdict: true, confidence: 'high', agree: false },
    },
  ]),
}

const show = (readOnly = false) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <>
        <QuestionStrip
          batchId='b1'
          pages={[
            page('p1', 0, '甲.png'),
            page('p2', 1, '乙.png'),
            page('p3', 2, '丙.png'),
          ]}
          readOnly={readOnly}
        />
        <Toaster />
      </>
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  vi.spyOn(gradingApi, 'getResult').mockImplementation(async (id) => {
    if (id === 'p3') throw new Error('本页尚无批改结果')
    return results[id]
  })
})

describe('by-question review strip', () => {
  it('groups answers by question across pages, ordered by question number', async () => {
    const screen = await show()
    const tabs = screen.getByRole('tab')
    await expect.element(tabs.nth(0)).toHaveTextContent(/第2题/)
    await expect
      .element(tabs.nth(1))
      .toHaveTextContent(/第10题.*错 2.*待复核 2/)
    await userEvent.click(tabs.nth(1))
    await expect.element(screen.getByText('第 10 题')).toBeInTheDocument()
    await expect.element(screen.getByText('加法')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('img', { name: '第1页作答截图' }).first())
      .toHaveAttribute(
        'src',
        '/api/pages/p1/crop?x=40&y=55&w=160&h=120&max=360'
      )
    await expect
      .element(screen.getByRole('img', { name: '第2页作答截图' }).first())
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('2 道题 · 3 页已批改'))
      .toBeInTheDocument()
  })

  it('filters to answers needing review and confirms high-confidence ones for the question', async () => {
    const save = vi
      .spyOn(gradingApi, 'saveCanvas')
      .mockResolvedValue({ revision: 4 })
    const screen = await show()
    await userEvent.click(screen.getByRole('tab').nth(1))
    await userEvent.click(screen.getByRole('button', { name: '只看待复核' }))
    await expect
      .element(screen.getByText('本题没有待复核项。'))
      .not.toBeInTheDocument()
    expect(await screen.getByRole('img').all()).toHaveLength(2)

    await userEvent.click(screen.getByRole('button', { name: '全部作答' }))
    await userEvent.click(
      screen.getByRole('button', { name: '确认本题高置信度（2）' })
    )
    await expect
      .element(screen.getByRole('button', { name: /保存（2）/ }))
      .toBeInTheDocument()
    // 采纳 LLM 的改判也落在同一页的待保存集合里
    await userEvent.click(
      screen.getByRole('button', { name: '采纳 LLM 判定（对）' })
    )
    await userEvent.click(screen.getByRole('button', { name: /保存（3）/ }))
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    const calls = save.mock.calls.map(
      ([id, body]) => [id, body.verdicts] as const
    )
    expect(calls).toEqual([
      ['p1', [{ question_index: 0, answer_index: 1, confirm: true }]],
      [
        'p2',
        [
          { question_index: 0, answer_index: 1, is_correct: true },
          { question_index: 0, answer_index: 0, confirm: true },
        ],
      ],
    ])
    expect(save.mock.calls[0][1].annotations).toEqual(
      results.p1.pages[0].teacher_annotations
    )
    expect(save.mock.calls[0][1].expected_revision).toBe(3)
  })

  it('surfaces save conflicts instead of silently dropping changes', async () => {
    const { ApiError } = await import('../api')
    vi.spyOn(gradingApi, 'saveCanvas').mockRejectedValue(
      new ApiError('这页已有新的复核结果。', 409)
    )
    const screen = await show()
    await userEvent.click(screen.getByRole('tab').nth(1))
    await userEvent.click(
      screen.getByRole('button', { name: '错', exact: true }).nth(0)
    )
    await userEvent.click(screen.getByRole('button', { name: /保存（1）/ }))
    await expect.element(screen.getByText(/新的复核结果/)).toBeInTheDocument()
  })

  it('is read-only for other teachers', async () => {
    const screen = await show(true)
    await expect.element(screen.getByText('第 2 题')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: /确认本题高置信度/ }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: /保存/ }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '错', exact: true }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText('最终判定：对').first())
      .toBeInTheDocument()
  })
})
