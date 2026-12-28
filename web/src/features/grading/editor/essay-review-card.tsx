import { AlertTriangle, PenLine } from 'lucide-react'
import { type EssayReview } from '../api'

// 作文 AI 建议分：分项分 + 总评 + 云端漏掉的错别字/病句（没有坐标，只在这里列出）
export function EssayReviewCard({ review }: { review: EssayReview }) {
  if (review.status === 'failed') {
    return (
      <div className='flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200'>
        <AlertTriangle className='mt-0.5 size-4 shrink-0' />
        <span>AI 作文评分未完成：{review.error || '模型调用失败'}</span>
      </div>
    )
  }

  const scored = review.full_score != null && review.total != null
  return (
    <div className='space-y-2 rounded-lg border p-3 text-xs'>
      <div className='flex items-baseline justify-between gap-2'>
        <span className='font-medium'>AI 建议分</span>
        <span className='text-muted-foreground'>请老师确认</span>
      </div>
      <div className='flex items-baseline gap-2'>
        {scored ? (
          <span className='text-2xl font-semibold text-red-600 tabular-nums'>
            {review.total}
            <span className='text-sm font-normal text-muted-foreground'>
              {' '}
              / {review.full_score}
            </span>
          </span>
        ) : null}
        {review.level && (
          <span className='rounded bg-red-500/10 px-1.5 py-0.5 text-red-700 dark:text-red-300'>
            {review.level}
          </span>
        )}
      </div>

      {review.dimensions && review.dimensions.length > 0 && (
        <ul className='space-y-1'>
          {review.dimensions.map((d) => (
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

      {review.comment && (
        <p className='rounded bg-muted/60 p-2 leading-relaxed'>
          {review.comment}
        </p>
      )}

      {review.extra_issues && review.extra_issues.length > 0 && (
        <div className='space-y-1'>
          <div className='flex items-center gap-1 font-medium'>
            <PenLine className='size-3.5' /> 补充发现（卷面未标注）
          </div>
          <ul className='space-y-1'>
            {review.extra_issues.map((issue, i) => (
              <li key={i} className='leading-snug'>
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
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
