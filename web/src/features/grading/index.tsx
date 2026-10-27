import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ImagePlus, Loader2, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { PageLayout } from '@/components/layout/page-layout'
import { canEditBatch, gradingApi, gradingKey } from './api'

const ACCEPT = ['image/jpeg', 'image/png', 'image/bmp']

export function Grading() {
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.auth.user)
  const [files, setFiles] = useState<File[]>([])
  const [title, setTitle] = useState('')
  const [stepCorrection, setStepCorrection] = useState(true)
  const [dragging, setDragging] = useState(false)

  const batches = useQuery({
    queryKey: gradingKey('batches'),
    queryFn: gradingApi.listBatches,
  })

  const create = useMutation({
    mutationFn: () => gradingApi.createBatch(files, title, stepCorrection),
    onSuccess: ({ id }) =>
      navigate({ to: '/grading/$batchId', params: { batchId: id } }),
    onError: (e) => toast.error(e.message),
  })

  const addFiles = (list: FileList | null) => {
    const accepted = [...(list ?? [])].filter((f) => ACCEPT.includes(f.type))
    if (list && accepted.length < list.length)
      toast.warning('只支持 JPG、PNG、BMP 图片')
    setFiles((prev) =>
      [...prev, ...accepted].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    )
  }

  return (
    <PageLayout
      title='作业批改'
      description={
        user?.role === 'school_admin'
          ? '上传并批改自己的作业，也可只读查看本校其他老师的作业。'
          : '上传作业照片，AI 批改后在卷面上直接用画笔复核'
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>新建批改</CardTitle>
          <CardDescription>
            每张图片单独批改，按文件名排序；云端限频，约 6 秒提交一张
          </CardDescription>
        </CardHeader>
        <CardContent className='space-y-4'>
          <label
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              addFiles(e.dataTransfer.files)
            }}
            className={cn(
              'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-8 text-center text-sm text-muted-foreground transition-colors hover:bg-accent/40',
              dragging && 'border-primary bg-accent/40'
            )}
          >
            <ImagePlus className='size-8' />
            <span>拖入作业照片，或点击选择（可多选）</span>
            <input
              type='file'
              multiple
              accept={ACCEPT.join(',')}
              className='hidden'
              onChange={(e) => {
                addFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </label>

          {files.length > 0 && (
            <div className='grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8'>
              {files.map((f, i) => (
                <div
                  key={`${f.name}-${i}`}
                  className='group relative overflow-hidden rounded-md border'
                >
                  <img
                    src={URL.createObjectURL(f)}
                    alt={f.name}
                    className='aspect-[3/4] w-full object-cover'
                  />
                  <div className='truncate px-1.5 py-1 text-xs'>{f.name}</div>
                  <button
                    aria-label='移除'
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}
                    className='absolute end-1 top-1 rounded-full bg-background/90 p-0.5 opacity-0 shadow group-hover:opacity-100'
                  >
                    <X className='size-3.5' />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className='flex flex-wrap items-end gap-4'>
            <div className='w-72 space-y-2'>
              <Label htmlFor='batch-title'>作业名称</Label>
              <Input
                id='batch-title'
                placeholder='例如：5.1 一元一次方程 课时作业'
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className='flex items-center gap-2 pb-2'>
              <Switch
                id='step'
                checked={stepCorrection}
                onCheckedChange={setStepCorrection}
              />
              <Label htmlFor='step'>步骤批改（解答题更细，稍慢）</Label>
            </div>
            <Button
              className='ms-auto'
              disabled={!files.length || create.isPending}
              onClick={() => create.mutate()}
            >
              {create.isPending ? (
                <Loader2 className='animate-spin' />
              ) : (
                <Sparkles />
              )}
              开始批改 {files.length > 0 && `（${files.length} 张）`}
            </Button>
          </div>
        </CardContent>
      </Card>

      <h2 className='mt-8 mb-3 text-lg font-semibold'>
        {user?.role === 'school_admin' ? '本校历史批改' : '历史批改'}
      </h2>
      {batches.error && (
        <p className='text-sm text-destructive'>
          无法连接批改服务：{batches.error.message}
        </p>
      )}
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        {batches.data?.map((b) => (
          <Link key={b.id} to='/grading/$batchId' params={{ batchId: b.id }}>
            <Card className='gap-2 py-4 transition-colors hover:bg-accent/40'>
              <CardHeader className='px-4'>
                <CardTitle className='truncate text-base'>{b.title}</CardTitle>
                <CardDescription>
                  {new Date(b.created_at).toLocaleString('zh-CN')}
                </CardDescription>
              </CardHeader>
              <CardContent className='flex flex-wrap gap-2 px-4 text-xs'>
                {user?.role === 'school_admin' && (
                  <Badge variant='outline'>
                    {canEditBatch(b)
                      ? '我的作业'
                      : `${b.owner_name || '本校老师'}的作业 · 只读`}
                  </Badge>
                )}
                <Badge variant='secondary'>{b.total} 张</Badge>
                {b.done > 0 && <Badge variant='outline'>已批改 {b.done}</Badge>}
                {b.pending > 0 && <Badge>进行中 {b.pending}</Badge>}
                {b.failed > 0 && (
                  <Badge variant='destructive'>失败 {b.failed}</Badge>
                )}
                {b.mode === 'imported' && (
                  <Badge variant='outline'>导入样例</Badge>
                )}
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </PageLayout>
  )
}
