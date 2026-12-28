import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Check,
  Eye,
  HelpCircle,
  Info,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  FALLBACK_GRADES,
  type EssayReview,
  type GradeId,
  type GradingProfile,
  type LlmReview,
  type LlmSummary,
  type MarkPlacement,
  type Question,
  type ReviewSummary,
} from '../api'
import { EssayReviewCard } from './essay-review-card'
import { verdictKey } from './use-editor-state'

type QuestionPanelProps = {
  readOnly?: boolean
  profile?: GradingProfile | null
  reviewSummary?: ReviewSummary | null
  llmSummary?: LlmSummary | null
  essayReview?: EssayReview | null
  questions: Question[]
  verdictOf: (questionIndex: number, answerIndex: number) => boolean | null
  markOf: (questionIndex: number, answerIndex: number) => MarkPlacement
  selectedAnswer: string | null
  onSelect: (key: string) => void
  onSetVerdict: (qi: number, ai: number, value: boolean | null) => void
  onSetMark: (qi: number, ai: number, mark: MarkPlacement) => void
  onChangeGrade?: (grade: GradeId) => Promise<void> | void
  changingGrade?: boolean
}

const GRADE_GROUPS = (['primary_low', 'primary_high', 'middle'] as const).map(
  (stage) => ({
    stage,
    label:
      FALLBACK_GRADES.find((g) => g.stage === stage)?.stage_label ?? stage,
    items: FALLBACK_GRADES.filter((g) => g.stage === stage),
  })
)

// 把云端返回的 LaTeX 片段转成易读文本，面板里够用
const LATEX_SYMBOLS: Record<string, string> = {
  angle: '∠',
  triangle: '△',
  circ: '°',
  degree: '°',
  times: '×',
  div: '÷',
  cdot: '·',
  pm: '±',
  perp: '⊥',
  parallel: '∥',
  cong: '≅',
  sim: '∽',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  pi: 'π',
  because: '∵',
  therefore: '∴',
  left: '',
  right: '',
}

const plain = (text: string) =>
  text
    .replace(/\\[dt]?frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/\\sqrt\{([^}]*)\}/g, '√($1)')
    .replace(/\^\{?\\circ\}?/g, '°')
    .replace(/\\([a-zA-Z]+)/g, (m, name: string) => LATEX_SYMBOLS[name] ?? m)
    .replace(/\^\{?2\}?/g, '²')
    .replace(/\^\{?3\}?/g, '³')
    .replace(/[$\\{}]/g, '')

const llmVerdictText = (review: LlmReview) =>
  review.verdict === true ? '对' : review.verdict === false ? '错' : '无法确认'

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
        <div>读到作答：{plain(review.student_answer)}</div>
      )}
      {review.reference_answer && (
        <div>LLM 参考答案：{plain(review.reference_answer)}</div>
      )}
      {review.reason && (
        <div className='text-muted-foreground'>{plain(review.reason)}</div>
      )}
    </div>
  )
}

const normalize = (text: string) => plain(text).replace(/[\s.。,，;；]/g, '')

const verdictText = (v: boolean | null) =>
  v === true ? '对' : v === false ? '错' : '待定'

const options = [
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
    value: null,
    label: '待定',
    icon: HelpCircle,
    on: 'bg-amber-500 text-white border-amber-500',
  },
] as const

