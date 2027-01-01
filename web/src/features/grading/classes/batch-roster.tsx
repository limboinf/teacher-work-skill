import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  Check,
  ChevronsUpDown,
  Copy,
  FileDown,
  Loader2,
  Search,
  Users,
  Wand2,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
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
import { Input } from '@/components/ui/input'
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

type RosterStudent = CollectionProgress['students'][number]

function studentTriggerLabel(s: RosterStudent) {
  return s.student_no ? `${s.display_name} · ${s.student_no}` : s.display_name
}

function studentOptionLabel(s: RosterStudent) {
  const base = studentTriggerLabel(s)
  return s.pages.length > 0 ? `${base}（已绑 ${s.pages.length} 页）` : base
}

// 批次页的「名单与收齐」：选班级、按文件名匹配、看图逐页绑学生、复制缺交名单、按学生导出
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
          title='绑定班级与学生，查看并复制缺交名单'
        >
          <Users /> 名单与收齐
        </Button>
      </DialogTrigger>
      <DialogContent className='flex max-h-[85vh] flex-col sm:max-w-3xl'>
        <DialogHeader>
          <DialogTitle>名单与收齐</DialogTitle>
          <DialogDescription>
            「{batchTitle}
            」：先选班级，可按文件名自动匹配或看缩略图逐页搜索认领；缺交和未绑定页面会列出来。
          </DialogDescription>
        </DialogHeader>
        {open && (
          <div className='min-h-0 flex-1 overflow-y-auto pe-1'>
            <RosterPanel batchId={batchId} batchTitle={batchTitle} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function RosterPanel({
  batchId,
  batchTitle,
}: {
  batchId: string
  batchTitle: string
}) {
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
          <ProgressSummary
            progress={data}
            batchId={batchId}
            batchTitle={batchTitle}
          />
          <PageBindings progress={data} onChanged={refresh} />
        </>
      )}
    </div>
  )
}

