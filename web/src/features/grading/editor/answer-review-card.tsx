import { useState } from 'react'
import {
  Bot,
  Check,
  CheckCircle2,
  CircleDashed,
  HelpCircle,
  MessageSquare,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ERROR_TYPES,
  type Answer,
  type ErrorType,
  type LlmReview,
  type Verdict,
} from '../api'
import { plainText } from './math-text'
import { QUICK_COMMENTS, readRecentComments, verdictText } from './review-rules'
import { RichText } from './rich-text'

// 逐题面板与按题横向视图共用的一处作答卡片：改判、采纳 LLM、确认、批语。

const llmVerdictText = (review: LlmReview) =>
  review.verdict === true ? '对' : review.verdict === false ? '错' : '无法确认'

const normalize = (text: string) =>
  plainText(text).replace(/[\s.。,，;；]/g, '')

const options: {
  value: Verdict
  label: string
  icon: typeof Check
  on: string
}[] = [
  {
    value: true,
    label: '对',
    icon: Check,
    on: 'bg-emerald-600 text-white border-emerald-600',
  },
  {
    value: false,
    label: '错',
    icon: X,
    on: 'bg-red-600 text-white border-red-600',
  },
  {
    value: 'partial',
    label: '半对',
    icon: CircleDashed,
    on: 'bg-orange-500 text-white border-orange-500',
  },
  {
    value: null,
    label: '待定',
    icon: HelpCircle,
    on: 'bg-amber-500 text-white border-amber-500',
  },
]
const NONE = '__none__'

export type AnswerReviewCardProps = {
  answer: Answer
  value: Verdict
  readOnly: boolean
  comment: string
  confirmed: boolean
  essayEngine?: boolean
  selected?: boolean
  onSelect?: () => void
  onSetVerdict: (value: Verdict) => void
  onSetComment: (text: string) => void
  onConfirm: () => void
  onAdoptLlm: () => void
  // 错因：判错时可选；value 为服务器/老师当前选择，onChange 为空表示清空
  errorType?: ErrorType | null
  onSetErrorType?: (value: ErrorType | null) => void
  showAnalysis?: boolean
  header?: React.ReactNode
  children?: React.ReactNode
}

export function AnswerReviewCard({
  answer: a,
  value,
  readOnly,
  comment,
  confirmed,
  essayEngine = false,
  selected = false,
  onSelect,
  onSetVerdict,
  onSetComment,
  onConfirm,
  onAdoptLlm,
  errorType,
  onSetErrorType,
  showAnalysis = false,
  header,
  children,
}: AnswerReviewCardProps) {
  const aiValue = a.ai_is_correct === undefined ? a.is_correct : a.ai_is_correct
  const changed = value !== aiValue
  const autoEscalated =
    changed &&
    value === null &&
    !a.reviewed &&
    value === a.is_correct &&
    Boolean(a.needs_review)
  const matches =
    !!a.handwriting &&
    !!a.right_answer &&
    normalize(a.handwriting) === normalize(a.right_answer)
  const statusTag = autoEscalated
    ? `AI 原判${verdictText(aiValue)} · ${a.llm_review?.agree === false ? 'LLM 分歧' : '规则'}转待复核`
    : changed
      ? `AI 判${verdictText(aiValue)} → 已改判`
      : `AI 判${verdictText(aiValue)}`
  const adoptable =
    !readOnly &&
    a.llm_review?.verdict !== undefined &&
    a.llm_review?.verdict !== null &&
    a.llm_review.verdict !== value &&
    !a.llm_review.error

  return (
    <div
      onClick={onSelect}
      className={cn(
        'cursor-pointer space-y-2 rounded-lg border p-2.5 text-sm transition-colors hover:bg-accent/40',
        a.needs_review && 'border-amber-500/40 bg-amber-500/5',
        selected && 'border-primary bg-accent/40 ring-1 ring-primary'
      )}
    >
      {header}
      <div className='flex items-start justify-between gap-2'>
        <div className='min-w-0 space-y-0.5'>
          <div className='font-medium break-all'>
            {a.handwriting ? (
              <RichText text={a.handwriting} />
            ) : (
              '（未识别出作答）'
            )}
          </div>
          {a.right_answer && !matches && (
            <div className='text-xs break-all text-muted-foreground'>
              {essayEngine ? '建议修改：' : '参考答案：'}
              <RichText text={a.right_answer} />
            </div>
          )}
          {matches && (
            <div className='text-xs text-muted-foreground'>与参考答案一致</div>
          )}
        </div>
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-[11px]',
            autoEscalated
              ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
              : changed
                ? 'bg-primary/10 text-primary'
                : 'bg-muted text-muted-foreground'
          )}
        >
          {statusTag}
        </span>
      </div>

      {a.review_flags && a.review_flags.length > 0 && (
        <div className='space-y-1'>
          {a.review_flags.map((flag) => (
            <div
              key={flag}
              className='rounded bg-amber-500/10 px-2 py-1 text-[11px] leading-snug text-amber-900 dark:text-amber-200'
            >
              {flag}
            </div>
          ))}
        </div>
      )}

      {a.llm_review && (
        <div className='space-y-1'>
          <LlmOpinion review={a.llm_review} />
          {adoptable && (
            <Button
              size='sm'
              variant='outline'
              className='h-6 px-2 text-[11px]'
              onClick={(e) => {
                e.stopPropagation()
                onAdoptLlm()
              }}
            >
              采纳 LLM 判定（{llmVerdictText(a.llm_review)}）
            </Button>
          )}
        </div>
      )}

      {value === false && (errorType || onSetErrorType) && (
        <div className='flex items-center gap-1.5 text-xs'>
          <span className='shrink-0 text-muted-foreground'>错因</span>
          {readOnly || !onSetErrorType ? (
            <span className='rounded bg-orange-500/10 px-1.5 py-0.5 text-orange-800 dark:text-orange-200'>
              {errorType ? ERROR_TYPES[errorType] : '未分类'}
            </span>
          ) : (
            <Select
              value={errorType ?? NONE}
              onValueChange={(v) =>
                onSetErrorType(v === NONE ? null : (v as ErrorType))
              }
            >
              <SelectTrigger
                aria-label='错因'
                className='h-7 flex-1 bg-background text-xs'
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>未分类（按 AI 建议）</SelectItem>
                {Object.entries(ERROR_TYPES).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!readOnly && onSetErrorType && !errorType && a.error_type && (
            <span className='text-[11px] text-muted-foreground'>
              AI 建议：{ERROR_TYPES[a.error_type]}
            </span>
          )}
        </div>
      )}

      {readOnly ? (
        <p className='text-xs'>最终判定：{verdictText(value)}</p>
      ) : (
        <div className='grid grid-cols-4 gap-1'>
          {options.map(({ value: v, label, icon: Icon, on }) => (
            <button
              key={label}
              type='button'
              aria-pressed={value === v}
              onClick={(e) => {
                e.stopPropagation()
                onSetVerdict(v)
              }}
              className={cn(
                'flex h-7 items-center justify-center gap-1 rounded-md border text-xs transition-colors',
                value === v ? on : 'text-muted-foreground hover:bg-accent'
              )}
            >
              <Icon className='size-3.5' />
              {label}
            </button>
          ))}
        </div>
      )}

      {readOnly ? (
        comment && (
          <p className='text-xs'>
            <span className='text-muted-foreground'>老师批语：</span>
            {comment}
          </p>
        )
      ) : (
        <div className='flex items-start gap-1.5'>
          <CommentBox value={comment} onChange={onSetComment} />
          <Button
            size='sm'
            variant={confirmed ? 'outline' : 'secondary'}
            className='h-7 shrink-0 px-2 text-[11px]'
            aria-pressed={confirmed}
            disabled={confirmed || value === null}
            onClick={(e) => {
              e.stopPropagation()
              onConfirm()
            }}
          >
            {confirmed ? (
              <CheckCircle2 className='size-3.5' />
            ) : (
              <Check className='size-3.5' />
            )}
            {confirmed ? '已确认' : '确认'}
          </Button>
        </div>
      )}

      {children}

      {showAnalysis && a.analysis && (
        <p className='rounded bg-muted/60 p-2 text-xs leading-relaxed text-muted-foreground'>
          <RichText text={a.analysis} />
        </p>
      )}
    </div>
  )
}

