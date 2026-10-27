import { useEffect, useRef } from 'react'
import { Check, Eye, HelpCircle, Info, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ScrollArea } from '@/components/ui/scroll-area'
import { type MarkPlacement, type Question } from '../api'
import { verdictKey } from './use-editor-state'

type QuestionPanelProps = {
  readOnly?: boolean
  questions: Question[]
  verdictOf: (questionIndex: number, answerIndex: number) => boolean | null
  markOf: (questionIndex: number, answerIndex: number) => MarkPlacement
  selectedAnswer: string | null
  onSelect: (key: string) => void
  onSetVerdict: (qi: number, ai: number, value: boolean | null) => void
  onSetMark: (qi: number, ai: number, mark: MarkPlacement) => void
}

// 把云端返回的 LaTeX 片段转成易读文本，面板里够用
const plain = (text: string) =>
  text
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\\cdot/g, '·')
    .replace(/\^\{?2\}?/g, '²')
    .replace(/\\(left|right)/g, '')
    .replace(/[$\\{}]/g, '')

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
  questions,
  verdictOf,
  markOf,
  selectedAnswer,
  onSelect,
  onSetVerdict,
  onSetMark,
}: QuestionPanelProps) {
  const refs = useRef(new Map<string, HTMLDivElement>())

  useEffect(() => {
    if (selectedAnswer)
      refs.current
        .get(selectedAnswer)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedAnswer])

  if (!questions.length) {
    return (
      <p className='p-4 text-sm text-muted-foreground'>
        {readOnly
          ? '云端没有切出题目，请查看卷面。'
          : '云端没有切出题目，可直接用画笔在卷面批改。'}
      </p>
    )
  }

  return (
    <ScrollArea className='h-full'>
      <div className='space-y-4 p-3'>
        <div className='flex gap-2 rounded-lg bg-muted/60 p-2.5 text-xs leading-relaxed text-muted-foreground'>
          <Info className='mt-0.5 size-3.5 shrink-0' />
          <span>
            {readOnly
              ? '当前为只读查看，展示老师已保存的批改结果。'
              : '每处作答默认采用 AI 的判定，你点“对 / 错 / 待定”就是最终结论，卷面勾叉会同步变化。卷面上的勾叉可以直接拖动或隐藏。'}
          </span>
        </div>

        {questions.map((q, qi) => (
          <div key={qi} className='space-y-2'>
            <div className='flex items-baseline gap-2 text-sm'>
              <span className='font-semibold'>第 {q.index} 题</span>
              <span className='text-xs text-muted-foreground'>{q.type}</span>
            </div>
            <p className='line-clamp-2 text-xs text-muted-foreground'>
              {plain(q.title)}
            </p>

            {q.answers.map((a, ai) => {
              const key = verdictKey(qi, ai)
              const value = verdictOf(qi, ai)
              const aiValue =
                a.ai_is_correct === undefined ? a.is_correct : a.ai_is_correct
              const changed = value !== aiValue
              const mark = markOf(qi, ai)
              const matches =
                !!a.handwriting &&
                !!a.right_answer &&
                normalize(a.handwriting) === normalize(a.right_answer)

              return (
                <div
                  key={key}
                  ref={(el) => {
                    if (el) refs.current.set(key, el)
                  }}
                  onClick={() => onSelect(key)}
                  className={cn(
                    'cursor-pointer space-y-2 rounded-lg border p-2.5 text-sm transition-colors hover:bg-accent/40',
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
                          参考答案：{plain(a.right_answer)}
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
                        changed
                          ? 'bg-primary/10 text-primary'
                          : 'bg-muted text-muted-foreground'
                      )}
                    >
                      {changed
                        ? `AI 判${verdictText(aiValue)} → 已改判`
                        : `AI 判${verdictText(aiValue)}`}
                    </span>
                  </div>

                  {readOnly ? (
                    <p className='text-xs'>最终判定：{verdictText(value)}</p>
                  ) : (
                    <div className='grid grid-cols-3 gap-1'>
                      {options.map(({ value: v, label, icon: Icon, on }) => (
                        <button
                          key={label}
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
        ))}
      </div>
    </ScrollArea>
  )
}