export function QuestionPanel({
  readOnly = false,
  profile,
  reviewSummary,
  llmSummary,
  essayReview,
  questions,
  verdictOf,
  markOf,
  selectedAnswer,
  onSelect,
  onSetVerdict,
  onSetMark,
  onChangeGrade,
  changingGrade = false,
}: QuestionPanelProps) {
  const refs = useRef(new Map<string, HTMLDivElement>())
  const [filterMode, setFilterMode] = useState<'all' | 'attention'>('all')
  const [editingGrade, setEditingGrade] = useState(false)
  const [nextGrade, setNextGrade] = useState<GradeId>(profile?.grade ?? 'g5')

  useEffect(() => {
    if (selectedAnswer)
      refs.current
        .get(selectedAnswer)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedAnswer])

  const renderProfileCard = () => {
    if (!profile) return null
    return (
      <div className='space-y-1.5 rounded-lg border bg-muted/40 p-2.5 text-xs'>
        <div className='flex items-center justify-between gap-2'>
          <div className='font-medium text-foreground'>
            {profile.grade_label} · {profile.subject_label}
            {profile.task_type === 'essay' ? ' · 作文批改' : ''}
          </div>
          {!readOnly && onChangeGrade && !editingGrade && (
            <button
              type='button'
              className='text-[11px] text-primary hover:underline'
              onClick={() => {
                setNextGrade(profile.grade)
                setEditingGrade(true)
              }}
            >
              改年级
            </button>
          )}
        </div>
        <p className='leading-relaxed text-muted-foreground'>
          {profile.summary}
        </p>
        {!readOnly && onChangeGrade && editingGrade && (
          <div className='space-y-1.5 border-t pt-2'>
            <div className='flex items-center gap-1.5'>
              <Select
                value={nextGrade}
                onValueChange={(v) => setNextGrade(v as GradeId)}
                disabled={changingGrade}
              >
                <SelectTrigger
                  aria-label='切换批次年级'
                  className='h-7 flex-1 bg-background text-xs'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GRADE_GROUPS.map((group) => (
                    <SelectGroup key={group.stage}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.items.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size='sm'
                className='h-7 px-2 text-xs'
                disabled={changingGrade}
                onClick={async () => {
                  await onChangeGrade(nextGrade)
                  setEditingGrade(false)
                }}
              >
                {changingGrade && <Loader2 className='size-3 animate-spin' />}
                应用
              </Button>
              <Button
                size='sm'
                variant='ghost'
                className='h-7 px-2 text-xs'
                disabled={changingGrade}
                onClick={() => setEditingGrade(false)}
              >
                取消
              </Button>
            </div>
            <p className='text-[11px] text-muted-foreground'>
              仅本地重算规则并保留已保存笔迹，不重新计费。
            </p>
          </div>
        )}
      </div>
    )
  }

  if (!questions.length) {
    return (
      <div className='space-y-3 p-4 text-sm text-muted-foreground'>
        {renderProfileCard()}
        {essayReview && <EssayReviewCard review={essayReview} />}
        <p>
          {readOnly
            ? '云端没有切出题目，请查看卷面。'
            : '云端没有切出题目，可直接用画笔在卷面批改。'}
        </p>
      </div>
    )
  }

  const isAttentionItem = (qi: number, ai: number) => {
    const answer = questions[qi]?.answers[ai]
    const value = verdictOf(qi, ai)
    return value !== true || Boolean(answer?.needs_review)
  }

  const attentionCount = questions.reduce(
    (sum, q, qi) =>
      sum + q.answers.filter((_, ai) => isAttentionItem(qi, ai)).length,
    0
  )

  return (
    <ScrollArea className='h-full'>
      <div className='space-y-4 p-3'>
        {renderProfileCard()}

        {essayReview && <EssayReviewCard review={essayReview} />}

        {llmSummary && (llmSummary.reviewed || llmSummary.error) ? (
          <div className='flex gap-2 rounded-lg border border-sky-500/30 bg-sky-500/5 p-2.5 text-xs leading-relaxed'>
            <Bot className='mt-0.5 size-4 shrink-0 text-sky-700 dark:text-sky-300' />
            <span>
              {llmSummary.error
                ? llmSummary.error
                : `LLM 复核了 ${llmSummary.reviewed} 道疑点题：一致 ${llmSummary.agreed ?? 0}，分歧 ${llmSummary.disagreed ?? 0}（已转待复核）${
                    llmSummary.unclear ? `，无法确认 ${llmSummary.unclear}` : ''
                  }${llmSummary.failed ? `，失败 ${llmSummary.failed}` : ''}`}
            </span>
          </div>
        ) : null}

        {reviewSummary && reviewSummary.subject_mismatches > 0 && (
          <div
            role='alert'
            className='flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs leading-relaxed text-amber-900 dark:text-amber-200'
          >
            <AlertTriangle className='mt-0.5 size-4 shrink-0' />
            <span>
              检测到 {reviewSummary.subject_mismatches}{' '}
              道题与所选学科不匹配，已自动转待复核，请确认是否上传错图片或选错学科。
            </span>
          </div>
        )}

        <div className='flex gap-2 rounded-lg bg-muted/60 p-2.5 text-xs leading-relaxed text-muted-foreground'>
          <Info className='mt-0.5 size-3.5 shrink-0' />
          <span>
            {readOnly
              ? '当前为只读查看，展示老师已保存的批改结果。'
              : '每处作答默认采用 AI 判定，触发学科/年级规则的高风险项会自动转待复核；你点“对 / 错 / 待定”即为最终结论。'}
          </span>
        </div>

        <div className='grid grid-cols-2 gap-1 rounded-md bg-muted p-1 text-xs'>
          <button
            type='button'
            aria-pressed={filterMode === 'all'}
            onClick={() => setFilterMode('all')}
            className={cn(
              'rounded px-2 py-1 font-medium transition-colors',
              filterMode === 'all'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            全部作答
          </button>
          <button
            type='button'
            aria-pressed={filterMode === 'attention'}
            onClick={() => setFilterMode('attention')}
            className={cn(
              'rounded px-2 py-1 font-medium transition-colors',
              filterMode === 'attention'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            错题与待复核（{attentionCount}）
          </button>
        </div>

        {filterMode === 'attention' && attentionCount === 0 && (
          <p className='rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground'>
            本页没有错题或需复核项。
          </p>
        )}

        {questions.map((q, qi) => {
          const visibleAnswers = q.answers
            .map((answer, ai) => ({ answer, ai }))
            .filter(({ ai }) => filterMode === 'all' || isAttentionItem(qi, ai))
          if (!visibleAnswers.length) return null

          return (
            <div key={qi} className='space-y-2'>
              <div className='flex items-baseline gap-2 text-sm'>
                <span className='font-semibold'>第 {q.index} 题</span>
                <span className='text-xs text-muted-foreground'>{q.type}</span>
              </div>
              <p className='line-clamp-2 text-xs text-muted-foreground'>
                {plain(q.title)}
              </p>

              {visibleAnswers.map(({ answer: a, ai }) => {
                const key = verdictKey(qi, ai)
                const value = verdictOf(qi, ai)
                const aiValue =
                  a.ai_is_correct === undefined ? a.is_correct : a.ai_is_correct
                const changed = value !== aiValue
                const autoEscalated =
                  changed &&
                  value === null &&
                  !a.reviewed &&
                  value === a.is_correct &&
                  Boolean(a.needs_review)
                const mark = markOf(qi, ai)
                const matches =
                  !!a.handwriting &&
                  !!a.right_answer &&
                  normalize(a.handwriting) === normalize(a.right_answer)

                const statusTag = autoEscalated
                  ? `AI 原判${verdictText(aiValue)} · ${
                      a.llm_review?.agree === false ? 'LLM 分歧' : '规则'
                    }转待复核`
                  : changed
                    ? `AI 判${verdictText(aiValue)} → 已改判`
                    : `AI 判${verdictText(aiValue)}`

                return (
                  <div
                    key={key}
                    ref={(el) => {
                      if (el) refs.current.set(key, el)
                    }}
                    onClick={() => onSelect(key)}
                    className={cn(
                      'cursor-pointer space-y-2 rounded-lg border p-2.5 text-sm transition-colors hover:bg-accent/40',
                      a.needs_review && 'border-amber-500/40 bg-amber-500/5',
                      selectedAnswer === key &&
                        'border-primary bg-accent/40 ring-1 ring-primary'
                    )}
                  >
                    <div className='flex items-start justify-between gap-2'>
                      <div className='min-w-0 space-y-0.5'>
                        <div className='font-medium break-all'>
                          {a.handwriting
                            ? plain(a.handwriting)
                            : '（未识别出作答）'}
                        </div>
                        {a.right_answer && !matches && (
                          <div className='text-xs break-all text-muted-foreground'>
                            {profile?.engine === 'essay_mark'
                              ? '建议修改：'
                              : '参考答案：'}
                            {plain(a.right_answer)}
                          </div>
                        )}
                        {matches && (
                          <div className='text-xs text-muted-foreground'>
                            与参考答案一致
                          </div>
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
                            className='flex items-start gap-1.5 rounded bg-amber-500/10 px-2 py-1 text-[11px] leading-snug text-amber-900 dark:text-amber-200'
                          >
                            <ShieldAlert className='mt-0.5 size-3 shrink-0' />
                            <span>{flag}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {a.llm_review && <LlmOpinion review={a.llm_review} />}

                    {readOnly ? (
                      <p className='text-xs'>最终判定：{verdictText(value)}</p>
                    ) : (
                      <div className='grid grid-cols-3 gap-1'>
                        {options.map(({ value: v, label, icon: Icon, on }) => (
                          <button
                            key={label}
                            type='button'
                            aria-pressed={value === v}
                            onClick={(e) => {
                              e.stopPropagation()
                              onSetVerdict(qi, ai, v)
                            }}
                            className={cn(
                              'flex h-7 items-center justify-center gap-1 rounded-md border text-xs transition-colors',
                              value === v
                                ? on
                                : 'text-muted-foreground hover:bg-accent'
                            )}
                          >
                            <Icon className='size-3.5' />
                            {label}
                          </button>
                        ))}
                      </div>
                    )}

                    {!a.box.length ? (
                      <p className='text-xs text-amber-600'>
                        云端未返回位置，卷面上不画勾叉
                      </p>
                    ) : mark.hidden && !readOnly ? (
                      <button
                        type='button'
                        className='flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground'
                        onClick={(e) => {
                          e.stopPropagation()
                          onSetMark(qi, ai, { ...mark, hidden: false })
                        }}
                      >
                        <Eye className='size-3.5' /> 卷面标记已隐藏，点此显示
                      </button>
                    ) : null}

                    {selectedAnswer === key && a.analysis && (
                      <p className='rounded bg-muted/60 p-2 text-xs leading-relaxed text-muted-foreground'>
                        {plain(a.analysis)}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </ScrollArea>
  )
}
