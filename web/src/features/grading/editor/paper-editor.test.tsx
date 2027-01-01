import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { gradingApi, type PageResult } from '../api'
import { PaperEditor } from './paper-editor'

const result: PageResult = {
  page_id: 'page1',
  name: '其他老师作业',
  revision: 1,
  status: 'done',
  stats: {},
  pages: [
    {
      image_name: 'test.png',
      width: 300,
      height: 400,
      questions: [
        {
          index: '1',
          type: '填空',
          title: '1 + 1',
          knowledge_points: [],
          answers: [
            {
              handwriting: '2',
              is_correct: true,
              right_answer: '2',
              analysis: '正确解析',
              box: [],
            },
          ],
        },
      ],
    },
  ],
}

// 不模拟编辑会话逻辑；仅隔离 Konva 画布渲染，验证只读参数与保存边界。
vi.mock('./paper-stage', () => ({
  PaperStage: ({
    readOnly,
    scoreText,
    pendingTextRequest,
  }: {
    readOnly?: boolean
    scoreText?: string
    pendingTextRequest?: { id: string; text: string } | null
  }) => (
    <div data-testid='paper-stage'>
      <span>{readOnly ? '只读画布' : '可编辑画布'}</span>
      <span data-testid='score'>{scoreText ?? ''}</span>
      {pendingTextRequest && (
        <span data-testid='placing'>{pendingTextRequest.text}</span>
      )}
    </div>
  ),
}))

