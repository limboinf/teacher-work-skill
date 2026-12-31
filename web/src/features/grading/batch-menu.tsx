import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  FilePlus2,
  Loader2,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { type Batch, gradingApi } from './api'

const ACCEPT = ['image/jpeg', 'image/png', 'image/bmp']
const MAX_TITLE = 100

// 批次所有者的管理入口：重命名、补传作业页、删除
export function BatchMenu({ batch }: { batch: Batch }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [renameOpen, setRenameOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [title, setTitle] = useState(batch.title)
  const fileInput = useRef<HTMLInputElement>(null)
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['grading'] })

  const rename = useMutation({
    mutationFn: () => gradingApi.renameBatch(batch.id, title.trim()),
    onSuccess: async () => {
      toast.success('已重命名批次')
      setRenameOpen(false)
      await invalidate()
    },
    onError: (e) => toast.error(e.message),
  })
  const upload = useMutation({
    mutationFn: (files: File[]) => gradingApi.addPages(batch.id, files),
    onSuccess: async ({ ids }) => {
      toast.success(`已补传 ${ids.length} 页，已加入批改队列`)
      await invalidate()
    },
    onError: (e) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: () => gradingApi.deleteBatch(batch.id),
    onSuccess: async () => {
      toast.success('已删除批次')
      await invalidate()
      navigate({ to: '/grading' })
    },
    onError: (e) => toast.error(e.message),
  })

  const pickFiles = (list: FileList | null) => {
    const accepted = [...(list ?? [])].filter((f) => ACCEPT.includes(f.type))
    if (list && accepted.length < list.length)
      toast.warning('只支持 JPG、PNG、BMP 图片')
    if (accepted.length) upload.mutate(accepted)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size='sm'
            variant='outline'
            aria-label='批次操作'
            disabled={batch.running}
          >
            <MoreHorizontal /> 更多
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          <DropdownMenuItem
            onSelect={() => {
              setTitle(batch.title)
              setRenameOpen(true)
            }}
          >
            <Pencil /> 重命名批次
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
            <FilePlus2 /> 补传作业页
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant='destructive'
            onSelect={() => setDeleteOpen(true)}
          >
            <Trash2 /> 删除批次
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={fileInput}
        type='file'
        multiple
        accept={ACCEPT.join(',')}
        className='hidden'
        aria-label='补传作业页'
        onChange={(e) => {
          pickFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className='sm:max-w-sm'>
          <DialogHeader>
            <DialogTitle>重命名批次</DialogTitle>
            <DialogDescription>
              名称会显示在报告标题与导出文件名里
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (title.trim()) rename.mutate()
            }}
            className='space-y-4'
          >
            <div className='space-y-2'>
              <Label htmlFor='batch-rename'>批次名称</Label>
              <Input
                id='batch-rename'
                value={title}
                maxLength={MAX_TITLE}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button
                type='button'
                variant='outline'
                onClick={() => setRenameOpen(false)}
              >
                取消
              </Button>
              <Button
                type='submit'
                disabled={!title.trim() || rename.isPending}
              >
                {rename.isPending && <Loader2 className='animate-spin' />}
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title='删除批次'
        desc={`「${batch.title}」及其 ${batch.total} 页的批改结果与留痕图将被永久删除，无法恢复。`}
        confirmText='删除'
        destructive
        isLoading={remove.isPending}
        handleConfirm={() => remove.mutate()}
      />
    </>
  )
}
