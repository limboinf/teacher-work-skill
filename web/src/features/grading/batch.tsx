import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  RotateCcw,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useSidebar } from '@/components/ui/sidebar'
import { ConfigDrawer } from '@/components/config-drawer'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { ThemeSwitch } from '@/components/theme-switch'
import {
  type PageInfo,
  batchProfileLabel,
  canEditBatch,
  gradingApi,
  gradingKey,
  inProgress,
  pageStatusLabel,
} from './api'
import { PaperEditor } from './editor/paper-editor'
import { GradingProgress } from './progress'

export function GradingBatch({
  batchId,
  pageId,
}: {
  batchId: string
  pageId?: string
}) {
  const navigate = useNavigate()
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
          <span className='text-sm text-muted-foreground'>
            {batch.done}/{batch.total} 已批改
          </span>
        )}
        {batch && readOnly && (
          <span className='text-sm text-muted-foreground'>
            {batch.owner_name || '本校老师'}的作业 · 只读
          </span>
        )}
        <div className='ms-auto flex items-center gap-2'>
          <ThemeSwitch />
          <ConfigDrawer />
          <ProfileDropdown />
        </div>
      </Header>
      <Main fixed fluid className='p-0'>
        {error && (
          <p className='p-6 text-sm text-destructive'>{error.message}</p>
        )}
        <div className='flex min-h-0 flex-1 border-t'>
          {pages.length > 1 && (
            <div className='w-28 shrink-0 border-e xl:w-36'>
              <ScrollArea className='h-full'>
                <div className='space-y-2 p-2'>
                  {pages.map((p) => (
                    <PageThumb
                      key={p.id}
                      page={p}
                      active={p.id === current?.id}
                      onClick={() => select(p.id)}
                    />
                  ))}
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
            ) : (
              <div className='flex h-full items-center justify-center text-muted-foreground'>
                <Loader2 className='me-2 size-4 animate-spin' /> 载入中…
              </div>
            )}
          </div>
        </div>
      </Main>
    </>
  )
}

// 批改时把卷面让到最大：进入时收起主导航，离开时恢复原状（左上角按钮仍可随时展开）
function useFocusMode() {
  const { open, setOpen } = useSidebar()
  const initial = useRef(open)
  useEffect(() => {
    const wasOpen = initial.current
    setOpen(false)
    return () => setOpen(wasOpen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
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
  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full overflow-hidden rounded-md border text-start transition-colors hover:bg-accent/50',
        active && 'border-primary ring-1 ring-primary'
      )}
    >
      <img
        src={gradingApi.imageUrl(page.id)}
        alt={page.name}
        className='aspect-[3/4] w-full object-cover'
        loading='lazy'
      />
      <div className='space-y-0.5 px-2 py-1.5'>
        <div className='truncate text-xs font-medium'>{page.name}</div>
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
