import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  FileCheck2,
  Layers,
  Loader2,
  RotateCcw,
  Wrench,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ConfigDrawer } from '@/components/config-drawer'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { ThemeSwitch } from '@/components/theme-switch'
import { AnswerKeyDialog } from './answer-key'
import {
  type PageInfo,
  batchProfileLabel,
  canEditBatch,
  gradingApi,
  gradingKey,
  inProgress,
  pageStatusLabel,
} from './api'
import { BatchMenu } from './batch-menu'
import { BatchRoster } from './classes/batch-roster'
import { PaperEditor } from './editor/paper-editor'
import { QuestionStrip } from './editor/question-strip'
import { JointGradingDialog } from './joint-grading'
import { GradingProgress } from './progress'
import { useFocusMode } from './use-focus-mode'

type PageFilter = 'all' | 'unreviewed' | 'unbound'

export function GradingBatch({
  batchId,
  pageId,
}: {
  batchId: string
  pageId?: string
}) {
  const navigate = useNavigate()
  const [view, setView] = useState<'page' | 'question'>('page')
  const [pageFilter, setPageFilter] = useState<PageFilter>('all')
  const [answerKeyOpen, setAnswerKeyOpen] = useState(false)
  const [jointOpen, setJointOpen] = useState(false)
  useFocusMode()
  const { data: batch, error } = useQuery({
    queryKey: gradingKey('batch', batchId),
    queryFn: () => gradingApi.getBatch(batchId),
    // 批改进行中时轮询进度，完成后停止
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) => inProgress(p.status)) ? 3000 : false,
  })

  const readOnly = !canEditBatch(batch)
  const pages = batch?.pages ?? []
  const unreviewedCount = pages.filter(
    (p) => p.status === 'done' && !p.reviewed
  ).length
  const unboundCount = pages.filter((p) => !p.student_id).length
  const filteredPages =
    pageFilter === 'unreviewed'
      ? pages.filter((p) => p.status === 'done' && !p.reviewed)
      : pageFilter === 'unbound'
        ? pages.filter((p) => !p.student_id)
        : pages

  const current =
    pages.find((p) => p.id === pageId) ??
    pages.find((p) => p.status === 'done') ??
    pages[0]
  const select = (id: string) =>
    navigate({
      to: '/grading/$batchId',
      params: { batchId },
      search: { page: id },
      replace: true,
    })

  return (
    <>
      <Header>
        <Button variant='ghost' size='sm' asChild>
          <Link to='/grading'>
            <ArrowLeft /> 作业批改
          </Link>
        </Button>
        <span className='truncate font-semibold'>{batch?.title}</span>
        {batch?.class_name && (
          <Badge variant='outline' className='shrink-0'>
            {batch.class_name}
          </Badge>
        )}
        {batch && batchProfileLabel(batch) && (
          <Badge
            variant='secondary'
            className='shrink-0'
            title={batch.profile_summary ?? undefined}
          >
            {batchProfileLabel(batch)}
          </Badge>
        )}
        {batch && (
          <span className='shrink-0 text-sm whitespace-nowrap text-muted-foreground'>
            {batch.done}/{batch.total} 已批改
          </span>
        )}
        {batch && readOnly && (
          <span className='text-sm text-muted-foreground'>
            {batch.owner_name || '本校老师'}的作业 · 只读
          </span>
        )}
        <div className='ms-auto flex items-center gap-2'>
          {batch && batch.done > 0 && (
            <div
              className='hidden grid-cols-2 gap-1 rounded-md bg-muted p-1 text-xs sm:grid'
              role='group'
              aria-label='复核方式'
            >
              {[
                { value: 'page', label: '逐页复核' },
                { value: 'question', label: '按题复核' },
              ].map(({ value, label }) => (
                <button
                  key={value}
                  type='button'
                  aria-pressed={view === value}
                  onClick={() => setView(value as 'page' | 'question')}
                  className={cn(
                    'rounded px-2 py-1 font-medium transition-colors',
                    view === value
                      ? 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {batch && !readOnly && (
            <BatchRoster
              key={batch.id}
              batchId={batch.id}
              batchTitle={batch.title}
            />
          )}
          {batch && batch.done > 0 && (
            <Button size='sm' variant='outline' asChild>
              <Link
                to='/grading/$batchId/report'
                params={{ batchId }}
                title='高频错题、知识点分布与讲评清单'
              >
                <BarChart3 /> 学情讲评
              </Link>
            </Button>
          )}
          {batch && !readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size='sm'
                  variant='outline'
                  aria-label='更多工具'
                  title='标准答案批改、跨页合并批改等工具'
                >
                  <Wrench /> 更多工具
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end'>
                <DropdownMenuItem onSelect={() => setAnswerKeyOpen(true)}>
                  <FileCheck2 /> 标准答案批改
                </DropdownMenuItem>
                {pages.length >= 2 && (
                  <DropdownMenuItem onSelect={() => setJointOpen(true)}>
                    <Layers /> 跨页合并批改
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {batch && !readOnly && <BatchMenu batch={batch} />}
          <ThemeSwitch />
          <ConfigDrawer />
          <ProfileDropdown />
        </div>
      </Header>
      {batch && !readOnly && (
        <>
          <AnswerKeyDialog
            key={`key-${batch.id}`}
            batch={batch}
            pages={pages}
            open={answerKeyOpen}
            onOpenChange={setAnswerKeyOpen}
            hideTrigger
          />
          {pages.length >= 2 && (
            <JointGradingDialog
              key={`joint-${batch.id}`}
              batchId={batch.id}
              pages={pages}
              open={jointOpen}
              onOpenChange={setJointOpen}
              hideTrigger
            />
          )}
        </>
      )}
      <Main fixed fluid className='p-0'>
        {error && (
          <p className='p-6 text-sm text-destructive'>{error.message}</p>
        )}
        <div className='flex min-h-0 flex-1 border-t'>
          {view === 'question' && pages.length > 0 ? (
            <div className='min-w-0 flex-1'>
              <QuestionStrip
                batchId={batchId}
                pages={pages}
                readOnly={readOnly}
              />
            </div>
          ) : (
            <>
              {pages.length > 1 && (
                <div className='flex w-36 shrink-0 flex-col border-e xl:w-44'>
                  <div
                    className='grid grid-cols-3 gap-0.5 border-b bg-muted/30 p-1.5 text-[11px]'
                    role='group'
                    aria-label='筛选作业页'
                  >
                    {[
                      { value: 'all', label: '全部', count: pages.length },
                      {
                        value: 'unreviewed',
                        label: '待复核',
                        count: unreviewedCount,
                      },
                      {
                        value: 'unbound',
                        label: '未认领',
                        count: unboundCount,
                      },
                    ].map(({ value, label, count }) => (
                      <button
                        key={value}
                        type='button'
                        aria-label={`${label} ${count}`}
                        aria-pressed={pageFilter === value}
                        onClick={() => setPageFilter(value as PageFilter)}
                        className={cn(
                          'flex flex-col items-center rounded px-1 py-1 leading-tight font-medium transition-colors',
                          pageFilter === value
                            ? 'bg-background text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        <span>{label}</span>
                        <span
                          className={cn(
                            'text-[10px] tabular-nums',
                            pageFilter === value
                              ? 'text-primary'
                              : 'text-muted-foreground/80'
                          )}
                        >
                          {count}
                        </span>
                      </button>
                    ))}
                  </div>
                  <ScrollArea className='min-h-0 flex-1'>
                    <div className='space-y-2 p-2'>
                      {filteredPages.length > 0 ? (
                        filteredPages.map((p) => (
                          <PageThumb
                            key={p.id}
                            page={p}
                            active={p.id === current?.id}
                            onClick={() => select(p.id)}
                          />
                        ))
                      ) : (
                        <div className='space-y-1.5 px-1 py-6 text-center text-xs text-muted-foreground'>
                          <p>没有符合条件的页面</p>
                          <Button
                            type='button'
                            variant='ghost'
                            size='sm'
                            className='h-7 px-2 text-xs'
                            onClick={() => setPageFilter('all')}
                          >
                            查看全部
                          </Button>
                        </div>
                      )}
                    </div>
                  </ScrollArea>
                </div>
              )}
              <div className='min-w-0 flex-1'>
                {current && current.status === 'done' ? (
                  <PaperEditor
                    key={`${current.id}-${readOnly}`}
                    batchId={batchId}
                    pageId={current.id}
                    readOnly={readOnly}
                  />
                ) : current ? (
                  <PageStatus
                    page={current}
                    batchId={batchId}
                    etaSeconds={batch?.eta_seconds}
                    readOnly={readOnly}
                  />
                ) : error ? null : (
                  <div className='flex h-full items-center justify-center text-muted-foreground'>
                    <Loader2 className='me-2 size-4 animate-spin' /> 载入中…
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </Main>
    </>
  )
}

function PageThumb({
  page,
  active,
  onClick,
}: {
  page: PageInfo
  active: boolean
  onClick: () => void
}) {
  const hasStudent = Boolean(page.student_id)
  return (
    <button
      type='button'
      onClick={onClick}
      className={cn(
        'w-full overflow-hidden rounded-md border text-start transition-colors hover:bg-accent/50',
        active && 'border-primary ring-1 ring-primary'
      )}
    >
      <img
        src={gradingApi.imageUrl(page.id)}
        alt={page.student_name || page.name}
        className='aspect-[3/4] w-full object-cover'
        loading='lazy'
      />
      <div className='space-y-0.5 px-2 py-1.5'>
        {hasStudent ? (
          <div className='truncate text-xs font-semibold text-foreground'>
            {page.student_name || '已认领'}
          </div>
        ) : (
          <div className='flex items-center'>
            <span className='inline-flex items-center rounded bg-orange-100 px-1.5 py-0.5 text-[11px] font-medium text-orange-700 dark:bg-orange-950/60 dark:text-orange-300'>
              未认领
            </span>
          </div>
        )}
        <div
          className='truncate text-[11px] text-muted-foreground'
          title={page.name}
        >
          {page.name}
        </div>
        <div className='flex items-center gap-1 text-[11px] text-muted-foreground'>
          {inProgress(page.status) && (
            <Loader2 className='size-3 animate-spin' />
          )}
          {page.status === 'done' && page.reviewed && (
            <CheckCircle2 className='size-3 text-emerald-600' />
          )}
          {page.status === 'done' && page.reviewed
            ? '已复核'
            : pageStatusLabel[page.status]}
        </div>
      </div>
    </button>
  )
}

function PageStatus({
  page,
  batchId,
  etaSeconds,
  readOnly,
}: {
  page: PageInfo
  batchId: string
  etaSeconds?: number
  readOnly: boolean
}) {
  const queryClient = useQueryClient()
  const retry = async (allowResubmit: boolean) => {
    if (readOnly) return
    try {
      await gradingApi.retryPage(page.id, allowResubmit)
      await queryClient.invalidateQueries({
        queryKey: gradingKey('batch', batchId),
      })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '重试失败')
    }
  }

  if (inProgress(page.status)) {
    return <GradingProgress page={page} etaSeconds={etaSeconds} />
  }

  return (
    <div className='flex h-full flex-col items-center justify-center gap-3 p-6 text-center'>
      <AlertTriangle className='size-8 text-amber-500' />
      <p className='font-medium'>{pageStatusLabel[page.status]}</p>
      {page.joint_group && (
        <p className='text-xs text-muted-foreground'>
          {page.joint_role === 'member'
            ? '这一页正随相邻页一起跨页批改，结果会自动拆回各页'
            : '这一页正带动相邻页一起跨页批改，结果会自动拆回各页'}
        </p>
      )}
      {page.error && (
        <p className='max-w-md text-sm text-muted-foreground'>{page.error}</p>
      )}
      <div className='flex gap-2'>
        {!readOnly && page.status === 'timeout' && (
          <Button onClick={() => retry(false)}>
            <RotateCcw /> 继续查询（不重复计费）
          </Button>
        )}
        {!readOnly &&
          (page.status === 'failed' || page.status === 'uncertain') && (
            <Button variant='outline' onClick={() => retry(true)}>
              <RotateCcw /> 重新提交（会再次计费）
            </Button>
          )}
      </div>
    </div>
  )
}
