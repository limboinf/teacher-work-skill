import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeft,
  FileSpreadsheet,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react'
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
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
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
import { percent, rosterApi, rosterKey, type Student } from '../roster-api'

const ACCEPT = '.csv,.xlsx,.txt,text/csv,text/plain'

// 班级详情：名单维护、知识点地图、关联批次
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
  const [deleteOpen, setDeleteOpen] = useState(false)
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: rosterKey('class', classId) })

  const remove = useMutation({
    mutationFn: () => rosterApi.deleteClass(classId),
    onSuccess: async () => {
      toast.success('已删除班级，相关批次不再关联名单')
      await queryClient.invalidateQueries({ queryKey: rosterKey('classes') })
    },
    onError: (e) => toast.error(e.message),
  })

  const editable = cls.data?.can_edit !== false

  return (
    <PageLayout
      title={cls.data?.name ?? '班级'}
      description={
        cls.data
          ? `${cls.data.mode_label}名单 · ${students.data?.length ?? 0} 名学生${
              cls.data.grade ? ` · ${cls.data.grade}` : ''
            }`
          : undefined
      }
      actions={
        <>
          <Button variant='outline' asChild>
            <Link to='/classes'>
              <ArrowLeft /> 所有班级
            </Link>
          </Button>
          {editable && cls.data && (
            <ImportDialog classId={classId} mode={cls.data.mode} />
          )}
          {editable && (
            <Button variant='outline' onClick={() => setDeleteOpen(true)}>
              <Trash2 /> 删除班级
            </Button>
          )}
        </>
      }
    >
      <Tabs defaultValue='students'>
        <TabsList>
          <TabsTrigger value='students'>名单</TabsTrigger>
          <TabsTrigger value='map'>知识点地图</TabsTrigger>
          <TabsTrigger value='batches'>关联批次</TabsTrigger>
        </TabsList>
        <TabsContent value='students' className='mt-4 space-y-3'>
          {students.data && students.data.length === 0 && (
            <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
              还没有学生。点右上角「导入名单」，粘贴或上传 Excel/CSV 都可以。
            </p>
          )}
          {students.data && students.data.length > 0 && (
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
                {students.data.map((student, index) => (
                  <StudentRow
                    key={student.id}
                    student={student}
                    index={index + 1}
                    disabled={!editable}
                    onChanged={invalidate}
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
      <TableCell className='space-y-1 text-end'>
        <Button variant='outline' size='sm' asChild>
          <Link
            to='/classes/students/$studentId'
            params={{ studentId: student.id }}
          >
            学情档案
          </Link>
        </Button>
        {!disabled && (
          <Button
            variant='ghost'
            size='sm'
            onClick={() => toggle.mutate()}
            disabled={toggle.isPending}
          >
            {student.active ? '停用' : '恢复'}
          </Button>
        )}
      </TableCell>
    </TableRow>
  )
}

function ImportDialog({ classId, mode }: { classId: string; mode: string }) {
  const queryClient = useQueryClient()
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
      await queryClient.invalidateQueries({
        queryKey: rosterKey('students', classId),
      })
      await queryClient.invalidateQueries({ queryKey: rosterKey('classes') })
    },
    onError: (e) => toast.error(e.message),
  })
  const ready = source === 'paste' ? text.trim().length > 0 : file !== null

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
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
        还没有关联到这个班级的批次。在批次页点「名单与进度」选择本班级即可。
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