describe('read-only school grading detail', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    useAuthStore.getState().auth.setSession({
      user: {
        id: 'admin1',
        username: 'admin',
        display_name: '学校管理员',
        role: 'school_admin',
        school_id: 's1',
        school_name: '学校',
        must_change_password: false,
      },
      csrf_token: 'csrf',
    })
    vi.spyOn(gradingApi, 'getResult').mockResolvedValue(result)
  })

  it('shows saved verdicts, ignores drafts and removes review/save controls and shortcuts', async () => {
    const save = vi.spyOn(gradingApi, 'saveCanvas')
    const draftKey = 'grading-draft:s1:admin1:page1:1'
    const draft = JSON.stringify({
      items: [],
      verdicts: { '0-0': false },
      marks: {},
    })
    localStorage.setItem(draftKey, draft)
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor pageId='page1' readOnly />
      </QueryClientProvider>
    )
    await expect.element(screen.getByText('只读画布')).toBeInTheDocument()
    await expect.element(screen.getByText('最终判定：对')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '已保存' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '撤销', exact: true }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '对', exact: true }))
      .not.toBeInTheDocument()
    await userEvent.keyboard('{Control>}s{/Control}')
    await userEvent.keyboard('2{Delete}')
    expect(save).not.toHaveBeenCalled()
    expect(localStorage.getItem(draftKey)).toBe(draft)
    await expect.element(screen.getByText('最终判定：对')).toBeInTheDocument()
  })
  it('keeps review and saving available for an editable result', async () => {
    const save = vi
      .spyOn(gradingApi, 'saveCanvas')
      .mockResolvedValue({ revision: 2 })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor pageId='page1' />
      </QueryClientProvider>
    )
    await expect.element(screen.getByText('可编辑画布')).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: '错', exact: true })
    )
    await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        'page1',
        expect.objectContaining({
          expected_revision: 1,
          verdicts: [{ question_index: 0, answer_index: 0, is_correct: false }],
        })
      )
    )
  })

  it('displays subject/grade profile, mismatch alert, rule flags, and attention filter', async () => {
    vi.spyOn(gradingApi, 'getResult').mockResolvedValue({
      ...result,
      profile: {
        subject: 'math',
        subject_label: '数学',
        grade: 'g1',
        grade_label: '一年级',
        stage: 'primary_low',
        stage_label: '小学低年级',
        task_type: 'general',
        task_type_label: '常规作业 / 试卷',
        engine: 'question_mark',
        step_correction: false,
        default_step_correction: false,
        enable_deep_think: false,
        use_coord_assist: true,
        enable_image_crop: false,
        knowledge_points: true,
        true_answer: true,
        structure_and_content: false,
        summary: '一年级数学：快速算式模式',
        rules: [],
      },
      review_summary: {
        flagged_answers: 1,
        escalated_to_review: 1,
        subject_mismatches: 1,
      },
      pages: [
        {
          image_name: 'test.png',
          width: 300,
          height: 400,
          questions: [
            {
              index: '1',
              type: '填空',
              title: '1 + 1',
              knowledge_points: [],
              answers: [
                {
                  handwriting: '2',
                  is_correct: true,
                  right_answer: '2',
                  analysis: '',
                  box: [],
                },
              ],
            },
            {
              index: '2',
              type: '填空',
              title: '看拼音写词语',
              knowledge_points: [],
              answers: [
                {
                  handwriting: '春天',
                  is_correct: null,
                  ai_is_correct: true,
                  right_answer: '春天',
                  analysis: '',
                  box: [],
                  needs_review: true,
                  review_flags: ['学科不匹配：已选数学，识别为语文，请核对'],
                },
              ],
            },
          ],
        },
      ],
    })

    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor pageId='page1' />
      </QueryClientProvider>
    )
    await expect
      .element(screen.getByText(/检测到 1 道题与所选学科不匹配/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('AI 原判对 · 规则转待复核'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('学科不匹配：已选数学，识别为语文，请核对'))
      .toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: '错题与待复核（1）' })
    )
    await expect.element(screen.getByText('看拼音写词语')).toBeInTheDocument()
    await expect.element(screen.getByText('1 + 1')).not.toBeInTheDocument()
  })

  it('allows switching batch grade inline from the profile card and hides it when read-only', async () => {
    const g5Profile = {
      subject: 'math' as const,
      subject_label: '数学',
      grade: 'g5' as const,
      grade_label: '五年级',
      stage: 'primary_high' as const,
      stage_label: '小学高年级',
      task_type: 'general' as const,
      task_type_label: '常规作业 / 试卷',
      engine: 'question_mark' as const,
      step_correction: true,
      default_step_correction: true,
      enable_deep_think: false,
      use_coord_assist: false,
      enable_image_crop: false,
      knowledge_points: true,
      true_answer: true,
      structure_and_content: false,
      summary: '五年级数学：步骤批改模式',
      rules: [],
    }
    vi.spyOn(gradingApi, 'getResult').mockResolvedValue({
      ...result,
      profile: g5Profile,
    })
    const updateProfile = vi
      .spyOn(gradingApi, 'updateBatchProfile')
      .mockResolvedValue({
        batch: {} as never,
        profile: {
          ...g5Profile,
          grade: 'g9',
          grade_label: '九年级',
          stage: 'middle',
          stage_label: '初中',
        },
        updated_pages: 1,
      })

    const readOnlyScreen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor batchId='b1' pageId='page1' readOnly />
      </QueryClientProvider>
    )
    await expect
      .element(readOnlyScreen.getByRole('button', { name: '改年级' }))
      .not.toBeInTheDocument()
    await readOnlyScreen.unmount()

    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor batchId='b1' pageId='page1' />
      </QueryClientProvider>
    )
    await userEvent.click(screen.getByRole('button', { name: '改年级' }))
    await userEvent.click(
      screen.getByRole('combobox', { name: '切换批次年级' })
    )
    await userEvent.click(screen.getByRole('option', { name: '九年级' }))
    await userEvent.click(screen.getByRole('button', { name: '应用' }))

    await vi.waitFor(() =>
      expect(updateProfile).toHaveBeenCalledWith('b1', { grade: 'g9' })
    )
  })

  it('puts the teacher-confirmed essay score on the paper and places findings on click', async () => {
    vi.spyOn(gradingApi, 'getResult').mockResolvedValue({
      ...result,
      essay_review: {
        status: 'done',
        full_score: 40,
        total: 32,
        level: '良',
        dimensions: [{ name: '内容', max: 20, score: 15, comment: '真实' }],
        comment: 'AI 总评',
        extra_issues: [
          { type: '错别字', origin: '以经', replace: '已经', message: '' },
        ],
      },
      essay_review_teacher: {
        status: 'done',
        source: 'teacher',
        full_score: 40,
        total: 36,
        level: '优',
        dimensions: [{ name: '内容', max: 20, score: 19, comment: '真实' }],
        comment: '老师总评',
        ai_total: 32,
        ai_level: '良',
        confirmed_at: '2027-01-01T00:00:00Z',
      },
    })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor pageId='page1' />
      </QueryClientProvider>
    )
    await expect.element(screen.getByTestId('score')).toHaveTextContent('36/40')
    await userEvent.click(
      screen.getByRole('button', { name: '标注到卷面：以经' })
    )
    await expect
      .element(screen.getByText(/点击卷面放置标注：以经 → 已经/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByTestId('placing'))
      .toHaveTextContent('以经 → 已经')
    await userEvent.keyboard('{Escape}')
    await expect.element(screen.getByTestId('placing')).not.toBeInTheDocument()
    await expect.element(screen.getByRole('status')).not.toBeInTheDocument()
  })

  describe('review desk actions', () => {
    const answer = (
      fields: Partial<PageResult['pages'][0]['questions'][0]['answers'][0]>
    ) => ({
      handwriting: '2',
      is_correct: true,
      right_answer: '2',
      analysis: '',
      box: [],
      ...fields,
    })
    const fixture: PageResult = {
      ...result,
      pages: [
        {
          image_name: 'test.png',
          width: 300,
          height: 400,
          teacher_annotations: [
            {
              id: 'note',
              type: 'text',
              x: 10,
              y: 20,
              text: '已有批语',
              color: '#d92d20',
              font_size: 24,
            },
          ],
          questions: [
            {
              index: '1',
              type: '填空',
              title: '1 + 1',
              knowledge_points: [],
              answers: [
                answer({}),
                answer({
                  handwriting: '3',
                  is_correct: false,
                  needs_review: true,
                }),
                answer({
                  handwriting: '4',
                  is_correct: false,
                  llm_review: {
                    verdict: true,
                    confidence: 'high',
                    agree: false,
                    reason: '像 2',
                  },
                }),
                answer({
                  is_correct: false,
                  reviewed: true,
                  teacher_comment: '已看过',
                }),
              ],
            },
          ],
        },
      ],
    }

    beforeEach(() => {
      localStorage.clear()
      vi.spyOn(gradingApi, 'getResult').mockResolvedValue(fixture)
    })

    it('filters to answers that still need review', async () => {
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <PaperEditor pageId='page1' />
        </QueryClientProvider>
      )
      await expect
        .element(screen.getByRole('button', { name: '只看待复核（2）' }))
        .toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: /只看待复核/ }))
      await expect
        .element(screen.getByText('3', { exact: true }))
        .toBeInTheDocument()
      await expect
        .element(screen.getByText('4', { exact: true }))
        .toBeInTheDocument()
      await expect.element(screen.getByText('已看过')).not.toBeInTheDocument()
    })

    it('confirms only high-confidence unreviewed answers in one click', async () => {
      const save = vi
        .spyOn(gradingApi, 'saveCanvas')
        .mockResolvedValue({ revision: 2 })
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <PaperEditor pageId='page1' />
        </QueryClientProvider>
      )
      await userEvent.click(
        screen.getByRole('button', { name: '一键确认高置信度判定（1）' })
      )
      await expect
        .element(screen.getByRole('button', { name: '已确认' }).first())
        .toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
      await vi.waitFor(() =>
        expect(save).toHaveBeenCalledWith(
          'page1',
          expect.objectContaining({
            verdicts: [{ question_index: 0, answer_index: 0, confirm: true }],
            annotations: fixture.pages[0].teacher_annotations,
          })
        )
      )
    })

    it('marks an answer half-correct, shows the score and sends "partial"', async () => {
      const save = vi
        .spyOn(gradingApi, 'saveCanvas')
        .mockResolvedValue({ revision: 2 })
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <PaperEditor pageId='page1' />
        </QueryClientProvider>
      )
      // 第 4 处作答已复核为错：改成半对
      await userEvent.click(screen.getByRole('button', { name: '半对' }).nth(3))
      await expect.element(screen.getByText('半对 1')).toBeInTheDocument()
      // 4 空各 1 分：对 1 + 错 0 + 错 0 + 半对 0.5 = 1.5 / 4
      await expect.element(screen.getByText('得分 1.5/4')).toBeInTheDocument()
      await expect
        .element(screen.getByTestId('score'))
        .toHaveTextContent('1.5/4')
      await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
      await vi.waitFor(() =>
        expect(save).toHaveBeenCalledWith(
          'page1',
          expect.objectContaining({
            verdicts: [
              { question_index: 0, answer_index: 3, is_correct: 'partial' },
            ],
          })
        )
      )
    })

    it('lets the teacher pick or clear an error reason on a wrong answer', async () => {
      const save = vi
        .spyOn(gradingApi, 'saveCanvas')
        .mockResolvedValue({ revision: 2 })
      vi.spyOn(gradingApi, 'getResult').mockResolvedValue({
        ...fixture,
        pages: [
          {
            ...fixture.pages[0],
            questions: [
              {
                ...fixture.pages[0].questions[0],
                answers: [
                  answer({
                    is_correct: false,
                    error_type: 'calculation',
                    error_type_label: '计算错误',
                  }),
                  answer({}),
                ],
              },
            ],
          },
        ],
      })
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <PaperEditor pageId='page1' />
        </QueryClientProvider>
      )
      // AI 建议的计算错误回显在下拉里
      const reason = screen.getByRole('combobox', { name: '错因' })
      await expect.element(reason).toHaveTextContent('计算错误')
      await userEvent.click(reason)
      await userEvent.click(screen.getByRole('option', { name: '审题错误' }))
      await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
      await vi.waitFor(() =>
        expect(save).toHaveBeenCalledWith(
          'page1',
          expect.objectContaining({
            verdicts: [
              { question_index: 0, answer_index: 0, error_type: 'misread' },
            ],
          })
        )
      )
    })

    it('adopts the LLM verdict as a normal, traceable override', async () => {
      const save = vi
        .spyOn(gradingApi, 'saveCanvas')
        .mockResolvedValue({ revision: 2 })
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <PaperEditor pageId='page1' />
        </QueryClientProvider>
      )
      await userEvent.click(
        screen.getByRole('button', { name: '采纳 LLM 判定（对）' })
      )
      await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
      await vi.waitFor(() =>
        expect(save).toHaveBeenCalledWith(
          'page1',
          expect.objectContaining({
            verdicts: [
              { question_index: 0, answer_index: 2, is_correct: true },
            ],
          })
        )
      )
    })

    it('writes free-text and quick comments per answer', async () => {
      const save = vi
        .spyOn(gradingApi, 'saveCanvas')
        .mockResolvedValue({ revision: 2 })
      const screen = await render(
        <QueryClientProvider client={new QueryClient()}>
          <PaperEditor pageId='page1' />
        </QueryClientProvider>
      )
      const comment = screen.getByLabelText('批语', { exact: true }).nth(0)
      await userEvent.fill(comment, '进步很大')
      await userEvent.click(screen.getByRole('button', { name: '常用' }).nth(0))
      await userEvent.click(screen.getByRole('button', { name: '字迹工整' }))
      await expect.element(comment).toHaveValue('进步很大 字迹工整')
      // 已复核的作答回显服务器保存的批语
      await expect
        .element(screen.getByLabelText('批语', { exact: true }).nth(3))
        .toHaveValue('已看过')
      await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
      await vi.waitFor(() =>
        expect(save).toHaveBeenCalledWith(
          'page1',
          expect.objectContaining({
            verdicts: [
              {
                question_index: 0,
                answer_index: 0,
                teacher_comment: '进步很大 字迹工整',
              },
            ],
          })
        )
      )
      // 常用批语本机记住最近使用
      await userEvent.click(screen.getByRole('button', { name: '常用' }).nth(1))
      await expect
        .element(
          screen.getByRole('button', { name: '进步很大 字迹工整' }).first()
        )
        .toBeInTheDocument()
    })
  })
})
