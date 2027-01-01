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

// 跨页合并批改：一道题写到下一页时，把相邻几页合在一起提交，结果仍按原页拆回
export function JointGradingDialog({
  batchId,
  pages,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  batchId: string
  pages: PageInfo[]
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}) {
  const queryClient = useQueryClient()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen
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
        `已把 ${result.page_ids.length} 页合在一起提交，AI 会自动衔接跨页题目`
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
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button
            size='sm'
            variant='outline'
            title='一道题写到了下一页时，把这几页合在一起批改'
          >
            <Layers /> 跨页合并批改
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>跨页合并批改</DialogTitle>
          <DialogDescription>
            一道题跨了两页（比如应用题写到了下一页）时，勾选相邻的 {MIN_JOINT}–
            {MAX_JOINT} 页待批改页面合在一起识别，AI
            会自动把跨页题目连起来批改，结果仍按原页显示。
          </DialogDescription>
        </DialogHeader>
        <div className='max-h-72 space-y-2 overflow-y-auto'>
          {candidates.length < MIN_JOINT && (
            <p className='text-sm text-muted-foreground'>
              没有足够的待批改页面。已批改的页面不能再参与跨页合并。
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
                  第 {page.position + 1} 页 · {page.student_name || page.name}
                </span>
                {page.student_name && (
                  <span className='block truncate text-xs text-muted-foreground'>
                    {page.name}
                  </span>
                )}
                {page.joint_group && (
                  <span className='text-xs text-muted-foreground'>
                    已加入跨页合并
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
            合并批改 {selected.length} 页
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
