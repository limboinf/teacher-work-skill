import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FileText, Loader2, Search, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PageLayout } from '@/components/layout/page-layout'
import {
  copyText,
  MATERIAL_KIND_LABELS,
  type MaterialKind,
  teachingApi,
  teachingKey,
} from '../teaching-api'

type Filter = MaterialKind | 'all'

// 个人资料库：讲评课教案、家校沟通草稿、学情报告自动沉淀在这里，按老师隔离
export function Library() {
  const [kind, setKind] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const materials = useQuery({
    queryKey: teachingKey('materials', kind, q),
    queryFn: () =>
      teachingApi.materials({
        kind: kind === 'all' ? undefined : kind,
        q: q || undefined,
      }),
  })

  return (
    <PageLayout
      title='我的资料'
      description='讲评课教案、家校沟通草稿自动沉淀在这里，只属于你自己。点开可修改、复制或删除。'
    >
      <div className='flex flex-wrap items-center gap-3'>
        <Tabs value={kind} onValueChange={(v) => setKind(v as Filter)}>
          <TabsList>
            <TabsTrigger value='all'>全部</TabsTrigger>
            {(Object.keys(MATERIAL_KIND_LABELS) as MaterialKind[]).map((k) => (
              <TabsTrigger key={k} value={k}>
                {MATERIAL_KIND_LABELS[k]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className='relative ms-auto w-full sm:w-64'>
          <Search className='absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground' />
          <Input
            aria-label='搜索资料'
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder='搜索标题或正文'
            className='pl-8'
          />
        </div>
      </div>

      {materials.isLoading && (
        <p className='flex items-center gap-2 text-sm text-muted-foreground'>
          <Loader2 className='size-4 animate-spin' /> 载入中…
        </p>
      )}
      {materials.error && (
        <p className='text-sm text-destructive'>{materials.error.message}</p>
      )}
      {materials.data && materials.data.length === 0 && (
        <p className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
          这里还没有资料。在学情报告页生成「讲评课教案」或「班级通报草稿」，在学生档案页生成「沟通草稿」，都会自动存进来。
        </p>
      )}
      <ul className='space-y-2'>
        {materials.data?.map((m) => (
          <li key={m.id}>
            <button
              type='button'
              onClick={() => setOpenId(m.id)}
              className='flex w-full flex-wrap items-start gap-3 rounded-lg border p-4 text-start transition-colors hover:bg-accent/40'
            >
              <FileText className='mt-0.5 size-4 shrink-0 text-primary' />
              <div className='min-w-0 flex-1'>
                <div className='flex flex-wrap items-center gap-2'>
                  <span className='font-medium'>{m.title}</span>
                  <Badge variant='secondary'>{m.kind_label}</Badge>
                  {typeof m.meta.polished === 'boolean' && m.meta.polished && (
                    <Badge variant='outline'>LLM 润色</Badge>
                  )}
                </div>
                <p className='mt-1 line-clamp-2 text-sm text-muted-foreground'>
                  {m.summary}
                </p>
                <p className='mt-1 text-xs text-muted-foreground'>
                  {m.updated_at.replace('T', ' ')}
                  {m.batch_title && <> · 来自批次「{m.batch_title}」</>}
                </p>
              </div>
            </button>
          </li>
        ))}
      </ul>

      <MaterialDialog id={openId} onClose={() => setOpenId(null)} />
    </PageLayout>
  )
}

function MaterialDialog({
  id,
  onClose,
}: {
  id: string | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [title, setTitle] = useState<string | null>(null)
  const [body, setBody] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const material = useQuery({
    queryKey: teachingKey('material', id),
    queryFn: () => teachingApi.material(id!),
    enabled: Boolean(id),
  })
  const data = material.data
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: teachingKey('materials') })
    queryClient.invalidateQueries({ queryKey: teachingKey('material', id) })
  }
  const save = useMutation({
    mutationFn: () =>
      teachingApi.updateMaterial(id!, {
        title: title ?? undefined,
        body: body ?? undefined,
      }),
    onSuccess: () => {
      toast.success('已保存')
      invalidate()
    },
    onError: (e: { message: string }) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: () => teachingApi.deleteMaterial(id!),
    onSuccess: () => {
      toast.success('已删除')
      invalidate()
      afterDelete()
    },
    onError: (e: { message: string }) => toast.error(e.message),
  })
  const copy = async () => {
    const ok = await copyText(body ?? data?.body ?? '')
    toast[ok ? 'success' : 'error'](
      ok ? '已复制' : '复制失败，请手动选择文本复制'
    )
  }
  const download = () => {
    const blob = new Blob([body ?? data?.body ?? ''], {
      type: 'text/markdown;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${(title ?? data?.title ?? '资料').replace(/[\\/:*?"<>|]/g, '_')}.md`
    link.click()
    URL.revokeObjectURL(url)
  }
  const close = () => {
    setTitle(null)
    setBody(null)
    onClose()
  }
  const afterDelete = () => {
    setConfirmDelete(false)
    onClose()
  }

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => !o && close()}>
      <DialogContent className='sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>{title ?? data?.title ?? '资料'}</DialogTitle>
          <DialogDescription>
            {data && (
              <>
                {data.kind_label} · {data.updated_at.replace('T', ' ')}
                {data.batch_title && (
                  <>
                    {' '}
                    · 来自批次{' '}
                    <Link
                      to='/grading/$batchId'
                      params={{ batchId: data.source_batch_id! }}
                      className='underline'
                    >
                      {data.batch_title}
                    </Link>
                  </>
                )}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {material.isLoading && (
          <p className='flex items-center gap-2 text-sm text-muted-foreground'>
            <Loader2 className='size-4 animate-spin' /> 载入中…
          </p>
        )}
        {data && (
          <div className='space-y-3'>
            <Input
              aria-label='资料标题'
              value={title ?? data.title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={!data.can_edit}
            />
            <Textarea
              aria-label='资料正文'
              value={body ?? data.body}
              onChange={(e) => setBody(e.target.value)}
              rows={Math.min(
                28,
                Math.max(10, (body ?? data.body).split('\n').length + 1)
              )}
              className='max-h-[60vh]'
              disabled={!data.can_edit}
            />
            <DialogFooter className='gap-2 sm:justify-between'>
              {data.can_edit ? (
                <Button
                  variant='ghost'
                  size='sm'
                  className='text-destructive'
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 /> 删除
                </Button>
              ) : (
                <span className='text-xs text-muted-foreground'>只读</span>
              )}
              <div className='flex gap-2'>
                <Button variant='outline' onClick={download}>
                  下载 .md
                </Button>
                <Button variant='outline' onClick={copy}>
                  复制
                </Button>
                {data.can_edit && (
                  <Button
                    onClick={() => save.mutate()}
                    disabled={
                      save.isPending || (title === null && body === null)
                    }
                  >
                    {save.isPending && <Loader2 className='animate-spin' />}
                    保存
                  </Button>
                )}
              </div>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title='删除这份资料？'
        desc='删除后不能恢复；来源批次的批改结果不受影响。'
        confirmText='删除'
        destructive
        isLoading={remove.isPending}
        handleConfirm={() => remove.mutate()}
      />
    </Dialog>
  )
}
