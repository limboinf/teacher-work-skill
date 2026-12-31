import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PenLine,
  Pin,
  Plus,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  type EssayIssue,
  type EssayReview,
  type EssayReviewUpdate,
  type EssayTeacherReview,
  gradingApi,
} from '../api'

const LEVELS = ['优', '良', '中', '待提高']

type Props = {
  pageId: string
  review: EssayReview
  teacher?: EssayTeacherReview | null
  readOnly?: boolean
  // 把一段文字放到卷面上（由编辑器接管点击落点）
  onPlaceText?: (text: string) => void
}

type Draft = {
  scores: Record<string, string>
  total: string
  totalTouched: boolean
  level: string
  // 老师没动等级就不提交，由后端按总分比例重算
  levelTouched: boolean
  comment: string
}

const scoreText = (
  review:
    | {
        total?: number | null
        full_score?: number | null
        level?: string | null
      }
    | null
    | undefined
) => {
  if (!review) return null
  if (review.total != null && review.full_score != null)
    return `${review.total}/${review.full_score}`
  return review.level || null
}

const fromReview = (review: EssayReview | EssayTeacherReview): Draft => ({
  scores: Object.fromEntries(
    (review.dimensions ?? []).map((d) => [
      d.name,
      d.score == null ? '' : String(d.score),
    ])
  ),
  total: review.total == null ? '' : String(review.total),
  totalTouched: false,
  level: review.level ?? '',
  levelTouched: false,
  comment: review.comment ?? '',
})

const sumOf = (draft: Draft, review: EssayReview | EssayTeacherReview) => {
  const values = (review.dimensions ?? []).map((d) =>
    Number.parseFloat(draft.scores[d.name] ?? '')
  )
  return values.length && values.every((v) => !Number.isNaN(v))
    ? values.reduce((a, b) => a + b, 0)
    : null
}

// 作文评分卡：AI 建议 + 老师可改的确认分（总分/分项/等级/评语）+ 补充发现一键落标
// 以确认时间作 key：保存成功或他人更新后整张卡重建，草稿不会串版本
export function EssayReviewCard(props: Props) {
  const key =
    props.teacher?.confirmed_at ??
    `ai-${props.review.total}-${props.review.level}`
  return <EssayReviewForm key={key} {...props} />
}

