import { useState } from 'react'
import { useMutation, useQueryClient, useQueries } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { CheckCheck, Loader2, LocateFixed, Save } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  ApiError,
  type Annotation,
  type Answer,
  type PageInfo,
  type Question,
  type Verdict,
  type VerdictChange,
  gradingApi,
  gradingKey,
} from '../api'
import { AnswerReviewCard } from './answer-review-card'
import { cropBox, isHighConfidence, needsReview } from './review-rules'
import { RichText } from './rich-text'
import { verdictKey } from './use-editor-state'

// 按题横向复核：选一道题，横向浏览全班这道题的作答截图，批量确认或改判。

type Pending = {
  verdicts: Record<string, Verdict>
  comments: Record<string, string>
  confirms: Record<string, true>
}

type Entry = {
  page: PageInfo
  pageIndex: number
  qi: number
  ai: number
  question: Question
  answer: Answer
  revision: number
  annotations: Annotation[]
}

const emptyPending = (): Pending => ({
  verdicts: {},
  comments: {},
  confirms: {},
})
const entryKey = (entry: Pick<Entry, 'page' | 'qi' | 'ai'>) =>
  `${entry.page.id}:${verdictKey(entry.qi, entry.ai)}`

const questionOrder = (index: string) => {
  const parsed = Number.parseInt(index, 10)
  return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed
}

