import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { AnswerKeyDialog } from './answer-key'
import { answerKeyApi, paperApi, type Preview } from './answer-key-api'
import { type Batch, type PageInfo } from './api'

const page = (id: string, position: number, name: string): PageInfo => ({
  id,
  position,
  name,
  status: 'done',
  job_id: null,
  error: null,
  reviewed: false,
  width: 300,
  height: 400,
  question_count: 1,
  cloud_status: 'DONE',
  submitted_at: null,
})

const makeBatch = (patch: Partial<Batch> = {}): Batch => ({
  owner_user_id: 'u1',
  owner_name: '王老师',
  can_edit: true,
  id: 'b1',
  title: '第三单元测试',
  created_at: '2026-12-31T10:00:00',
  mode: 'standard',
  total: 3,
  done: 3,
  failed: 0,
  pending: 0,
  pages: [
    page('p1', 0, '张三-1.png'),
    page('p2', 1, '张三-2.png'),
    page('p3', 2, '李四-1.png'),
  ],
  running: false,
  eta_seconds: 0,
  ...patch,
})

const template = {
  schema_version: 2,
  paper_id: 'pp1',
  name: '第三单元',
  edition: 'A',
  state: 'confirmed' as const,
  questions: [],
}

const paper = {
  paper_id: 'pp1',
  name: '第三单元',
  edition: 'A',
  created_at: '2026-12-31T10:00:00',
  latest_version: 1,
  confirmed_versions: 1,
  batch_count: 0,
  latest_confirmed: {
    paper_version_id: 'v1',
    paper_id: 'pp1',
    version_no: 1,
    state: 'confirmed' as const,
    created_at: '2026-12-31T10:00:00',
    confirmed_at: '2026-12-31T10:05:00',
    template,
  },
}

const preview: Preview = {
  grading_run_id: 'run2',
  input_digest: 'digest',
  snapshot: {
    paper_version_id: 'v1',
    rules_version: 1,
    items: [
      {
        submission_id: 's1',
        label: '张三',
        question_id: 'q4',
        display_path: ['4'],
        match_status: 'matched',
        match_reason: null,
        match_candidates: [0],
        slots: [
          {
            slot_id: 'q4.0',
            page_id: 'p1',
            page_number: 1,
            question_index: 0,
            answer_index: 0,
            recognized_text_raw: 'B',
            recognized_text_effective: 'B',
            rule_result: {
              status: 'correct',
              score: '1',
              max_score: '1',
              reason_code: null,
              normalized: 'B',
            },
            cloud_result: { status: 'correct' },
            teacher_override: false,
          },
        ],
      },
      {
        submission_id: 's1',
        label: '张三',
        question_id: 'q7',
        display_path: ['7'],
        match_status: 'matched',
        match_reason: null,
        match_candidates: [2],
        slots: [
          {
            slot_id: 'q7.0',
            page_id: 'p1',
            page_number: 1,
            question_index: 2,
            answer_index: 0,
            recognized_text_raw: '0.75',
            recognized_text_effective: '0.75',
            rule_result: {
              status: 'correct',
              score: '2',
              max_score: '2',
              reason_code: null,
              normalized: '3/4',
            },
            cloud_result: { status: 'correct' },
            teacher_override: false,
          },
        ],
      },
      {
        submission_id: 's2',
        label: '李四',
        question_id: 'q7',
        display_path: ['7'],
        match_status: 'matched',
        match_reason: null,
        match_candidates: [2],
        slots: [
          {
            slot_id: 'q7.0',
            page_id: 'p3',
            page_number: 1,
            question_index: 2,
            answer_index: 0,
            recognized_text_raw: '0.7S',
            recognized_text_effective: '0.7S',
            rule_result: {
              status: 'pending_review',
              score: null,
              max_score: '2',
              reason_code: 'READING_AMBIGUOUS',
              normalized: null,
            },
            cloud_result: { status: 'wrong' },
            teacher_override: false,
          },
        ],
      },
      {
        submission_id: 's2',
        label: '李四',
        question_id: 'q4',
        display_path: ['4'],
        match_status: 'needs_review',
        match_reason: 'TITLE_MISMATCH',
        match_candidates: [0, 3],
        slots: [
          {
            slot_id: 'q4.0',
            page_id: 'p3',
            page_number: 1,
            question_index: 0,
            answer_index: 0,
            recognized_text_raw: 'B',
            recognized_text_effective: 'B',
            rule_result: {
              status: 'pending_review',
              score: null,
              max_score: '1',
              reason_code: 'READING_AMBIGUOUS',
              normalized: null,
            },
            cloud_result: { status: 'correct' },
            teacher_override: true,
            teacher_value: true,
          },
        ],
      },
    ],
  },
  impact: {
    submissions: 2,
    slots: 4,
    counts: { correct: 2, wrong: 0, pending_review: 2, ungraded: 0 },
    teacher_overrides: 1,
    score: 3,
    max_score: 6,
    complete: false,
  },
  current_run_id: null,
  target_version_id: 'v1',
}

