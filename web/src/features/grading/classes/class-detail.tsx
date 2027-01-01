import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  FileSpreadsheet,
  Loader2,
  Pencil,
  Search,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  UserPlus,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PageLayout } from '@/components/layout/page-layout'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  type GradeId,
  type SubjectId,
  gradingApi,
  gradingKey,
} from '../api'
import {
  type ClassMode,
  type GradebookStudent,
  percent,
  rosterApi,
  rosterKey,
  type RosterClass,
  type Student,
} from '../roster-api'

const ACCEPT = '.csv,.xlsx,.txt,text/csv,text/plain'
const NONE_VALUE = '__none__'

type GradebookFilter = 'all' | 'missing' | 'attention'

const isAttentionStudent = (s: GradebookStudent) =>
  s.missing_streak >= 2 ||
  (s.accuracy !== null && s.accuracy < 0.6) ||
  (s.delta !== null && s.delta < -0.1)

// 班级详情：作业台账、名单维护、知识点地图、历史作业
export function ClassDetail({ classId }: { classId: string }) {
  const queryClient = useQueryClient()
  const cls = useQuery({
    queryKey: rosterKey('class', classId),
    queryFn: () => rosterApi.getClass(classId),
  })
  const students = useQuery({
    queryKey: rosterKey('students', classId),
    queryFn: () => rosterApi.listStudents(classId),
  })
  const options = useQuery({
    queryKey: gradingKey('options'),
    queryFn: gradingApi.getOptions,
    staleTime: 5 * 60 * 1000,
  })
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [studentQuery, setStudentQuery] = useState('')

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: rosterKey('class', classId) }),
      queryClient.invalidateQueries({
        queryKey: rosterKey('students', classId),
      }),
      queryClient.invalidateQueries({
        queryKey: rosterKey('gradebook', classId),
      }),
      queryClient.invalidateQueries({ queryKey: rosterKey('classes') }),
    ])
  }

  const remove = useMutation({
    mutationFn: () => rosterApi.deleteClass(classId),
    onSuccess: async () => {
      toast.success('已删除班级，相关批次不再关联名单')
      await queryClient.invalidateQueries({ queryKey: rosterKey('classes') })
    },
    onError: (e) => toast.error(e.message),
  })

  const editable = cls.data?.can_edit !== false
  const gradeList = options.data?.grades ?? FALLBACK_GRADES
  const subjectList = options.data?.subjects ?? FALLBACK_SUBJECTS
  const gradeLabel = cls.data?.grade
    ? (gradeList.find((g) => g.id === cls.data?.grade)?.label ?? cls.data.grade)
    : null
  const subjectLabel = cls.data?.subject
    ? (subjectList.find((s) => s.id === cls.data?.subject)?.label ??
      cls.data.subject)
    : null
  const descriptionParts = cls.data
    ? [
        [gradeLabel, subjectLabel].filter(Boolean).join(' · '),
        `${cls.data.mode_label}名单`,
        `${students.data?.length ?? cls.data.student_count ?? 0} 名学生`,
      ].filter(Boolean)
    : []

  const filteredStudents = useMemo(() => {
    const list = students.data ?? []
    const q = studentQuery.trim().toLowerCase()
    if (!q) return list
    return list.filter((s) =>
      [s.display_name, s.name, s.student_no, s.alias, s.seat].some((field) =>
        (field || '').toLowerCase().includes(q)
      )
    )
  }, [students.data, studentQuery])

  return (
    <PageLayout
      title={cls.data?.name ?? '班级'}
      description={
        descriptionParts.length > 0 ? descriptionParts.join(' · ') : undefined
      }
      actions={
        <>
          <Button asChild>
            <Link to='/grading' search={{ classId }}>
              <Upload /> 收今天作业
            </Link>
          </Button>
          <Button variant='secondary' asChild>
            <Link to='/grading/capture' search={{ classId }}>
              <Camera /> 手机连拍
            </Link>
          </Button>
          {editable && cls.data && (
            <EditClassDialog cls={cls.data} onSaved={invalidateAll} />
          )}
          {editable && cls.data && (
            <ImportDialog
              classId={classId}
              mode={cls.data.mode}
              onImported={invalidateAll}
            />
          )}
          <Button variant='outline' asChild>
            <Link to='/classes'>
              <ArrowLeft /> 所有班级
            </Link>
          </Button>
          {editable && (
            <Button variant='outline' onClick={() => setDeleteOpen(true)}>
              <Trash2 /> 删除班级
            </Button>
          )}
        </>
      }
    >
      <Tabs defaultValue='gradebook'>
        <TabsList>
          <TabsTrigger value='gradebook'>作业台账</TabsTrigger>
          <TabsTrigger value='students'>名单</TabsTrigger>
          <TabsTrigger value='map'>知识点地图</TabsTrigger>
          <TabsTrigger value='batches'>历史作业</TabsTrigger>
        </TabsList>

        <TabsContent value='gradebook' className='mt-4'>
          <ClassGradebookView classId={classId} />
        </TabsContent>

        <TabsContent value='students' className='mt-4 space-y-3'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='relative w-full sm:max-w-xs'>
              <Search className='pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground' />
              <Input
                value={studentQuery}
                onChange={(e) => setStudentQuery(e.target.value)}
                placeholder='搜索姓名、学号、化名或座号…'
                aria-label='搜索学生'
                className='pl-8'
              />
            </div>
            {editable && cls.data && (
              <AddStudentDialog
                classId={classId}
                mode={cls.data.mode}
                onAdded={invalidateAll}
              />
            )}
          </div>

          {students.data && students.data.length === 0 && (
            <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
              还没有学生。点上方「新增学生」或右上角「导入名单」，粘贴或上传
              Excel/CSV 都可以。
            </p>
          )}
          {students.data &&
            students.data.length > 0 &&
            filteredStudents.length === 0 && (
              <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
                没有匹配“{studentQuery.trim()}”的学生。
              </p>
            )}
          {filteredStudents.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='w-14'>序号</TableHead>
                  <TableHead>显示为</TableHead>
                  <TableHead>姓名</TableHead>
                  <TableHead>学号</TableHead>
                  <TableHead>化名</TableHead>
                  <TableHead>座号</TableHead>
                  <TableHead className='text-end'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredStudents.map((student, index) => (
                  <StudentRow
                    key={student.id}
                    student={student}
                    index={index + 1}
                    disabled={!editable}
                    onChanged={invalidateAll}
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>

        <TabsContent value='map' className='mt-4'>
          <ClassMapView classId={classId} />
        </TabsContent>

        <TabsContent value='batches' className='mt-4 space-y-3'>
          <ClassBatches classId={classId} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title='删除这个班级？'
        desc='名单会被删除，已关联批次的页面绑定会解除；批改结果本身不受影响。'
        confirmText='删除'
        destructive
        isLoading={remove.isPending}
        handleConfirm={() => remove.mutate()}
      />
    </PageLayout>
  )
}

function ClassGradebookView({ classId }: { classId: string }) {
  const [filter, setFilter] = useState<GradebookFilter>('all')
  const gradebook = useQuery({
    queryKey: rosterKey('gradebook', classId),
    queryFn: () => rosterApi.classGradebook(classId),
  })

  const filteredStudents = useMemo(() => {
    const list = gradebook.data?.students ?? []
    if (filter === 'missing') return list.filter((s) => s.missing_total > 0)
    if (filter === 'attention') return list.filter(isAttentionStudent)
    return list
  }, [gradebook.data?.students, filter])

  if (gradebook.isLoading) {
    return (
      <p className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Loader2 className='size-4 animate-spin' /> 载入作业台账…
      </p>
    )
  }
  if (gradebook.error) {
    return (
      <p className='text-sm text-destructive'>{gradebook.error.message}</p>
    )
  }
  const data = gradebook.data!

  if (!data.students.length) {
    return (
      <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
        还没有学生名单。切到「名单」标签导入或新增学生后，这里会展示全班作业台账。
      </p>
    )
  }

  if (!data.batches.length) {
    return (
      <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
        还没有关联到本班级的作业。点右上角「收今天作业」或「手机连拍」收交后，这里会自动生成学生
        × 作业台账。
      </p>
    )
  }

  const scoredStudents = data.students.filter((s) => s.accuracy !== null)
  const avgAccuracy =
    scoredStudents.length > 0
      ? scoredStudents.reduce((sum, s) => sum + (s.accuracy ?? 0), 0) /
        scoredStudents.length
      : null
  const missingStreakCount = data.students.filter(
    (s) => s.missing_streak >= 2
  ).length
  const missingCount = data.students.filter((s) => s.missing_total > 0).length
  const attentionCount = data.students.filter(isAttentionStudent).length

  return (
    <div className='space-y-4'>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <div className='rounded-lg border p-4'>
          <div className='text-xs text-muted-foreground'>全班人数</div>
          <div className='text-2xl font-semibold tabular-nums'>
            {data.students.length}
          </div>
        </div>
        <div className='rounded-lg border p-4'>
          <div className='text-xs text-muted-foreground'>
            近 {data.batches.length} 次作业
          </div>
          <div className='text-2xl font-semibold tabular-nums'>
            {data.batches.length}
          </div>
        </div>
        <div className='rounded-lg border p-4'>
          <div className='text-xs text-muted-foreground'>平均正确率</div>
          <div className='text-2xl font-semibold tabular-nums'>
            {percent(avgAccuracy)}
          </div>
        </div>
        <div
          className={cn(
            'rounded-lg border p-4',
            missingStreakCount > 0 && 'border-destructive/40 bg-destructive/5'
          )}
        >
          <div className='text-xs text-muted-foreground'>连续缺交关注</div>
          <div
            className={cn(
              'text-2xl font-semibold tabular-nums',
              missingStreakCount > 0 && 'text-destructive'
            )}
          >
            {missingStreakCount} 人
          </div>
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div
          role='group'
          aria-label='作业台账筛选'
          className='flex flex-wrap items-center gap-2'
        >
          <Button
            size='sm'
            variant={filter === 'all' ? 'default' : 'outline'}
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            全部学生 ({data.students.length})
          </Button>
          <Button
            size='sm'
            variant={filter === 'missing' ? 'default' : 'outline'}
            aria-pressed={filter === 'missing'}
            onClick={() => setFilter('missing')}
          >
            有缺交 ({missingCount})
          </Button>
          <Button
            size='sm'
            variant={filter === 'attention' ? 'default' : 'outline'}
            aria-pressed={filter === 'attention'}
            onClick={() => setFilter('attention')}
          >
            重点关注 ({attentionCount})
          </Button>
        </div>
        <p className='text-xs text-muted-foreground'>
          重点关注：连续缺交 ≥ 2 次、正确率 &lt; 60% 或退步超过 10%
        </p>
      </div>

      {filteredStudents.length === 0 ? (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          当前筛选条件下没有学生。
        </p>
      ) : (
        <div className='rounded-lg border'>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className='sticky left-0 z-20 min-w-[180px] border-r bg-background'>
                  学生
                </TableHead>
                <TableHead className='min-w-[120px] text-center'>
                  正确率 / 趋势
                </TableHead>
                {data.batches.map((batch) => (
                  <TableHead
                    key={batch.id}
                    className='min-w-[112px] text-center'
                  >
                    <div className='flex flex-col items-center gap-0.5 py-1'>
                      <Link
                        to='/grading/$batchId'
                        params={{ batchId: batch.id }}
                        title={batch.title}
                        className='max-w-[120px] truncate font-medium underline-offset-2 hover:underline'
                      >
                        {batch.title}
                      </Link>
                      <span className='text-[11px] font-normal text-muted-foreground tabular-nums'>
                        {(batch.created_at || '').slice(5, 10)} ·{' '}
                        {batch.submitted_count}/
                        {batch.submitted_count + batch.missing_count}
                      </span>
                    </div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredStudents.map((student) => (
                <TableRow key={student.id} className='group'>
                  <TableCell className='sticky left-0 z-10 border-r bg-background group-hover:bg-muted/50'>
                    <div className='flex flex-col gap-1'>
                      <div className='flex flex-wrap items-center gap-1.5'>
                        <Link
                          to='/classes/students/$studentId'
                          params={{ studentId: student.id }}
                          className='font-medium underline-offset-2 hover:underline'
                        >
                          {student.display_name}
                        </Link>
                        {student.student_no && (
                          <span className='text-xs text-muted-foreground tabular-nums'>
                            {student.student_no}
                          </span>
                        )}
                      </div>
                      <div className='flex flex-wrap items-center gap-1'>
                        {student.missing_streak >= 2 && (
                          <Badge
                            variant='destructive'
                            className='h-5 gap-1 px-1.5 text-[11px]'
                          >
                            <AlertTriangle className='size-3' />
                            连缺 {student.missing_streak} 次
                          </Badge>
                        )}
                        {student.missing_total > 0 &&
                          student.missing_streak < 2 && (
                            <span className='text-[11px] text-muted-foreground'>
                              缺交 {student.missing_total} 次
                            </span>
                          )}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className='text-center tabular-nums'>
                    <div className='flex flex-col items-center gap-0.5'>
                      <span
                        className={cn(
                          'font-medium',
                          student.accuracy !== null &&
                            student.accuracy < 0.6 &&
                            'text-destructive'
                        )}
                      >
                        {percent(student.accuracy)}
                      </span>
                      <DeltaBadge delta={student.delta} />
                    </div>
                  </TableCell>
                  {data.batches.map((batch) => {
                    const cell = student.cells[batch.id]
                    if (!cell || cell.status === 'missing') {
                      return (
                        <TableCell key={batch.id} className='text-center'>
                          <span className='inline-flex items-center rounded border border-destructive/40 bg-muted/70 px-2 py-0.5 text-xs font-medium text-destructive'>
                            缺交
                          </span>
                        </TableCell>
                      )
                    }
                    const firstPageId = cell.page_ids[0]
                    const acc = cell.accuracy
                    const tone =
                      acc === null
                        ? 'border-border bg-secondary/50 text-foreground'
                        : acc >= 0.8
                          ? 'border-emerald-300/70 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : acc < 0.6
                            ? 'border-destructive/40 bg-destructive/10 text-destructive'
                            : 'border-amber-300/70 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                    return (
                      <TableCell key={batch.id} className='text-center'>
                        <Link
                          to='/grading/$batchId'
                          params={{ batchId: batch.id }}
                          search={firstPageId ? { page: firstPageId } : {}}
                          className={cn(
                            'inline-flex items-center justify-center rounded border px-2 py-0.5 text-xs font-medium tabular-nums transition-opacity hover:opacity-80',
                            tone
                          )}
                        >
                          {acc !== null ? percent(acc) : '已交'}
                        </Link>
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <p className='text-xs text-muted-foreground'>{data.scope}</p>
    </div>
  )
}

function DeltaBadge({ delta }: { delta: number | null }) {
  if (delta === null) return null
  const pct = (Math.abs(delta) * 100).toFixed(1)
  if (delta > 0.0005) {
    return (
      <span className='inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400'>
        <TrendingUp className='size-3' />+{pct}%
      </span>
    )
  }
  if (delta < -0.0005) {
    return (
      <span
        className={cn(
          'inline-flex items-center gap-0.5 text-[11px] font-medium',
          delta < -0.1
            ? 'text-destructive'
            : 'text-amber-700 dark:text-amber-400'
        )}
      >
        <TrendingDown className='size-3' />-{pct}%
      </span>
    )
  }
  return <span className='text-[11px] text-muted-foreground'>持平</span>
}

function EditClassDialog({
  cls,
  onSaved,
}: {
  cls: RosterClass
  onSaved: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(cls.name)
  const [grade, setGrade] = useState<string>(cls.grade ?? '')
  const [subject, setSubject] = useState<string>(cls.subject ?? '')

  const options = useQuery({
    queryKey: gradingKey('options'),
    queryFn: gradingApi.getOptions,
    staleTime: 5 * 60 * 1000,
  })
  const gradeList = options.data?.grades ?? FALLBACK_GRADES
  const subjectList = options.data?.subjects ?? FALLBACK_SUBJECTS
  const gradeGroups = (['middle', 'primary_high', 'primary_low'] as const)
    .map((stage) => ({
      stage,
      label: gradeList.find((g) => g.stage === stage)?.stage_label ?? stage,
      items: gradeList.filter((g) => g.stage === stage),
    }))
    .filter((group) => group.items.length > 0)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setName(cls.name)
      setGrade(cls.grade ?? '')
      setSubject(cls.subject ?? '')
    }
  }

  const update = useMutation({
    mutationFn: () =>
      rosterApi.updateClass(cls.id, {
        name: name.trim(),
        grade: grade || null,
        subject: subject || null,
      }),
    onSuccess: async () => {
      toast.success('已更新班级信息')
      setOpen(false)
      await onSaved()
    },
    onError: (e) => toast.error(e.message),
  })

  const ready = name.trim().length > 0

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant='outline'>
          <Pencil /> 编辑班级
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>编辑班级</DialogTitle>
          <DialogDescription>修改班级名称、年级或学科信息。</DialogDescription>
        </DialogHeader>
        <form
          className='space-y-4'
          onSubmit={(e) => {
            e.preventDefault()
            if (ready) update.mutate()
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='edit-class-name'>班级名称</Label>
            <Input
              id='edit-class-name'
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder='例如：初二(1)班'
              maxLength={40}
            />
          </div>
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='space-y-2'>
              <Label htmlFor='edit-class-grade'>年级</Label>
              <Select
                value={grade || NONE_VALUE}
                onValueChange={(v) =>
                  setGrade(v === NONE_VALUE ? '' : (v as GradeId))
                }
              >
                <SelectTrigger id='edit-class-grade' className='w-full'>
                  <SelectValue placeholder='选择年级' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>未设置</SelectItem>
                  {gradeGroups.map((group) => (
                    <SelectGroup key={group.stage}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.items.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='space-y-2'>
              <Label htmlFor='edit-class-subject'>学科</Label>
              <Select
                value={subject || NONE_VALUE}
                onValueChange={(v) =>
                  setSubject(v === NONE_VALUE ? '' : (v as SubjectId))
                }
              >
                <SelectTrigger id='edit-class-subject' className='w-full'>
                  <SelectValue placeholder='选择学科' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>未设置</SelectItem>
                  {subjectList.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button type='submit' disabled={!ready || update.isPending}>
              {update.isPending && <Loader2 className='animate-spin' />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AddStudentDialog({
  classId,
  mode,
  onAdded,
}: {
  classId: string
  mode: ClassMode
  onAdded: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [studentNo, setStudentNo] = useState('')
  const [alias, setAlias] = useState('')
  const [seat, setSeat] = useState('')

  const add = useMutation({
    mutationFn: () =>
      rosterApi.replaceStudents(
        classId,
        [
          {
            name: name.trim(),
            student_no: studentNo.trim(),
            alias: alias.trim(),
            seat: seat.trim(),
          },
        ],
        true
      ),
    onSuccess: async (result) => {
      if (result.added.length === 0) {
        toast.warning('未添加：该学生可能已在名单中或缺少必填项')
        return
      }
      toast.success('已添加学生')
      setOpen(false)
      setName('')
      setStudentNo('')
      setAlias('')
      setSeat('')
      await onAdded()
    },
    onError: (e) => toast.error(e.message),
  })

  const ready =
    mode === 'id'
      ? studentNo.trim().length > 0
      : mode === 'alias'
        ? alias.trim().length > 0 || name.trim().length > 0
        : name.trim().length > 0

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size='sm' variant='outline'>
          <UserPlus /> 新增学生
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>新增学生</DialogTitle>
          <DialogDescription>
            单个添加转学生或补录学生到当前班级名单。
          </DialogDescription>
        </DialogHeader>
        <form
          className='space-y-3'
          onSubmit={(e) => {
            e.preventDefault()
            if (ready) add.mutate()
          }}
        >
          {mode !== 'id' && (
            <div className='space-y-1.5'>
              <Label htmlFor='add-student-name'>
                姓名{mode === 'name' ? '（必填）' : '（可选）'}
              </Label>
              <Input
                id='add-student-name'
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder='例如：张小明'
                maxLength={40}
              />
            </div>
          )}
          <div className='space-y-1.5'>
            <Label htmlFor='add-student-no'>
              学号{mode === 'id' ? '（必填）' : '（可选）'}
            </Label>
            <Input
              id='add-student-no'
              value={studentNo}
              onChange={(e) => setStudentNo(e.target.value)}
              placeholder='例如：202601'
              maxLength={20}
            />
          </div>
          {mode === 'alias' && (
            <div className='space-y-1.5'>
              <Label htmlFor='add-student-alias'>化名（必填）</Label>
              <Input
                id='add-student-alias'
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder='例如：小明'
                maxLength={40}
              />
            </div>
          )}
          {mode !== 'id' && (
            <div className='space-y-1.5'>
              <Label htmlFor='add-student-seat'>座号（可选）</Label>
              <Input
                id='add-student-seat'
                value={seat}
                onChange={(e) => setSeat(e.target.value)}
                placeholder='例如：3组2号'
                maxLength={10}
              />
            </div>
          )}
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button type='submit' disabled={!ready || add.isPending}>
              {add.isPending && <Loader2 className='animate-spin' />}
              添加
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EditStudentDialog({
  student,
  onSaved,
}: {
  student: Student
  onSaved: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(student.name)
  const [studentNo, setStudentNo] = useState(student.student_no)
  const [alias, setAlias] = useState(student.alias)
  const [seat, setSeat] = useState(student.seat)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setName(student.name)
      setStudentNo(student.student_no)
      setAlias(student.alias)
      setSeat(student.seat)
    }
  }

  const update = useMutation({
    mutationFn: () =>
      rosterApi.updateStudent(student.id, {
        name: name.trim(),
        student_no: studentNo.trim(),
        alias: alias.trim(),
        seat: seat.trim(),
      }),
    onSuccess: async () => {
      toast.success('已更新学生信息')
      setOpen(false)
      await onSaved()
    },
    onError: (e) => toast.error(e.message),
  })

  const ready =
    name.trim().length > 0 ||
    studentNo.trim().length > 0 ||
    alias.trim().length > 0

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant='ghost' size='sm'>
          编辑
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>编辑学生</DialogTitle>
          <DialogDescription>
            修改 {student.display_name} 的姓名、学号、化名或座号。
          </DialogDescription>
        </DialogHeader>
        <form
          className='space-y-3'
          onSubmit={(e) => {
            e.preventDefault()
            if (ready) update.mutate()
          }}
        >
          <div className='space-y-1.5'>
            <Label htmlFor={`edit-student-name-${student.id}`}>姓名</Label>
            <Input
              id={`edit-student-name-${student.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
            />
          </div>
          <div className='space-y-1.5'>
            <Label htmlFor={`edit-student-no-${student.id}`}>学号</Label>
            <Input
              id={`edit-student-no-${student.id}`}
              value={studentNo}
              onChange={(e) => setStudentNo(e.target.value)}
              maxLength={20}
            />
          </div>
          <div className='space-y-1.5'>
            <Label htmlFor={`edit-student-alias-${student.id}`}>化名</Label>
            <Input
              id={`edit-student-alias-${student.id}`}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              maxLength={40}
            />
          </div>
          <div className='space-y-1.5'>
            <Label htmlFor={`edit-student-seat-${student.id}`}>座号</Label>
            <Input
              id={`edit-student-seat-${student.id}`}
              value={seat}
              onChange={(e) => setSeat(e.target.value)}
              maxLength={10}
            />
          </div>
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button type='submit' disabled={!ready || update.isPending}>
              {update.isPending && <Loader2 className='animate-spin' />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function StudentRow({
  student,
  index,
  disabled,
  onChanged,
}: {
  student: Student
  index: number
  disabled: boolean
  onChanged: () => Promise<void>
}) {
  const toggle = useMutation({
    mutationFn: () =>
      rosterApi.updateStudent(student.id, { active: !student.active }),
    onSuccess: async () => {
      toast.success(
        student.active
          ? `已停用 ${student.display_name}`
          : `已恢复 ${student.display_name}`
      )
      await onChanged()
    },
    onError: (e) => toast.error(e.message),
  })
  return (
    <TableRow className={!student.active ? 'opacity-60' : undefined}>
      <TableCell className='text-muted-foreground'>{index}</TableCell>
      <TableCell className='font-medium'>{student.display_name}</TableCell>
      <TableCell>{student.name || '—'}</TableCell>
      <TableCell>{student.student_no || '—'}</TableCell>
      <TableCell>{student.alias || '—'}</TableCell>
      <TableCell>{student.seat || '—'}</TableCell>
      <TableCell className='space-x-1 text-end'>
        <Button variant='outline' size='sm' asChild>
          <Link
            to='/classes/students/$studentId'
            params={{ studentId: student.id }}
          >
            学情档案
          </Link>
        </Button>
        {!disabled && (
          <>
            <EditStudentDialog student={student} onSaved={onChanged} />
            <Button
              variant='ghost'
              size='sm'
              onClick={() => toggle.mutate()}
              disabled={toggle.isPending}
            >
              {student.active ? '停用' : '恢复'}
            </Button>
          </>
        )}
      </TableCell>
    </TableRow>
  )
}

function ImportDialog({
  classId,
  mode,
  onImported,
}: {
  classId: string
  mode: string
  onImported: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState<'paste' | 'file'>('paste')
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [append, setAppend] = useState(true)
  const importStudents = useMutation({
    mutationFn: () =>
      rosterApi.importStudents(classId, {
        text: source === 'paste' ? text : undefined,
        file: source === 'file' ? (file ?? undefined) : undefined,
        append,
      }),
    onSuccess: async (result) => {
      const added = result.added.length
      const skipped = result.skipped.length
      toast.success(
        `已导入 ${added} 名学生${skipped ? `，跳过 ${skipped} 行（重复或缺学号）` : ''}，现在共 ${result.students.length} 人`
      )
      setOpen(false)
      setText('')
      setFile(null)
      await onImported()
    },
    onError: (e) => toast.error(e.message),
  })
  const ready = source === 'paste' ? text.trim().length > 0 : file !== null

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant='outline'>
          <Upload /> 导入名单
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>导入名单</DialogTitle>
          <DialogDescription>
            每行一个学生，用空格、逗号或制表符分开：像学号的记为学号，其余第一个是姓名
            {mode === 'alias' ? '（化名模式下记为化名）' : ''}
            ，第二个是座号；带表头也行。
          </DialogDescription>
        </DialogHeader>
        <div className='space-y-4'>
          <RadioGroup
            value={source}
            onValueChange={(v) => setSource(v as 'paste' | 'file')}
            aria-label='名单来源'
            className='grid-cols-2 gap-2'
          >
            {[
              { value: 'paste', label: '直接粘贴', icon: null },
              {
                value: 'file',
                label: '上传 Excel / CSV',
                icon: <FileSpreadsheet className='size-4' />,
              },
            ].map((option) => (
              <Label
                key={option.value}
                className='flex cursor-pointer items-center gap-2 rounded-lg border p-3 text-sm font-normal'
              >
                <RadioGroupItem value={option.value} />
                {option.icon}
                {option.label}
              </Label>
            ))}
          </RadioGroup>
          {source === 'paste' ? (
            <Textarea
              aria-label='名单文本'
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={8}
              placeholder={'学号 姓名\n01 张三\n02 李四 3组\n王五'}
            />
          ) : (
            <Input
              aria-label='名单文件'
              type='file'
              accept={ACCEPT}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          )}
          <RadioGroup
            value={append ? 'append' : 'replace'}
            onValueChange={(v) => setAppend(v === 'append')}
            aria-label='导入方式'
            className='flex-row gap-4'
          >
            <Label className='flex cursor-pointer items-center gap-2 text-sm font-normal'>
              <RadioGroupItem value='append' /> 追加到现有名单
            </Label>
            <Label className='flex cursor-pointer items-center gap-2 text-sm font-normal'>
              <RadioGroupItem value='replace' /> 覆盖整份名单
            </Label>
          </RadioGroup>
          <DialogFooter>
            <Button
              variant='outline'
              type='button'
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button
              type='button'
              disabled={!ready || importStudents.isPending}
              onClick={() => importStudents.mutate()}
            >
              {importStudents.isPending ? (
                <Loader2 className='animate-spin' />
              ) : (
                <Upload />
              )}
              导入
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ClassMapView({ classId }: { classId: string }) {
  const map = useQuery({
    queryKey: rosterKey('map', classId),
    queryFn: () => rosterApi.classMap(classId),
  })
  if (map.isLoading) {
    return (
      <p className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Loader2 className='size-4 animate-spin' /> 统计中…
      </p>
    )
  }
  if (map.error)
    return <p className='text-sm text-destructive'>{map.error.message}</p>
  const data = map.data!
  if (!data.batches.length) {
    return (
      <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
        还没有绑定学生的已批改作业。在批次页打开「名单与进度」选班级并绑定页面后，这里会汇总全班每个知识点的正确率。
      </p>
    )
  }
  const answers = data.batches.reduce((sum, b) => sum + b.answers, 0)
  const correct = data.batches.reduce((sum, b) => sum + b.correct, 0)
  return (
    <div className='space-y-4'>
      <div className='grid gap-3 sm:grid-cols-3'>
        {[
          { label: '作业次数', value: data.batches.length },
          { label: '参与学生', value: data.students.length },
          {
            label: '班级整体正确率',
            value: percent(answers ? correct / answers : null),
          },
        ].map((card) => (
          <div key={card.label} className='rounded-lg border p-4'>
            <div className='text-xs text-muted-foreground'>{card.label}</div>
            <div className='text-2xl font-semibold'>{card.value}</div>
          </div>
        ))}
      </div>
      <p className='text-xs text-muted-foreground'>{data.scope}</p>

      <section className='space-y-2'>
        <h2 className='font-semibold'>知识点地图（按错题数排序）</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>知识点</TableHead>
              <TableHead className='w-24'>作答</TableHead>
              <TableHead className='w-24'>正确率</TableHead>
              <TableHead>最容易错的学生</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.points.map((point) => (
              <TableRow key={point.label}>
                <TableCell className='font-medium'>{point.label}</TableCell>
                <TableCell>{point.total}</TableCell>
                <TableCell>{percent(point.accuracy)}</TableCell>
                <TableCell className='flex flex-wrap gap-1'>
                  {point.struggling?.length ? (
                    point.struggling.map((s) => (
                      <Badge
                        key={s.student_id}
                        variant={
                          s.wrong / Math.max(1, s.total) >= 0.5
                            ? 'destructive'
                            : 'secondary'
                        }
                      >
                        {s.display_name} 错 {s.wrong}/{s.total}
                      </Badge>
                    ))
                  ) : (
                    <span className='text-xs text-muted-foreground'>—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {data.points.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={4}
                  className='text-center text-muted-foreground'
                >
                  这几次作业的题目没有知识点标签
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </section>

      <section className='space-y-2'>
        <h2 className='font-semibold'>学生掌握情况（正确率由低到高）</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>学生</TableHead>
              <TableHead className='w-24'>作答</TableHead>
              <TableHead className='w-24'>正确率</TableHead>
              <TableHead>薄弱知识点</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.students.map((s) => (
              <TableRow key={s.id}>
                <TableCell className='font-medium'>
                  <Link
                    className='underline-offset-2 hover:underline'
                    to='/classes/students/$studentId'
                    params={{ studentId: s.id }}
                  >
                    {s.display_name}
                  </Link>
                </TableCell>
                <TableCell>{s.total}</TableCell>
                <TableCell>{percent(s.accuracy)}</TableCell>
                <TableCell className='flex flex-wrap gap-1'>
                  {s.weak_points.length ? (
                    s.weak_points.map((label) => (
                      <Badge key={label} variant='outline'>
                        {label}
                      </Badge>
                    ))
                  ) : (
                    <span className='text-xs text-muted-foreground'>暂无</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  )
}

function ClassBatches({ classId }: { classId: string }) {
  const batches = useQuery({
    queryKey: rosterKey('batches', classId),
    queryFn: () => rosterApi.classBatches(classId),
  })
  if (batches.isLoading) {
    return (
      <p className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Loader2 className='size-4 animate-spin' /> 载入中…
      </p>
    )
  }
  if (!batches.data?.length) {
    return (
      <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
        还没有关联到这个班级的历史作业。点右上角「收今天作业」或「手机连拍」即可开始。
      </p>
    )
  }
  return (
    <ul className='divide-y rounded-lg border'>
      {batches.data.map((b) => (
        <li
          key={b.id}
          className='flex items-center justify-between gap-3 px-4 py-3 text-sm'
        >
          <Link
            className='font-medium underline-offset-2 hover:underline'
            to='/grading/$batchId'
            params={{ batchId: b.id }}
          >
            {b.title}
          </Link>
          <span className='text-muted-foreground'>
            {(b.created_at || '').replace('T', ' ')}
          </span>
        </li>
      ))}
    </ul>
  )
}
