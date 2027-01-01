import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCheck,
  Eye,
  Info,
  Loader2,
  Bot,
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
  type EssayTeacherReview,
  type GradeId,
  type GradingProfile,
  type LlmSummary,
  type ErrorType,
  type MarkPlacement,
  type Question,
  type ReviewSummary,
  type Verdict,
} from '../api'
import { AnswerReviewCard } from './answer-review-card'
import { EssayReviewCard } from './essay-review-card'
import { needsReview } from './review-rules'
import { RichText } from './rich-text'
import { verdictKey } from './use-editor-state'

type FilterMode = 'all' | 'attention' | 'review'

type QuestionPanelProps = {
  readOnly?: boolean
  profile?: GradingProfile | null
  reviewSummary?: ReviewSummary | null
  llmSummary?: LlmSummary | null
  essayReview?: EssayReview | null
  essayTeacher?: EssayTeacherReview | null
  pageId?: string
  onPlaceText?: (text: string) => void
  questions: Question[]
  verdictOf: (questionIndex: number, answerIndex: number) => Verdict
  markOf: (questionIndex: number, answerIndex: number) => MarkPlacement
  commentOf: (questionIndex: number, answerIndex: number) => string
  isConfirmed: (questionIndex: number, answerIndex: number) => boolean
  bulkConfirmable?: number
  selectedAnswer: string | null
  onSelect: (key: string) => void
  onSetVerdict: (qi: number, ai: number, value: Verdict) => void
  onSetErrorType?: (qi: number, ai: number, value: ErrorType | null) => void
  errorTypeOf?: (qi: number, ai: number) => ErrorType | null
  onSetMark: (qi: number, ai: number, mark: MarkPlacement) => void
  onSetComment: (qi: number, ai: number, text: string) => void
  onConfirm: (qi: number, ai: number) => void
  onBulkConfirm: () => void
  onAdoptLlm: (qi: number, ai: number) => void
  onChangeGrade?: (grade: GradeId) => Promise<void> | void
  changingGrade?: boolean
}

const GRADE_GROUPS = (['primary_low', 'primary_high', 'middle'] as const).map(
  (stage) => ({
    stage,
    label: FALLBACK_GRADES.find((g) => g.stage === stage)?.stage_label ?? stage,
    items: FALLBACK_GRADES.filter((g) => g.stage === stage),
  })
)

const FILTERS: { value: FilterMode; label: string }[] = [
  { value: 'all', label: '全部作答' },
  { value: 'attention', label: '错题与待复核' },
  { value: 'review', label: '只看待复核' },
]

