import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Layers, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { type PageInfo, gradingApi, gradingKey } from './api'

const MIN_JOINT = 2
const MAX_JOINT = 6

// 多图联合批改：一道题跨了两页时，把这几页合成一个任务提交（ImageBase64List），结果按页拆回
export function JointGradingDialog({
  batchId,
  pages,
}: {
  batchId: string
  pages: PageInfo[]
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  // 只有还没批改、没在跑的页能参与
  const candidates = pages.filter(
    (p) =>
      p.status === 'pending' || p.status === 'failed' || p.status === 'timeout'
  )
  const joint = useMutation({
    mutationFn: () => gradingApi.gradeJointly(batchId, selected),
    onSuccess: async (result) => {
      toast.success(
        `已把 ${result.page_ids.length} 页合成一个任务提交，云端会一起切题批改`
      )
      setOpen(false)
      setSelected([])
      await queryClient.invalidateQueries({
        queryKey: gradingKey('batch', batchId),
      })
    },
    onError: (e) => toast.error(e.message),
  })
  const toggle = (id: string) =>
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  const ready = selected.length >= MIN_JOINT && selected.length <= MAX_JOINT

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size='sm'
          variant='outline'
          title='一道题跨了两页时，把这几页合成一个任务批改'
        >
          <Layers /> 联合批改
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>多图联合批改</DialogTitle>
          <DialogDescription>
            一道题跨了两页（比如应用题写到了下一页）时，把这几页合成一个任务一起批改，云端会按跨页切题。
            选 {MIN_JOINT}–{MAX_JOINT}{' '}
            页未批改的页面；按页序提交，结果仍拆回各页。
          </DialogDescription>
        </DialogHeader>
        <div className='max-h-72 space-y-2 overflow-y-auto'>
          {candidates.length < MIN_JOINT && (
            <p className='text-sm text-muted-foreground'>
              没有足够的待批改页面。已批改的页面不能参与联合批改。
            </p>
          )}
          {candidates.map((page) => (
            <Label
              key={page.id}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm font-normal',
                selected.includes(page.id) && 'border-primary bg-accent/40'
              )}
            >
              <Checkbox
                checked={selected.includes(page.id)}
                onCheckedChange={() => toggle(page.id)}
                aria-label={`第 ${page.position + 1} 页 ${page.name}`}
              />
              <span className='min-w-0 flex-1'>
                <span className='block truncate font-medium'>
                  第 {page.position + 1} 页 · {page.name}
                </span>
                {page.joint_group && (
                  <span className='text-xs text-muted-foreground'>
                    已在联合任务中
                  </span>
                )}
              </span>
            </Label>
          ))}
        </div>
        {selected.length > MAX_JOINT && (
          <p className='text-xs text-destructive'>一次最多选 {MAX_JOINT} 页</p>
        )}
        <DialogFooter>
          <Button variant='outline' onClick={() => setOpen(false)}>
            取消
          </Button>
          <Button
            disabled={!ready || joint.isPending}
            onClick={() => joint.mutate()}
          >
            {joint.isPending ? (
              <Loader2 className='animate-spin' />
            ) : (
              <Layers />
            )}
            联合批改 {selected.length} 页
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