function ProgressSummary({
  progress,
  batchId,
  batchTitle,
}: {
  progress: CollectionProgress
  batchId: string
  batchTitle: string
}) {
  const missing = progress.missing
  const copyMissing = async () => {
    const names = missing.map((s) => s.display_name).join('、')
    const text = `《${batchTitle}》缺交（${missing.length}人）：${names}`
    try {
      await navigator.clipboard.writeText(text)
      toast.success('已复制缺交名单')
    } catch {
      toast.error('复制失败，请手动选中缺交名单复制')
    }
  }
  return (
    <div className='space-y-2 rounded-lg border bg-muted/40 p-3 text-sm'>
      <div className='flex flex-wrap items-center gap-2'>
        <span className='font-medium'>收集进度</span>
        <Badge variant='secondary'>已交 {progress.submitted.length}</Badge>
        <Badge variant={missing.length ? 'destructive' : 'outline'}>
          缺交 {missing.length}
        </Badge>
        <Badge variant='outline'>未绑定页面 {progress.unbound.length}</Badge>
        <div className='ms-auto flex flex-wrap items-center gap-2'>
          {missing.length > 0 && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={copyMissing}
            >
              <Copy /> 一键复制缺交名单
            </Button>
          )}
          <Button
            size='sm'
            variant='outline'
            onClick={() => downloadUrl(byStudentZipUrl(batchId))}
            disabled={progress.submitted.length === 0}
          >
            <FileDown /> 按学生导出批注图
          </Button>
        </div>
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
  const [previewPageId, setPreviewPageId] = useState<string | null>(null)
  const pages = [
    ...progress.students.flatMap((s) =>
      s.pages.map((p) => ({ ...p, student_id: s.id }))
    ),
    ...progress.unbound.map((p) => ({ ...p, student_id: null })),
  ].sort((a, b) => a.position - b.position)
  const previewIndex = previewPageId
    ? pages.findIndex((p) => p.id === previewPageId)
    : -1
  const previewPage = previewIndex >= 0 ? pages[previewIndex] : null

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
    <div className='space-y-3'>
      {previewPage && (
        <div
          role='region'
          aria-label='作业大图预览'
          className='space-y-2 rounded-lg border bg-muted/30 p-3'
        >
          <div className='flex flex-wrap items-center gap-2 text-sm'>
            <span className='font-medium'>
              第 {previewPage.position + 1} 页 · {previewPage.name}
            </span>
            <div className='ms-auto flex items-center gap-1'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={previewIndex <= 0}
                onClick={() =>
                  setPreviewPageId(pages[previewIndex - 1]?.id ?? null)
                }
              >
                上一页
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={previewIndex >= pages.length - 1}
                onClick={() =>
                  setPreviewPageId(pages[previewIndex + 1]?.id ?? null)
                }
              >
                下一页
              </Button>
              <Button
                type='button'
                size='sm'
                variant='ghost'
                aria-label='关闭预览'
                onClick={() => setPreviewPageId(null)}
              >
                <X /> 关闭预览
              </Button>
            </div>
          </div>
          <div className='flex justify-center overflow-auto rounded border bg-background p-2'>
            <img
              src={gradingApi.imageUrl(previewPage.id)}
              alt={`${previewPage.name} 大图预览`}
              className='max-h-72 w-auto object-contain'
            />
          </div>
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className='w-12'>页</TableHead>
            <TableHead className='w-16'>缩略图</TableHead>
            <TableHead>文件</TableHead>
            <TableHead className='w-20'>状态</TableHead>
            <TableHead className='w-64'>学生</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pages.map((page) => (
            <TableRow key={page.id}>
              <TableCell className='text-muted-foreground'>
                {page.position + 1}
              </TableCell>
              <TableCell>
                <button
                  type='button'
                  aria-label={`预览 ${page.name}`}
                  title='点击查看大图'
                  onClick={() => setPreviewPageId(page.id)}
                  className={cn(
                    'block size-12 overflow-hidden rounded border bg-muted transition-colors hover:border-primary',
                    previewPageId === page.id &&
                      'border-primary ring-1 ring-primary'
                  )}
                >
                  <img
                    src={gradingApi.imageUrl(page.id)}
                    alt={page.name}
                    className='size-full object-cover'
                    loading='lazy'
                  />
                </button>
              </TableCell>
              <TableCell className='max-w-44 truncate' title={page.name}>
                <button
                  type='button'
                  onClick={() => setPreviewPageId(page.id)}
                  className='max-w-full truncate text-start underline-offset-2 hover:underline'
                >
                  {page.name}
                </button>
              </TableCell>
              <TableCell className='text-xs text-muted-foreground'>
                {pageStatusLabel[page.status]}
              </TableCell>
              <TableCell>
                <StudentPicker
                  students={progress.students}
                  value={page.student_id}
                  disabled={saving === page.id}
                  ariaLabel={`${page.name} 的学生`}
                  onSelect={(studentId) => bind(page.id, studentId)}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function StudentPicker({
  students,
  value,
  disabled,
  ariaLabel,
  onSelect,
}: {
  students: RosterStudent[]
  value: string | null
  disabled: boolean
  ariaLabel: string
  onSelect: (studentId: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 256,
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const selected = value ? students.find((s) => s.id === value) : null

  const normalizedQuery = query.trim().toLowerCase()
  const filtered = normalizedQuery
    ? students.filter((s) =>
        [s.display_name, s.name, s.student_no, s.alias]
          .filter(Boolean)
          .some((field) => field.toLowerCase().includes(normalizedQuery))
      )
    : students

  const updatePosition = () => {
    const trigger = triggerRef.current
    if (!trigger) return
    const container = trigger.closest('[data-slot="dialog-content"]')
    const tRect = trigger.getBoundingClientRect()
    const cRect = container?.getBoundingClientRect() ?? {
      left: 0,
      top: 0,
      width: window.innerWidth,
      height: window.innerHeight,
    }
    const panelHeight = 256
    const width = Math.max(tRect.width, 256)
    const spaceBelow = cRect.top + cRect.height - tRect.bottom
    const openAbove =
      spaceBelow < panelHeight && tRect.top - cRect.top > spaceBelow
    const top = openAbove
      ? Math.max(8, tRect.top - cRect.top - panelHeight - 4)
      : tRect.bottom - cRect.top + 4
    const left = Math.max(
      8,
      Math.min(tRect.right - cRect.left - width, cRect.width - width - 8)
    )
    setPos({ top, left, width })
  }

  useEffect(() => {
    if (!open) return
    updatePosition()
    inputRef.current?.focus()
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (
        !panelRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const choose = (studentId: string | null) => {
    onSelect(studentId)
    setOpen(false)
    setQuery('')
  }

  return (
    <div className='relative'>
      <Button
        ref={triggerRef}
        type='button'
        variant='outline'
        size='sm'
        role='combobox'
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (!open) setQuery('')
          setOpen((prev) => !prev)
        }}
        className='w-full justify-between font-normal'
      >
        <span className={cn('truncate', !selected && 'text-muted-foreground')}>
          {selected ? studentTriggerLabel(selected) : '未绑定'}
        </span>
        <ChevronsUpDown className='ms-1 size-3.5 shrink-0 opacity-50' />
      </Button>
      {open && (
        <div
          ref={panelRef}
          style={{ top: pos.top, left: pos.left, width: pos.width }}
          className='fixed z-50 overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md'
        >
          <div className='flex items-center gap-2 border-b px-2.5 py-1.5'>
            <Search className='size-3.5 shrink-0 text-muted-foreground' />
            <Input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder='搜索姓名、学号、化名…'
              className='h-7 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0'
            />
          </div>
          <div
            role='listbox'
            aria-label={`${ariaLabel}候选列表`}
            className='max-h-52 overflow-y-auto p-1'
          >
            {!normalizedQuery && (
              <button
                type='button'
                role='option'
                aria-selected={value === null}
                onClick={() => choose(null)}
                className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-accent hover:text-accent-foreground'
              >
                <Check
                  className={cn(
                    'size-4 shrink-0',
                    value === null ? 'opacity-100' : 'opacity-0'
                  )}
                />
                <span className='text-muted-foreground'>未绑定</span>
              </button>
            )}
            {filtered.map((s) => (
              <button
                key={s.id}
                type='button'
                role='option'
                aria-selected={value === s.id}
                onClick={() => choose(s.id)}
                className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-accent hover:text-accent-foreground'
              >
                <Check
                  className={cn(
                    'size-4 shrink-0',
                    value === s.id ? 'opacity-100' : 'opacity-0'
                  )}
                />
                <span className='truncate'>{studentOptionLabel(s)}</span>
              </button>
            ))}
            {filtered.length === 0 && (
              <p className='py-4 text-center text-xs text-muted-foreground'>
                没有找到匹配的学生
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