export function QuestionStrip({
  batchId,
  pages,
  readOnly = false,
}: {
  batchId: string
  pages: PageInfo[]
  readOnly?: boolean
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const done = pages.filter((p) => p.status === 'done')
  const results = useQueries({
    queries: done.map((p) => ({
      queryKey: gradingKey('result', p.id),
      queryFn: () => gradingApi.getResult(p.id),
    })),
  })
  const [selected, setSelected] = useState<string | null>(null)
  const [reviewOnly, setReviewOnly] = useState(false)
  const [pending, setPending] = useState<Record<string, Pending>>({})

  const groups = (() => {
    const map = new Map<string, Entry[]>()
    done.forEach((page, pageIndex) => {
      const result = results[pageIndex]?.data
      const output = result?.pages[0]
      if (!output) return
      output.questions.forEach((question, qi) => {
        question.answers.forEach((answer, ai) => {
          const list = map.get(question.index) ?? []
          list.push({
            page,
            pageIndex,
            qi,
            ai,
            question,
            answer,
            revision: result.revision,
            annotations: output.teacher_annotations ?? [],
          })
          map.set(question.index, list)
        })
      })
    })
    return [...map.entries()]
      .map(([index, entries]) => ({
        index,
        entries: entries.sort((a, b) => a.page.position - b.page.position),
        question: entries[0].question,
      }))
      .sort((a, b) => questionOrder(a.index) - questionOrder(b.index))
  })()

  const current = groups.find((g) => g.index === selected) ?? groups[0]
  const changeOf = (entry: Entry) => pending[entry.page.id] ?? emptyPending()
  const valueOf = (entry: Entry) =>
    changeOf(entry).verdicts[verdictKey(entry.qi, entry.ai)] ??
    entry.answer.is_correct
  const commentOf = (entry: Entry) =>
    changeOf(entry).comments[verdictKey(entry.qi, entry.ai)] ??
    entry.answer.teacher_comment ??
    ''
  const confirmedOf = (entry: Entry) =>
    changeOf(entry).confirms[verdictKey(entry.qi, entry.ai)] === true ||
    Boolean(entry.answer.reviewed)

  const update = (entry: Entry, patch: (p: Pending) => Pending) =>
    setPending((prev) => ({
      ...prev,
      [entry.page.id]: patch(prev[entry.page.id] ?? emptyPending()),
    }))
  const setVerdict = (entry: Entry, value: Verdict) =>
    update(entry, (p) => ({
      ...p,
      verdicts: { ...p.verdicts, [verdictKey(entry.qi, entry.ai)]: value },
    }))
  const setComment = (entry: Entry, text: string) =>
    update(entry, (p) => ({
      ...p,
      comments: { ...p.comments, [verdictKey(entry.qi, entry.ai)]: text },
    }))
  const confirmMany = (entries: Entry[]) =>
    setPending((prev) => {
      const next = { ...prev }
      for (const entry of entries) {
        const key = verdictKey(entry.qi, entry.ai)
        const p = next[entry.page.id] ?? emptyPending()
        next[entry.page.id] = { ...p, confirms: { ...p.confirms, [key]: true } }
      }
      return next
    })

  const pendingKeys = (p: Pending) =>
    Object.keys({ ...p.verdicts, ...p.comments, ...p.confirms })
  const pendingPages = Object.keys(pending).filter(
    (id) => pendingKeys(pending[id]).length > 0
  )
  const dirtyCount = pendingPages.reduce(
    (n, id) => n + pendingKeys(pending[id]).length,
    0
  )

  const save = useMutation({
    mutationFn: async () => {
      const failures: string[] = []
      for (const pageId of pendingPages) {
        const result = results[done.findIndex((p) => p.id === pageId)]?.data
        const p = pending[pageId]
        if (!result || !p) continue
        const merged = new Map<string, VerdictChange>()
        const add = (key: string, change: VerdictChange) =>
          merged.set(key, { ...merged.get(key), ...change })
        const parts = (key: string) => key.split('-').map(Number)
        for (const [key, value] of Object.entries(p.verdicts))
          add(key, {
            question_index: parts(key)[0],
            answer_index: parts(key)[1],
            is_correct: value,
          })
        for (const key of Object.keys(p.confirms))
          add(key, {
            question_index: parts(key)[0],
            answer_index: parts(key)[1],
            confirm: true,
          })
        for (const [key, text] of Object.entries(p.comments))
          add(key, {
            question_index: parts(key)[0],
            answer_index: parts(key)[1],
            teacher_comment: text,
          })
        if (!merged.size) continue
        try {
          await gradingApi.saveCanvas(pageId, {
            expected_revision: result.revision,
            event_id: crypto.randomUUID(),
            annotations: result.pages[0]?.teacher_annotations ?? [],
            verdicts: [...merged.values()],
            marks: [],
          })
          setPending((prev) => {
            const next = { ...prev }
            delete next[pageId]
            return next
          })
        } catch (e) {
          failures.push(
            e instanceof ApiError && e.status === 409
              ? '页面已有新的复核结果，请刷新后重试'
              : e instanceof Error
                ? e.message
                : '保存失败'
          )
        }
      }
      if (failures.length) throw new Error(failures[0])
      await queryClient.invalidateQueries({ queryKey: ['grading'] })
    },
    onSuccess: () => toast.success('按题复核已保存，AI 原始判定已留痕'),
    onError: (e) => {
      toast.error(e.message, { duration: 10000 })
      queryClient.invalidateQueries({ queryKey: ['grading'] })
    },
  })

  const visible = (group: typeof current) =>
    (group?.entries ?? []).filter(
      (entry) => !reviewOnly || needsReview(entry.answer, valueOf(entry))
    )
  const confirmable = (entries: Entry[]) =>
    entries.filter(
      (entry) =>
        !confirmedOf(entry) && isHighConfidence(entry.answer, valueOf(entry))
    )
  const loading = results.some((r) => r.isLoading)

  if (!done.length) {
    return (
      <div className='flex h-full items-center justify-center text-sm text-muted-foreground'>
        还没有已批改的页面，先完成批改再按题复核。
      </div>
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs'>
        <span className='font-medium'>按题复核</span>
        <span className='text-muted-foreground'>
          {groups.length} 道题 · {done.length} 页已批改
        </span>
        <div className='ms-auto flex flex-wrap items-center gap-2'>
          <div
            className='grid grid-cols-2 gap-1 rounded-md bg-muted p-1'
            role='group'
            aria-label='按题筛选'
          >
            {[
              { value: false, label: '全部作答' },
              { value: true, label: '只看待复核' },
            ].map(({ value, label }) => (
              <button
                key={label}
                type='button'
                aria-pressed={reviewOnly === value}
                onClick={() => setReviewOnly(value)}
                className={cn(
                  'rounded px-2 py-1 font-medium transition-colors',
                  reviewOnly === value
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {!readOnly && (
            <Button
              size='sm'
              variant='outline'
              disabled={!confirmable(visible(current)).length}
              onClick={() => confirmMany(confirmable(visible(current)))}
            >
              <CheckCheck />
              确认本题高置信度（{confirmable(visible(current)).length}）
            </Button>
          )}
          {!readOnly && (
            <Button
              size='sm'
              disabled={!dirtyCount || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? <Loader2 className='animate-spin' /> : <Save />}
              {dirtyCount ? `保存（${dirtyCount}）` : '已保存'}
            </Button>
          )}
        </div>
      </div>

      <div
        className='flex gap-1 overflow-x-auto border-b px-3 py-2'
        role='tablist'
        aria-label='题目'
      >
        {groups.map((group) => {
          const wrong = group.entries.filter((e) => valueOf(e) === false).length
          const flagged = group.entries.filter((e) =>
            needsReview(e.answer, valueOf(e))
          ).length
          return (
            <button
              key={group.index}
              type='button'
              role='tab'
              aria-selected={current?.index === group.index}
              onClick={() => setSelected(group.index)}
              className={cn(
                'shrink-0 rounded-md border px-2.5 py-1 text-xs transition-colors',
                current?.index === group.index
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'text-muted-foreground hover:bg-accent'
              )}
            >
              第{group.index}题
              <span className='ms-1 text-muted-foreground tabular-nums'>
                {group.entries.length}
              </span>
              {wrong > 0 && (
                <span className='ms-1 rounded bg-red-500/15 px-1 text-red-700 dark:text-red-400'>
                  错 {wrong}
                </span>
              )}
              {flagged > 0 && (
                <span className='ms-1 rounded bg-amber-500/15 px-1 text-amber-700 dark:text-amber-300'>
                  待复核 {flagged}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className='min-h-0 flex-1 overflow-auto'>
        {loading ? (
          <div className='flex h-full items-center justify-center text-muted-foreground'>
            <Loader2 className='me-2 size-4 animate-spin' /> 载入各页结果…
          </div>
        ) : current ? (
          <div className='space-y-3 p-3'>
            <div className='space-y-1 text-sm'>
              <div className='flex flex-wrap items-center gap-2'>
                <span className='font-semibold'>第 {current.index} 题</span>
                {current.question.type && (
                  <Badge variant='outline'>{current.question.type}</Badge>
                )}
                {current.question.knowledge_points.length > 0 && (
                  <span className='text-xs text-muted-foreground'>
                    {current.question.knowledge_points.join('、')}
                  </span>
                )}
              </div>
              {current.question.title && (
                <p className='text-xs text-muted-foreground'>
                  <RichText text={current.question.title} />
                </p>
              )}
              {current.question.right_answer && (
                <p className='text-xs text-muted-foreground'>
                  参考答案：
                  <RichText text={current.question.right_answer} />
                </p>
              )}
            </div>
            {visible(current).length === 0 ? (
              <p className='rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground'>
                本题没有待复核项。
              </p>
            ) : (
              <div className='flex gap-3 overflow-x-auto pb-2'>
                {visible(current).map((entry) => {
                  const crop = cropBox(
                    entry.answer.box,
                    entry.page.width,
                    entry.page.height
                  )
                  return (
                    <div
                      key={entryKey(entry)}
                      className='w-64 shrink-0 space-y-2 rounded-lg border bg-card p-2'
                    >
                      <div className='flex items-center justify-between gap-1 text-[11px] text-muted-foreground'>
                        <span className='truncate'>
                          第{entry.pageIndex + 1}页 · {entry.page.name}
                        </span>
                        <button
                          type='button'
                          className='flex shrink-0 items-center gap-0.5 text-primary hover:underline'
                          onClick={() =>
                            navigate({
                              to: '/grading/$batchId',
                              params: { batchId },
                              search: { page: entry.page.id },
                            })
                          }
                        >
                          <LocateFixed className='size-3' /> 定位
                        </button>
                      </div>
                      {crop ? (
                        <img
                          src={gradingApi.cropUrl(entry.page.id, crop, 360)}
                          alt={`第${entry.pageIndex + 1}页作答截图`}
                          className='aspect-[4/3] w-full rounded border bg-muted object-contain'
                          loading='lazy'
                        />
                      ) : (
                        <div className='flex aspect-[4/3] items-center justify-center rounded border border-dashed text-[11px] text-muted-foreground'>
                          云端未返回位置
                        </div>
                      )}
                      <AnswerReviewCard
                        answer={entry.answer}
                        value={valueOf(entry)}
                        readOnly={readOnly}
                        comment={commentOf(entry)}
                        confirmed={confirmedOf(entry)}
                        onSetVerdict={(v) => setVerdict(entry, v)}
                        onSetComment={(text) => setComment(entry, text)}
                        onConfirm={() => confirmMany([entry])}
                        onAdoptLlm={() => {
                          const verdict = entry.answer.llm_review?.verdict
                          if (verdict !== undefined && verdict !== null)
                            setVerdict(entry, verdict)
                        }}
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : (
          <p className='p-6 text-sm text-muted-foreground'>
            已批改页面没有切出题目。
          </p>
        )}
      </div>
    </div>
  )
}
