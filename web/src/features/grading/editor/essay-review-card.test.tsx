import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { Toaster } from '@/components/ui/sonner'
import { gradingApi, type EssayReview, type EssayTeacherReview } from '../api'
import { EssayReviewCard } from './essay-review-card'

const review: EssayReview = {
  status: 'done',
  model: 'm',
  title: '我的妈妈',
  full_score: 40,
  total: 32,
  level: '良',
  dimensions: [
    { name: '内容', max: 20, score: 15, comment: '选材真实' },
    { name: '语言', max: 20, score: 17, comment: '通顺' },
  ],
  comment: 'AI 总评。',
  extra_issues: [
    { type: '错别字', origin: '以经', replace: '已经', message: '' },
    {
      type: '病句',
      origin: '我高兴的跳起来',
      replace: '',
      message: '的地得误用',
    },
  ],
}

const teacher: EssayTeacherReview = {
  status: 'done',
  source: 'teacher',
  full_score: 40,
  total: 36,
  level: '优',
  dimensions: [
    { name: '内容', max: 20, score: 19, comment: '选材真实' },
    { name: '语言', max: 20, score: 17, comment: '通顺' },
  ],
  comment: '老师总评',
  ai_total: 32,
  ai_level: '良',
  confirmed_at: '2027-01-01T00:00:00Z',
}

const show = (props: Partial<Parameters<typeof EssayReviewCard>[0]> = {}) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <EssayReviewCard pageId='page1' review={review} {...props} />
      <Toaster />
    </QueryClientProvider>
  )

beforeEach(() => vi.restoreAllMocks())

describe('essay review card', () => {
  it('shows the AI suggestion for confirmation and lets the teacher override scores', async () => {
    const save = vi
      .spyOn(gradingApi, 'saveEssayReview')
      .mockResolvedValue({ revision: 2, essay_review_teacher: teacher })
    const screen = await show()
    await expect
      .element(screen.getByText('AI 建议 32/40 · 良'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('待老师确认')).toBeInTheDocument()
    await expect
      .element(screen.getByText('32/40', { exact: true }))
      .toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: '确认 / 修改评分' })
    )
    const content = screen.getByLabelText('内容')
    await expect.element(content).toHaveValue(15)
    await userEvent.fill(content, '19')
    // 改分项自动求和
    await expect
      .element(screen.getByLabelText('总分', { exact: true }))
      .toHaveValue(36)
    await userEvent.fill(
      screen.getByLabelText('评语', { exact: true }),
      '有进步，注意书写'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存评分' }))
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith('page1', {
        comment: '有进步，注意书写',
        total: 36,
        dimensions: [
          { name: '内容', score: 19 },
          { name: '语言', score: 17 },
        ],
      })
    )
  })

  it('keeps the AI original next to the confirmed score and allows editing again', async () => {
    const save = vi
      .spyOn(gradingApi, 'saveEssayReview')
      .mockResolvedValue({ revision: 3, essay_review_teacher: teacher })
    const screen = await show({ teacher })
    await expect.element(screen.getByText('老师已确认')).toBeInTheDocument()
    await expect
      .element(screen.getByText('AI 建议 32/40 · 良'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('36/40', { exact: true }))
      .toBeInTheDocument()
    await expect.element(screen.getByText('老师总评')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '修改评分' }))
    // 可一键回到 AI 建议再改
    await userEvent.click(screen.getByRole('button', { name: '采用 AI 建议' }))
    await expect.element(screen.getByLabelText('内容')).toHaveValue(15)
    await expect
      .element(screen.getByLabelText('评语', { exact: true }))
      .toHaveValue('AI 总评。')
    // 老师显式改了等级才提交等级；没动则由后端按总分比例重算
    await userEvent.fill(screen.getByLabelText('等级'), '中')
    await userEvent.click(screen.getByRole('button', { name: '保存评分' }))
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        'page1',
        expect.objectContaining({
          level: '中',
          total: 32,
          comment: 'AI 总评。',
        })
      )
    )
    // 保存成功后回到展示态
    await expect
      .element(screen.getByRole('button', { name: '保存评分' }))
      .not.toBeInTheDocument()
  })

  it('turns extra findings into an on-paper annotation or a comment line', async () => {
    const onPlaceText = vi.fn()
    const screen = await show({ teacher, onPlaceText })
    await userEvent.click(
      screen.getByRole('button', { name: '标注到卷面：以经' })
    )
    expect(onPlaceText).toHaveBeenCalledWith('以经 → 已经')
    await userEvent.click(
      screen.getByRole('button', { name: '标注到卷面：我高兴的跳起来' })
    )
    expect(onPlaceText).toHaveBeenCalledWith('我高兴的跳起来：的地得误用')
    await userEvent.click(
      screen.getByRole('button', { name: '加入评语：以经' })
    )
    await expect
      .element(screen.getByLabelText('评语', { exact: true }))
      .toHaveValue('老师总评；以经 → 已经')
  })

  it('is read-only for other teachers and explains a failed AI review', async () => {
    const screen = await show({ teacher, readOnly: true })
    await expect
      .element(screen.getByText('36/40', { exact: true }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '修改评分' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '加入评语：以经' }))
      .not.toBeInTheDocument()
    await screen.unmount()
    const failed = await show({
      review: { status: 'failed', full_score: null, error: '模型超时' },
    })
    await expect
      .element(failed.getByText(/AI 作文评分未完成：模型超时/))
      .toBeInTheDocument()
  })
})