export function QuestionPanel({
  readOnly = false,
  profile,
  reviewSummary,
  llmSummary,
  essayReview,
  essayTeacher,
  pageId,
  onPlaceText,
  questions,
  verdictOf,
  markOf,
  commentOf,
  isConfirmed,
  bulkConfirmable = 0,
  selectedAnswer,
  onSelect,
  onSetVerdict,
  onSetErrorType,
  errorTypeOf,
  onSetMark,
  onSetComment,
  onConfirm,
  onBulkConfirm,
  onAdoptLlm,
  onChangeGrade,
  changingGrade = false,
}: QuestionPanelProps) {
  const refs = useRef(new Map<string, HTMLDivElement>())
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [editingGrade, setEditingGrade] = useState(false)
  const [nextGrade, setNextGrade] = useState<GradeId>(profile?.grade ?? 'g5')

  useEffect(() => {
    if (selectedAnswer)
      refs.current
        .get(selectedAnswer)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedAnswer])

  const matchesFilter = (qi: number, ai: number, mode: FilterMode) => {
    const answer = questions[qi]?.answers[ai]
    if (!answer) return false
    const value = verdictOf(qi, ai)
    if (mode === 'all') return true
    if (mode === 'review') return needsReview(answer, value)
    return value !== true || Boolean(answer.needs_review)
  }

  const counts = Object.fromEntries(
    (['attention', 'review'] as const).map((mode) => [
      mode,
      questions.reduce(
        (sum, q, qi) =>
          sum + q.answers.filter((_, ai) => matchesFilter(qi, ai, mode)).length,
        0
      ),
    ])
  ) as Record<'attention' | 'review', number>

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
        {essayReview && pageId && (
          <EssayReviewCard
            pageId={pageId}
            review={essayReview}
            teacher={essayTeacher}
            readOnly={readOnly}
            onPlaceText={onPlaceText}
          />
        )}
        <p>
          {readOnly
            ? '云端没有切出题目，请查看卷面。'
            : '云端没有切出题目，可直接用画笔在卷面批改。'}
        </p>
      </div>
    )
  }

  return (
    <ScrollArea className='h-full'>
      <div className='space-y-4 p-3'>
        {renderProfileCard()}

        {essayReview && pageId && (
          <EssayReviewCard
            pageId={pageId}
            review={essayReview}
            teacher={essayTeacher}
            readOnly={readOnly}
            onPlaceText={onPlaceText}
          />
        )}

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

        <div
          className='grid grid-cols-3 gap-1 rounded-md bg-muted p-1 text-xs'
          role='group'
          aria-label='作答筛选'
        >
          {FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type='button'
              aria-pressed={filterMode === value}
              onClick={() => setFilterMode(value)}
              className={cn(
                'rounded px-1 py-1 font-medium transition-colors',
                filterMode === value
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {label}
              {value !== 'all' && `（${counts[value]}）`}
            </button>
          ))}
        </div>

        {!readOnly && (
          <Button
            size='sm'
            variant='outline'
            className='w-full'
            disabled={bulkConfirmable === 0}
            onClick={onBulkConfirm}
          >
            <CheckCheck />
            {bulkConfirmable > 0
              ? `一键确认高置信度判定（${bulkConfirmable}）`
              : '本页高置信度判定已全部确认'}
          </Button>
        )}

        {filterMode !== 'all' && counts[filterMode] === 0 && (
          <p className='rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground'>
            {filterMode === 'review'
              ? '本页没有待复核项。'
              : '本页没有错题或需复核项。'}
          </p>
        )}

        {questions.map((q, qi) => {
          const visibleAnswers = q.answers
            .map((answer, ai) => ({ answer, ai }))
            .filter(({ ai }) => matchesFilter(qi, ai, filterMode))
          if (!visibleAnswers.length) return null

          return (
            <div key={qi} className='space-y-2'>
              <div className='flex items-baseline gap-2 text-sm'>
                <span className='font-semibold'>第 {q.index} 题</span>
                <span className='text-xs text-muted-foreground'>{q.type}</span>
              </div>
              <p className='line-clamp-2 text-xs text-muted-foreground'>
                <RichText text={q.title} />
              </p>

              {visibleAnswers.map(({ answer: a, ai }) => {
                const key = verdictKey(qi, ai)
                const mark = markOf(qi, ai)
                return (
                  <div
                    key={key}
                    ref={(el) => {
                      if (el) refs.current.set(key, el)
                    }}
                  >
                    <AnswerReviewCard
                      answer={a}
                      value={verdictOf(qi, ai)}
                      readOnly={readOnly}
                      comment={commentOf(qi, ai)}
                      confirmed={isConfirmed(qi, ai)}
                      essayEngine={profile?.engine === 'essay_mark'}
                      selected={selectedAnswer === key}
                      showAnalysis={selectedAnswer === key}
                      onSelect={() => onSelect(key)}
                      onSetVerdict={(v) => onSetVerdict(qi, ai, v)}
                      onSetComment={(text) => onSetComment(qi, ai, text)}
                      onConfirm={() => onConfirm(qi, ai)}
                      onAdoptLlm={() => onAdoptLlm(qi, ai)}
                      errorType={errorTypeOf?.(qi, ai) ?? a.error_type ?? null}
                      onSetErrorType={
                        onSetErrorType
                          ? (value) => onSetErrorType(qi, ai, value)
                          : undefined
                      }
                    >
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
                    </AnswerReviewCard>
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