function EssayReviewForm({
  pageId,
  review,
  teacher,
  readOnly = false,
  onPlaceText,
}: Props) {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const base = teacher ?? review
  const [draft, setDraft] = useState<Draft>(() => fromReview(base))

  const save = useMutation({
    mutationFn: (body: EssayReviewUpdate) =>
      gradingApi.saveEssayReview(pageId, body),
    onSuccess: async () => {
      toast.success('作文评分已保存，卷面与导出同步更新')
      setEditing(false)
      await queryClient.invalidateQueries({ queryKey: ['grading'] })
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : '保存失败'),
  })

  if (review.status === 'failed') {
    return (
      <div className='flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200'>
        <AlertTriangle className='mt-0.5 size-4 shrink-0' />
        <span>AI 作文评分未完成：{review.error || '模型调用失败'}</span>
      </div>
    )
  }

  const scored = review.full_score != null
  const aiLabel = scoreText(review)
  const currentLabel = scoreText(base)
  const confirmed = Boolean(teacher)

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))
  const setScore = (name: string, value: string) => {
    const next = { ...draft, scores: { ...draft.scores, [name]: value } }
    if (!next.totalTouched) {
      const sum = sumOf(next, review)
      next.total = sum == null ? '' : String(Math.round(sum * 2) / 2)
    }
    setDraft(next)
  }
  const buildBody = (): EssayReviewUpdate => {
    const body: EssayReviewUpdate = {
      comment: draft.comment.trim(),
      dimensions: (review.dimensions ?? [])
        .filter((d) => d.max != null)
        .map((d) => ({
          name: d.name,
          score: draft.scores[d.name] ? Number(draft.scores[d.name]) : null,
        })),
    }
    if (scored && draft.total.trim()) body.total = Number(draft.total)
    if (draft.levelTouched) body.level = draft.level.trim() || null
    return body
  }
  const appendComment = (text: string) => {
    setDraft((d) => ({
      ...d,
      comment: d.comment
        ? `${d.comment.replace(/[。\s]*$/, '')}；${text}`
        : text,
    }))
    setEditing(true)
  }
  const issueText = (issue: EssayIssue) =>
    issue.replace
      ? `${issue.origin} → ${issue.replace}`
      : `${issue.origin}：${issue.message || '请修改'}`

  return (
    <div className='space-y-2 rounded-lg border p-3 text-xs'>
      <div className='flex flex-wrap items-center justify-between gap-1'>
        <span className='font-medium'>作文评分</span>
        <span className='flex flex-wrap items-center gap-1'>
          {aiLabel && (
            <span
              className='rounded bg-muted px-1.5 py-0.5 text-muted-foreground'
              title='AI 建议分，仅供对照'
            >
              AI 建议 {aiLabel}
              {review.level && scored ? ` · ${review.level}` : ''}
            </span>
          )}
          {confirmed ? (
            <span className='rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-400'>
              <CheckCircle2 className='me-0.5 inline size-3' />
              老师已确认
            </span>
          ) : (
            <span className='text-muted-foreground'>待老师确认</span>
          )}
        </span>
      </div>

      {editing ? (
        <div className='space-y-2' role='form' aria-label='修改作文评分'>
          {scored && (review.dimensions ?? []).length > 0 && (
            <ul className='space-y-1'>
              {review.dimensions!.map((d) => (
                <li key={d.name} className='flex items-center gap-2'>
                  <Label
                    htmlFor={`essay-dim-${d.name}`}
                    className='w-20 shrink-0 font-medium'
                  >
                    {d.name}
                  </Label>
                  <Input
                    id={`essay-dim-${d.name}`}
                    type='number'
                    step={0.5}
                    min={0}
                    max={d.max ?? undefined}
                    value={draft.scores[d.name] ?? ''}
                    placeholder={d.max == null ? '–' : `满分 ${d.max}`}
                    disabled={d.max == null}
                    className='h-7 w-20 bg-background'
                    onChange={(e) => setScore(d.name, e.target.value)}
                  />
                  {d.max != null && (
                    <span className='text-muted-foreground'>/ {d.max}</span>
                  )}
                  {d.comment && (
                    <span className='min-w-0 text-muted-foreground'>
                      {d.comment}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {scored ? (
            <div className='flex items-center gap-2'>
              <Label htmlFor='essay-total' className='shrink-0 font-medium'>
                总分
              </Label>
              <Input
                id='essay-total'
                type='number'
                step={0.5}
                min={0}
                max={review.full_score ?? undefined}
                value={draft.total}
                className='h-7 w-20 bg-background'
                onChange={(e) =>
                  patch({ total: e.target.value, totalTouched: true })
                }
              />
              <span className='text-muted-foreground'>
                / {review.full_score}（改分项自动求和）
              </span>
            </div>
          ) : null}
          <div className='flex items-center gap-2'>
            <Label htmlFor='essay-level' className='shrink-0 font-medium'>
              等级
            </Label>
            <Input
              id='essay-level'
              list='essay-levels'
              value={draft.level}
              maxLength={20}
              className='h-7 w-24 bg-background'
              onChange={(e) =>
                patch({ level: e.target.value, levelTouched: true })
              }
            />
            <datalist id='essay-levels'>
              {LEVELS.map((level) => (
                <option key={level} value={level} />
              ))}
            </datalist>
            {scored && (
              <span className='text-muted-foreground'>留空按总分比例</span>
            )}
          </div>
          <div className='space-y-1'>
            <Label htmlFor='essay-comment' className='font-medium'>
              评语
            </Label>
            <Textarea
              id='essay-comment'
              value={draft.comment}
              maxLength={2000}
              rows={3}
              className='bg-background text-xs'
              onChange={(e) => patch({ comment: e.target.value })}
            />
          </div>
          <div className='flex gap-2'>
            <Button
              size='sm'
              disabled={save.isPending}
              onClick={() => save.mutate(buildBody())}
            >
              {save.isPending && <Loader2 className='animate-spin' />}
              保存评分
            </Button>
            <Button
              size='sm'
              variant='outline'
              onClick={() => setEditing(false)}
            >
              取消
            </Button>
            {(teacher ?? review.total != null) && (
              <Button
                size='sm'
                variant='ghost'
                onClick={() => setDraft(fromReview(review))}
              >
                采用 AI 建议
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className='flex items-baseline gap-2'>
            {currentLabel && (
              <span
                className={`text-2xl font-semibold tabular-nums ${confirmed ? 'text-red-600' : 'text-red-600/80'}`}
              >
                {currentLabel}
              </span>
            )}
            {!scored && base.level && (
              <span className='rounded bg-red-500/10 px-1.5 py-0.5 text-red-700 dark:text-red-300'>
                {base.level}
              </span>
            )}
            {confirmed && scored && base.level && (
              <span className='rounded bg-red-500/10 px-1.5 py-0.5 text-red-700 dark:text-red-300'>
                {base.level}
              </span>
            )}
          </div>
          {(base.dimensions ?? []).length > 0 && (
            <ul className='space-y-1'>
              {base.dimensions!.map((d) => (
                <li key={d.name} className='flex gap-2'>
                  <span className='w-20 shrink-0 font-medium'>{d.name}</span>
                  {d.max != null && (
                    <span className='w-12 shrink-0 tabular-nums'>
                      {d.score ?? '–'}/{d.max}
                    </span>
                  )}
                  <span className='text-muted-foreground'>{d.comment}</span>
                </li>
              ))}
            </ul>
          )}
          {base.comment && (
            <p className='rounded bg-muted/60 p-2 leading-relaxed'>
              {base.comment}
            </p>
          )}
          {!readOnly && (
            <Button
              size='sm'
              variant='outline'
              onClick={() => setEditing(true)}
            >
              <PenLine /> {confirmed ? '修改评分' : '确认 / 修改评分'}
            </Button>
          )}
        </>
      )}

      {review.extra_issues && review.extra_issues.length > 0 && (
        <div className='space-y-1 border-t pt-2'>
          <div className='flex items-center gap-1 font-medium'>
            <PenLine className='size-3.5' /> 补充发现
            <span className='font-normal text-muted-foreground'>
              （云端未标注，可一键落到卷面）
            </span>
          </div>
          <ul className='space-y-1'>
            {review.extra_issues.map((issue, i) => (
              <li
                key={i}
                className='flex flex-wrap items-center gap-1 leading-snug'
              >
                <span className='me-1 rounded bg-muted px-1'>{issue.type}</span>
                <span className='line-through decoration-red-500'>
                  {issue.origin}
                </span>
                {issue.replace && <span> → {issue.replace}</span>}
                {issue.message && (
                  <span className='text-muted-foreground'>
                    {' '}
                    · {issue.message}
                  </span>
                )}
                {!readOnly && (
                  <span className='ms-auto flex shrink-0 gap-1'>
                    {onPlaceText && (
                      <button
                        type='button'
                        aria-label={`标注到卷面：${issue.origin}`}
                        className='flex items-center gap-0.5 text-primary hover:underline'
                        onClick={() => onPlaceText(issueText(issue))}
                      >
                        <Pin className='size-3' /> 标注到卷面
                      </button>
                    )}
                    <button
                      type='button'
                      aria-label={`加入评语：${issue.origin}`}
                      className='flex items-center gap-0.5 text-primary hover:underline'
                      onClick={() => appendComment(issueText(issue))}
                    >
                      <Plus className='size-3' /> 加入评语
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
