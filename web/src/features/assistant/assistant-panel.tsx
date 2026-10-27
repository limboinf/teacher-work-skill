import { useEffect, useRef, useState } from 'react'
import { Copy, RotateCcw, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { ChatComposer, ChatMessages } from './assistant-chat'
import { buildParentMessage } from './parent-message'
import { type AssistantPaper, useAssistant } from './store'

// 演示用的逐字输出节奏，模拟大模型流式返回
const STREAM_STEP = 6
const STREAM_INTERVAL_MS = 30

// 顶栏右侧的开关，任何页面都能呼出/收起助手
export function AssistantToggle() {
  const { open, setOpen } = useAssistant()
  return (
    <button
      type='button'
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      className={cn(
        'flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 text-sm font-medium text-amber-900 transition-colors hover:bg-amber-100',
        'dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70',
        open && 'ring-2 ring-amber-300/60 dark:ring-amber-700/60'
      )}
    >
      <Sparkles className='size-4 fill-current' /> 助手
    </button>
  )
}

// 桌面端内嵌在布局右侧，挤压主内容；手机屏宽不够，退回抽屉
export function AssistantPanel() {
  const { open, setOpen } = useAssistant()
  const isMobile = useIsMobile()
  // 放在常驻的外层，收起面板时演示回复照样落进聊天记录
  const [replying, setReplying] = useState(false)

  const body = (
    <PanelBody
      inSheet={isMobile}
      replying={replying}
      onReplyingChange={setReplying}
      onClose={() => setOpen(false)}
    />
  )

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side='right'
          aria-describedby={undefined}
          className='w-full gap-0 p-0 sm:max-w-md [&>button:last-child]:hidden'
        >
          {body}
        </SheetContent>
      </Sheet>
    )
  }

  if (!open) return null
  return (
    <aside
      aria-label='AI 助手'
      className='sticky top-0 h-svh w-[400px] shrink-0 p-2 ps-0 xl:w-[440px]'
    >
      <div className='flex h-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm'>
        {body}
      </div>
    </aside>
  )
}

type PanelBodyProps = {
  // Sheet 里必须有 SheetTitle 才满足无障碍；内嵌时用普通元素
  inSheet: boolean
  replying: boolean
  onReplyingChange: (replying: boolean) => void
  onClose: () => void
}

function PanelBody({
  inSheet,
  replying,
  onReplyingChange,
  onClose,
}: PanelBodyProps) {
  const { paper, messages } = useAssistant()
  const scroller = useRef<HTMLDivElement>(null)

  // 新消息出现时滚到底部
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [messages.length, replying])

  return (
    <>
      <div className='flex items-center gap-3 border-b px-5 py-3'>
        <AssistantAvatar className='size-9' />
        <div className='min-w-0 flex-1'>
          {inSheet ? (
            <SheetTitle className='text-sm font-semibold'>AI 助手</SheetTitle>
          ) : (
            <div className='text-sm font-semibold'>AI 助手</div>
          )}
          <div className='truncate text-xs text-muted-foreground'>
            {paper ? `已读取「${paper.name}」` : '演示版 · 不会上传你的数据'}
          </div>
        </div>
        <Button
          size='icon'
          variant='ghost'
          onClick={onClose}
          aria-label='收起 AI 助手'
        >
          <X />
        </Button>
      </div>
      <div
        ref={scroller}
        className='min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-6'
      >
        {paper ? (
          <PaperActions key={paper.pageId} paper={paper} />
        ) : (
          <Welcome />
        )}
        <ChatMessages pending={replying} />
      </div>
      <ChatComposer pending={replying} onPendingChange={onReplyingChange} />
    </>
  )
}

function AssistantAvatar({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300',
        className
      )}
    >
      <Sparkles className='size-[45%] fill-current' />
    </span>
  )
}

function Welcome() {
  return (
    <div className='space-y-6'>
      <div className='space-y-3'>
        <AssistantAvatar className='size-12' />
        <h2 className='font-serif text-2xl font-bold'>有什么想问的？</h2>
        <p className='text-sm leading-relaxed text-muted-foreground'>
          打开批改台里某个学生的卷面，助手会读取这份作业的批改结果，并给出可一键执行的快捷操作；也可以直接提问、发图片。
        </p>
      </div>
      <QuickActions />
    </div>
  )
}