// LLM 第二意见：一致时只显示“双重确认”，不一致或无法确认时展开理由和参考答案
function LlmOpinion({ review }: { review: LlmReview }) {
  if (review.error) {
    return (
      <p className='flex items-center gap-1 text-[11px] text-muted-foreground'>
        <Bot className='size-3.5' /> LLM 复核未完成，保留 AI 原判
      </p>
    )
  }
  if (review.agree === true) {
    return (
      <p className='flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400'>
        <Bot className='size-3.5' /> LLM 复核一致 · 双重确认
        {review.confidence && ` · ${review.confidence}`}
      </p>
    )
  }
  return (
    <div className='space-y-0.5 rounded border border-sky-500/30 bg-sky-500/5 px-2 py-1.5 text-[11px] leading-snug'>
      <div className='flex items-center gap-1 font-medium text-sky-800 dark:text-sky-300'>
        <Bot className='size-3.5' /> LLM 复核判{llmVerdictText(review)}
        {review.confidence === 'low' && '（低置信）'}
      </div>
      {review.student_answer && (
        <div>
          读到作答：
          <RichText text={review.student_answer} />
        </div>
      )}
      {review.reference_answer && (
        <div>
          LLM 参考答案：
          <RichText text={review.reference_answer} />
        </div>
      )}
      {review.reason && (
        <div className='text-muted-foreground'>
          <RichText text={review.reason} />
        </div>
      )}
    </div>
  )
}

// 批语输入 + 常用批语快捷选择；本机记住最近用过的几条
function CommentBox({
  value,
  onChange,
}: {
  value: string
  onChange: (text: string) => void
}) {
  const [open, setOpen] = useState(false)
  const recent = open ? readRecentComments() : []
  const suggestions = [
    ...QUICK_COMMENTS,
    ...recent.filter((c) => !QUICK_COMMENTS.includes(c)),
  ]
  return (
    <div
      className='min-w-0 flex-1 space-y-1'
      onClick={(e) => e.stopPropagation()}
      role='group'
      aria-label='老师批语'
    >
      <div className='flex items-center gap-1'>
        <Input
          value={value}
          maxLength={500}
          placeholder='写批语…'
          aria-label='批语'
          className='h-7 bg-background text-xs'
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type='button'
          aria-expanded={open}
          className='shrink-0 text-[11px] text-primary hover:underline'
          onClick={() => setOpen((o) => !o)}
        >
          <MessageSquare className='me-0.5 inline size-3' />
          常用
        </button>
      </div>
      {open && (
        <div className='flex flex-wrap gap-1'>
          {suggestions.map((text) => (
            <button
              key={text}
              type='button'
              className='rounded border bg-background px-1.5 py-0.5 text-[11px] hover:bg-accent'
              onClick={() =>
                onChange(value.trim() ? `${value.trim()} ${text}` : text)
              }
            >
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