const show = async (batch: Batch) => {
  const screen = await render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <AnswerKeyDialog batch={batch} pages={batch.pages} />
    </QueryClientProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: '标准答案' }))
  return screen
}

describe('AnswerKeyDialog', () => {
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
    vi.spyOn(paperApi, 'listPapers').mockResolvedValue([paper])
    vi.spyOn(answerKeyApi, 'submissions').mockResolvedValue({
      groups: [],
      suggested: [
        { label: '张三', page_ids: ['p1', 'p2'] },
        { label: '李四', page_ids: ['p3'] },
      ],
    })
    vi.spyOn(answerKeyApi, 'group').mockResolvedValue({ groups: [] })
    vi.spyOn(answerKeyApi, 'bind').mockResolvedValue({
      batch_id: 'b1',
      grading_mode: 'answer_key',
      paper_version_id: 'v1',
    })
    vi.spyOn(answerKeyApi, 'preview').mockResolvedValue(preview)
    vi.spyOn(answerKeyApi, 'publish').mockResolvedValue({
      grading_run_id: 'run2',
      status: 'published',
      pages_written: 3,
    })
    vi.spyOn(answerKeyApi, 'current').mockResolvedValue({
      snapshot: {
        grading_run_id: 'run2',
        paper_version_id: 'v1',
        published_at: '2027-01-01T10:00:00',
        impact: preview.impact,
        snapshot: preview.snapshot,
      },
    })
  })

  it('groups pages, binds a template, previews the impact and publishes', async () => {
    const screen = await show(makeBatch())
    await expect
      .element(screen.getByRole('heading', { name: /答卷归组（2 份）/ }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('2 页：张三-1.png、张三-2.png'))
      .toBeInTheDocument()

    // 解散「李四」后把她那一页并入「张三」
    await userEvent.click(screen.getByRole('button', { name: '解散' }).last())
    await expect.element(screen.getByText(/未归组的页面/)).toBeInTheDocument()
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: '把 李四-1.png 移入答卷' }),
      '张三'
    )
    await expect
      .element(screen.getByRole('heading', { name: /答卷归组（1 份）/ }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('3 页：张三-1.png、张三-2.png、李四-1.png'))
      .toBeInTheDocument()

    await userEvent.click(screen.getByRole('combobox', { name: '答案模板' }))
    await userEvent.click(
      screen.getByRole('option', { name: '第三单元 · A · v1' })
    )
    await userEvent.click(screen.getByRole('button', { name: '绑定并继续' }))
    await vi.waitFor(() =>
      expect(answerKeyApi.bind).toHaveBeenCalledWith('b1', 'v1')
    )
    // 归组按编辑后的结果保存，不是原始建议
    expect(answerKeyApi.group).toHaveBeenLastCalledWith('b1', [
      { label: '张三', page_ids: ['p1', 'p2', 'p3'] },
    ])
    await expect.element(screen.getByText(/已绑定答案模板/)).toBeInTheDocument()

    // 绑定的版本直接带入下一步，无需再选
    await userEvent.click(screen.getByRole('button', { name: '预览影响' }))
    await vi.waitFor(() =>
      expect(answerKeyApi.preview).toHaveBeenCalledWith('b1', 'v1')
    )
    await expect.element(screen.getByText('涉及答卷')).toBeInTheDocument()
    await expect.element(screen.getByText('作答空位')).toBeInTheDocument()
    // 只看待复核：匹配有疑问的进表，规则判对判错的先不显示
    await expect
      .element(screen.getByText('题号相同但题干不同（可能是不同卷版）'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('老师已判', { exact: true }))
      .toBeInTheDocument()
    await expect.element(screen.getByText('识别有歧义')).toBeInTheDocument()
    await expect.element(screen.getByText('规范为 3/4')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: /只看待复核/ }))
    await expect.element(screen.getByText('规范为 3/4')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '发布判分结果' }))
    await vi.waitFor(() =>
      expect(answerKeyApi.publish).toHaveBeenCalledWith('b1', 'run2')
    )
    await expect
      .element(screen.getByText('已发布，3 页写回'))
      .toBeInTheDocument()
    await expect.element(screen.getByText(/当前生效运行/)).toBeInTheDocument()
    await expect.element(screen.getByText('run2')).toBeInTheDocument()
  })

  it('re-previews when the snapshot went stale before publishing', async () => {
    const screen = await show({
      ...makeBatch(),
      paper_version_id: 'v1',
    })
    await userEvent.click(screen.getByRole('combobox', { name: '答案模板' }))
    await userEvent.click(
      screen.getByRole('option', { name: '第三单元 · A · v1' })
    )
    await userEvent.click(screen.getByRole('button', { name: '绑定并继续' }))
    await userEvent.click(screen.getByRole('button', { name: '预览影响' }))
    await expect.element(screen.getByText('涉及答卷')).toBeInTheDocument()
    vi.mocked(answerKeyApi.publish).mockRejectedValueOnce(
      Object.assign(
        new Error('输入已变化（有新的复核保存或归组调整），请重新预览后再发布'),
        { status: 409 }
      )
    )
    await userEvent.click(screen.getByRole('button', { name: '发布判分结果' }))
    await expect.element(screen.getByText(/输入已变化/)).toBeInTheDocument()
    await vi.waitFor(() =>
      expect(answerKeyApi.preview).toHaveBeenCalledTimes(2)
    )
  })

  it('opens on the published result when the batch already has a run', async () => {
    const screen = await show(
      makeBatch({ grading_run_id: 'run1', paper_version_id: 'v1' })
    )
    await vi.waitFor(() =>
      expect(answerKeyApi.current).toHaveBeenCalledWith('b1')
    )
    await expect.element(screen.getByText(/当前生效运行/)).toBeInTheDocument()
    await expect.element(screen.getByText('run2')).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: /修改模板后重新预览/ })
    )
    await userEvent.click(screen.getByRole('button', { name: '预览影响' }))
    await vi.waitFor(() => expect(answerKeyApi.preview).toHaveBeenCalled())
  })

  it('collapses manual grouping by default when every page is already bound to a student', async () => {
    const boundBatch = makeBatch({
      pages: [
        {
          ...page('p1', 0, '张三-1.png'),
          student_id: 's1',
          student_name: '张三',
        },
        {
          ...page('p2', 1, '张三-2.png'),
          student_id: 's1',
          student_name: '张三',
        },
        {
          ...page('p3', 2, '李四-1.png'),
          student_id: 's2',
          student_name: '李四',
        },
      ],
    })
    const screen = await show(boundBatch)

    await expect
      .element(
        screen.getByText(
          '已按学生名单自动合并为 2 份答卷（一人多页已自动归为一份）'
        )
      )
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('heading', { name: /答卷归组/ }))
      .not.toBeInTheDocument()

    // 可以展开微调归组，也可以收起
    await userEvent.click(screen.getByRole('button', { name: /展开调整归组/ }))
    await expect
      .element(screen.getByRole('heading', { name: /答卷归组（2 份）/ }))
      .toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /收起归组明细/ }))
    await expect
      .element(screen.getByRole('heading', { name: /答卷归组/ }))
      .not.toBeInTheDocument()

    // 直接选模板绑定并继续，无需展开归组
    await userEvent.click(screen.getByRole('combobox', { name: '答案模板' }))
    await userEvent.click(
      screen.getByRole('option', { name: '第三单元 · A · v1' })
    )
    await userEvent.click(screen.getByRole('button', { name: '绑定并继续' }))
    await vi.waitFor(() =>
      expect(answerKeyApi.bind).toHaveBeenCalledWith('b1', 'v1')
    )
  })
})
