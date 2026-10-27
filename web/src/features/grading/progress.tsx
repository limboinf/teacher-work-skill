import { useEffect, useState } from 'react'
import { CheckCircle2, Circle, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PageInfo } from './api'

// 与后端 DEFAULT_ETA_SECONDS 一致：还没有历史耗时时的保守估计
const FALLBACK_ETA_SECONDS = 60
// 云端不报百分比，进度条按已等时长渐近逼近、永不到头，完成时由卷面直接替换
const MAX_PERCENT = 95

type Step = { label: string; state: 'done' | 'active' | 'todo' }

// 已提交且仍在批改时返回提交时刻；旧后端不返回该字段（undefined），一律按未提交处理
function submittedAt(page: PageInfo) {
  return page.status === 'polling' && page.submitted_at
    ? page.submitted_at
    : null
}

function steps(page: PageInfo): Step[] {
  const submitted = submittedAt(page) !== null
  const running = submitted && page.cloud_status === 'RUN'
  const questions = page.question_count
    ? `识别到 ${page.question_count} 道题`
    : '提交识别'
  return [
    { label: '图片已上传', state: 'done' },
    {
      label: submitted
        ? questions
        : page.status === 'pending'
          ? '排队等待提交'
          : '提交中',
      state: submitted ? 'done' : 'active',
    },
    {
      label: running ? '逐题批改中' : submitted ? '等待批改' : '逐题批改',
      state: submitted ? 'active' : 'todo',
    },
  ]
}

function useElapsedSeconds(since: string | null) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!since) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [since])
  return since ? Math.max(0, (now - Date.parse(since)) / 1000) : 0
}

function remainingText(elapsed: number, eta: number) {
  const left = Math.round(eta - elapsed)
  if (left > 0) return `已等 ${Math.round(elapsed)} 秒，预计还需约 ${left} 秒`
  return `已等 ${Math.round(elapsed)} 秒，比平时慢一些，仍在批改`
}

export function GradingProgress({
  page,
  etaSeconds = FALLBACK_ETA_SECONDS,
}: {
  page: PageInfo
  etaSeconds?: number
}) {
  const since = submittedAt(page)
  const submitted = since !== null
  const elapsed = useElapsedSeconds(since)
  const percent = submitted
    ? MAX_PERCENT * (1 - Math.exp((-2 * elapsed) / etaSeconds))
    : 0

  return (
    <div className='flex h-full flex-col items-center justify-center gap-5 p-6'>
      <ol className='space-y-2.5 text-sm'>
        {steps(page).map((step) => (
          <li key={step.label} className='flex items-center gap-2'>
            {step.state === 'done' && (
              <CheckCircle2 className='size-4 text-emerald-600' />
            )}
            {step.state === 'active' && (
              <Loader2 className='size-4 animate-spin text-primary' />
            )}
            {step.state === 'todo' && (
              <Circle className='size-4 text-muted-foreground/50' />
            )}
            <span
              className={cn(
                step.state === 'todo' && 'text-muted-foreground',
                step.state === 'active' && 'font-medium'
              )}
            >
              {step.label}
            </span>
          </li>
        ))}
      </ol>
      <div className='w-64 space-y-2'>
        <div
          className='h-1.5 overflow-hidden rounded-full bg-muted'
          role='progressbar'
          aria-valuenow={Math.round(percent)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className='h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear'
            style={{ width: `${percent}%` }}
          />
        </div>
        <p className='text-center text-xs text-muted-foreground'>
          {submitted
            ? remainingText(elapsed, etaSeconds)
            : '提交后开始计时，完成后自动打开卷面'}
        </p>
      </div>
    </div>
  )
}
