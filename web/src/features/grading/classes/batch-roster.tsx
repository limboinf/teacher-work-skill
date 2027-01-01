import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FileDown, Loader2, Users, Wand2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { gradingApi, gradingKey, pageStatusLabel } from '../api'
import {
  byStudentZipUrl,
  downloadUrl,
  rosterApi,
  rosterKey,
  type CollectionProgress,
} from '../roster-api'

const NONE = '__none__'
const MAX_MISSING = 40

// 批次页的「名单与进度」：选班级、按文件名匹配、逐页绑学生、看缺交、按学生导出
export function BatchRoster({
  batchId,
  batchTitle,
}: {
  batchId: string
  batchTitle: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size='sm'
          variant='outline'
          title='绑定班级与学生，查看缺交名单'
        >
          <Users /> 名单与进度
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-3xl'>
        <DialogHeader>
          <DialogTitle>名单与进度</DialogTitle>
          <DialogDescription>
            「{batchTitle}
            」：先选班级，再按文件名自动匹配或逐页选择学生；缺交和未绑定的页面会列出来。
          </DialogDescription>
        </DialogHeader>
        {open && <RosterPanel batchId={batchId} />}
      </DialogContent>
    </Dialog>
  )
}

function RosterPanel({ batchId }: { batchId: string }) {
  const queryClient = useQueryClient()
  const classes = useQuery({
    queryKey: rosterKey('classes'),
    queryFn: rosterApi.listClasses,
  })
  const progress = useQuery({
    queryKey: rosterKey('progress', batchId),
    queryFn: () => rosterApi.batchRoster(batchId),
  })
  const refresh = async () => {
    await queryClient.invalidateQueries({
      queryKey: rosterKey('progress', batchId),
    })
    await queryClient.invalidateQueries({
      queryKey: gradingKey('batch', batchId),
    })
  }
  const setClass = useMutation({
    mutationFn: (classId: string) =>
      rosterApi.setBatchClass(batchId, classId === NONE ? null : classId),
    onSuccess: async () => {
      toast.success('已关联班级')
      await refresh()
    },
    onError: (e) => toast.error(e.message),
  })
  const autoBind = useMutation({
    mutationFn: () => rosterApi.autoBind(batchId),
    onSuccess: async (result) => {
      toast.success(
        result.ambiguous.length
          ? `已匹配 ${result.bound} 页；${result.ambiguous.length} 页文件名对应多个学生，请手动选择`
          : `已按文件名匹配 ${result.bound} 页`
      )
      await refresh()
    },
    onError: (e) => toast.error(e.message),
  })
  const data = progress.data
  const mine = (classes.data ?? []).filter((c) => c.can_edit !== false)

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={data?.class_id ?? NONE}
          onValueChange={(v) => setClass.mutate(v)}
          disabled={setClass.isPending || classes.isLoading}
        >
          <SelectTrigger aria-label='班级' className='w-56'>
            <SelectValue placeholder='选择班级' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>不关联班级</SelectItem>
            {mine.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}（{c.student_count ?? 0} 人）
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {data?.class && (
          <>
            <Button
              variant='outline'
              onClick={() => autoBind.mutate()}
              disabled={autoBind.isPending}
            >
              {autoBind.isPending ? (
                <Loader2 className='animate-spin' />
              ) : (
                <Wand2 />
              )}
              按文件名匹配
            </Button>
            <Button variant='outline' asChild>
              <Link to='/classes/$classId' params={{ classId: data.class.id }}>
                管理名单 / 知识点地图
              </Link>
            </Button>
          </>
        )}
        {mine.length === 0 && classes.data && (
          <span className='text-xs text-muted-foreground'>
            还没有班级，先去
            <Link className='underline' to='/classes'>
              班级与名单
            </Link>
            导入名单。
          </span>
        )}
      </div>

      {!data?.class ? (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          关联班级后，这里会显示每个学生的提交情况、缺交名单，并可按学生导出批注图。
        </p>
      ) : (
        <>
          <ProgressSummary progress={data} batchId={batchId} />
          <PageBindings progress={data} onChanged={refresh} />
        </>
      )}
    </div>
  )
}

function ProgressSummary({
  progress,
  batchId,
}: {
  progress: CollectionProgress
  batchId: string
}) {
  const missing = progress.missing
  return (
    <div className='space-y-2 rounded-lg border bg-muted/40 p-3 text-sm'>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='font-medium'>收集进度</span>
        <Badge variant='secondary'>已交 {progress.submitted.length}</Badge>
        <Badge variant={missing.length ? 'destructive' : 'outline'}>
          缺交 {missing.length}
        </Badge>
        <Badge variant='outline'>未绑定页面 {progress.unbound.length}</Badge>
        <Button
          size='sm'
          variant='outline'
          className='ms-auto'
          onClick={() => downloadUrl(byStudentZipUrl(batchId))}
          disabled={progress.submitted.length === 0}
        >
          <FileDown /> 按学生导出批注图
        </Button>
      </div>
      {missing.length > 0 && (
        <div className='text-muted-foreground'>
          缺交：
          {missing
            .slice(0, MAX_MISSING)
            .map((s) => s.display_name)
            .join('、')}
          {missing.length > MAX_MISSING && ` 等 ${missing.length} 人`}
        </div>
      )}
      {progress.unbound.length > 0 && (
        <div className='text-muted-foreground'>
          未绑定：{progress.unbound.map((p) => p.name).join('、')}
        </div>
      )}
    </div>
  )
}

function PageBindings({
  progress,
  onChanged,
}: {
  progress: CollectionProgress
  onChanged: () => Promise<void>
}) {
  const [saving, setSaving] = useState<string | null>(null)
  const pages = [
    ...progress.students.flatMap((s) =>
      s.pages.map((p) => ({ ...p, student_id: s.id }))
    ),
    ...progress.unbound.map((p) => ({ ...p, student_id: null })),
  ].sort((a, b) => a.position - b.position)
  const bind = async (pageId: string, studentId: string | null) => {
    setSaving(pageId)
    try {
      await rosterApi.setPageStudent(pageId, studentId)
      await onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '绑定失败')
    } finally {
      setSaving(null)
    }
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className='w-16'>页</TableHead>
          <TableHead>文件</TableHead>
          <TableHead className='w-24'>状态</TableHead>
          <TableHead className='w-60'>学生</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {pages.map((page) => (
          <TableRow key={page.id}>
            <TableCell className='text-muted-foreground'>
              {page.position + 1}
            </TableCell>
            <TableCell className='max-w-48 truncate' title={page.name}>
              <a
                href={gradingApi.imageUrl(page.id)}
                target='_blank'
                rel='noreferrer'
                className='underline-offset-2 hover:underline'
              >
                {page.name}
              </a>
            </TableCell>
            <TableCell className='text-xs text-muted-foreground'>
              {pageStatusLabel[page.status]}
            </TableCell>
            <TableCell>
              <Select
                value={page.student_id ?? NONE}
                onValueChange={(v) => bind(page.id, v === NONE ? null : v)}
                disabled={saving === page.id}
              >
                <SelectTrigger aria-label={`${page.name} 的学生`}>
                  <SelectValue placeholder='未绑定' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>未绑定</SelectItem>
                  {progress.students.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.display_name}
                      {s.student_no ? ` · ${s.student_no}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