function PaperActions({ paper }: { paper: AssistantPaper }) {
  const text = useAssistant((s) => s.drafts[paper.pageId] ?? '')
  const setDraft = useAssistant((s) => s.setDraft)
  const setText = (value: string) => setDraft(paper.pageId, value)
  const [streaming, setStreaming] = useState(false)
  const stream = useRef<{ timer?: number; full: string }>({ full: '' })

  // 生成中途收起面板：直接落下全文，别留半截
  useEffect(
    () => () => {
      const { timer, full } = stream.current
      if (timer === undefined) return
      window.clearInterval(timer)
      setDraft(paper.pageId, full)
    },
    [paper.pageId, setDraft]
  )

  const stop = () => {
    window.clearInterval(stream.current.timer)
    stream.current.timer = undefined
  }

  const generate = () => {
    const full = buildParentMessage(paper)
    let shown = 0
    stop()
    stream.current.full = full
    setStreaming(true)
    stream.current.timer = window.setInterval(() => {
      shown += STREAM_STEP
      setText(full.slice(0, shown))
      if (shown >= full.length) {
        stop()
        setStreaming(false)
      }
    }, STREAM_INTERVAL_MS)
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('话术已复制，可直接粘贴给家长')
    } catch {
      toast.error('复制失败，请手动选中文本复制')
    }
  }

  const answers = paper.verdicts.flat()
  const count = (v: boolean | null) => answers.filter((a) => a === v).length

  return (
    <div className='space-y-6'>
      <div className='rounded-lg border bg-muted/40 px-4 py-3 text-sm'>
        <div className='text-xs text-muted-foreground'>当前作业</div>
        <div className='truncate font-medium'>{paper.name}</div>
        <div className='mt-1 flex gap-3 text-xs'>
          <span>{paper.questions.length} 题</span>
          <span className='text-emerald-700 dark:text-emerald-400'>
            对 {count(true)}
          </span>
          <span className='text-red-700 dark:text-red-400'>
            错 {count(false)}
          </span>
          <span className='text-amber-700 dark:text-amber-400'>
            待定 {count(null)}
          </span>
        </div>
      </div>

      <QuickActions onParentMessage={generate} busy={streaming} />

      {(text || streaming) && (
        <div className='space-y-2'>
          <div className='flex items-center justify-between'>
            <span className='text-sm font-medium'>家长沟通话术</span>
            <span className='text-xs text-muted-foreground'>
              {streaming ? 'AI 生成中…' : '可直接编辑'}
            </span>
          </div>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            readOnly={streaming}
            className='min-h-72 text-sm leading-relaxed'
          />
          <p className='text-xs text-muted-foreground'>
            内容仅基于本页批改结果；「【学生姓名】」请替换为实际称呼。
          </p>
          <div className='flex justify-end gap-2'>
            <Button
              size='sm'
              variant='outline'
              onClick={generate}
              disabled={streaming}
            >
              <RotateCcw /> 重新生成
            </Button>
            <Button size='sm' onClick={copy} disabled={streaming || !text}>
              <Copy /> 一键复制
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

type QuickActionsProps = {
  // 没有卷面上下文时不传，入口置灰
  onParentMessage?: () => void
  busy?: boolean
}

function QuickActions({ onParentMessage, busy }: QuickActionsProps) {
  const actions = [
    {
      label: '汇总本次对错、错题和知识点，生成发给家长的沟通话术。',
      tag: '家长沟通',
      onClick: onParentMessage,
    },
    // 以下入口只做演示占位
    { label: '按知识点整理错题讲评提纲和讲评顺序。', tag: '敬请期待' },
    { label: '针对本次错题推荐同类变式题，巩固练习。', tag: '敬请期待' },
  ]
  return (
    <div>
      <div className='border-b pb-3 text-xs font-medium text-muted-foreground'>
        推荐操作
      </div>
      {actions.map(({ label, tag, onClick }, i) => (
        <button
          key={label}
          type='button'
          disabled={!onClick || busy}
          onClick={onClick}
          className='flex w-full items-start gap-3 border-b py-4 text-start text-sm leading-relaxed transition-colors enabled:hover:bg-accent/50 disabled:cursor-not-allowed'
        >
          <span className='w-4 shrink-0 text-muted-foreground tabular-nums'>
            {i + 1}
          </span>
          <span
            className={cn(
              'min-w-0 flex-1',
              !onClick && 'text-muted-foreground'
            )}
          >
            {label}
          </span>
          <span className='shrink-0 text-xs text-muted-foreground'>{tag}</span>
        </button>
      ))}
    </div>
  )
}
