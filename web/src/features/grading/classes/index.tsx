import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Camera, Loader2, Plus, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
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
import { PageLayout } from '@/components/layout/page-layout'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  type GradeId,
  type SubjectId,
  gradingApi,
  gradingKey,
} from '../api'
import { type ClassMode, rosterApi, rosterKey } from '../roster-api'

const MODE_OPTIONS: { value: ClassMode; label: string; hint: string }[] = [
  { value: 'name', label: '实名', hint: '常用模式，需先确认已获家长授权' },
  { value: 'alias', label: '化名', hint: '只记小名或代号，最省心' },
  { value: 'id', label: '学号', hint: '只记学号，不含姓名' },
]

export function Classes() {
  const user = useAuthStore((s) => s.auth.user)
  const classes = useQuery({
    queryKey: rosterKey('classes'),
    queryFn: rosterApi.listClasses,
  })
  const options = useQuery({
    queryKey: gradingKey('options'),
    queryFn: gradingApi.getOptions,
    staleTime: 5 * 60 * 1000,
  })
  const gradeList = options.data?.grades ?? FALLBACK_GRADES
  const subjectList = options.data?.subjects ?? FALLBACK_SUBJECTS

  return (
    <PageLayout
      title='班级与名单'
      description='导入一次名单，作业页就能绑到学生：缺交名单、按学生发回批注图、班级知识点地图和个人错题本都从这里开始。'
      actions={<NewClassDialog />}
    >
      {classes.error && (
        <p className='text-sm text-destructive'>
          无法连接服务：{classes.error.message}
        </p>
      )}
      {classes.isLoading && (
        <p className='flex items-center gap-2 text-sm text-muted-foreground'>
          <Loader2 className='size-4 animate-spin' /> 载入中…
        </p>
      )}
      {classes.data && classes.data.length === 0 && (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          还没有班级。点右上角「新建班级」，再把名单粘贴进去即可（每行一个：学号
          姓名）。
        </p>
      )}
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        {classes.data?.map((cls) => {
          const gradeLabel = cls.grade
            ? (gradeList.find((g) => g.id === cls.grade)?.label ?? cls.grade)
            : null
          const subjectLabel = cls.subject
            ? (subjectList.find((s) => s.id === cls.subject)?.label ??
              cls.subject)
            : null
          const gradeSubject = [gradeLabel, subjectLabel]
            .filter(Boolean)
            .join(' · ')

          return (
            <Card
              key={cls.id}
              className='flex flex-col justify-between gap-3 py-4 transition-colors hover:border-foreground/25'
            >
              <div className='space-y-2'>
                <CardHeader className='px-4'>
                  <CardTitle className='truncate text-base'>
                    <Link
                      to='/classes/$classId'
                      params={{ classId: cls.id }}
                      className='underline-offset-2 hover:underline'
                    >
                      {cls.name}
                    </Link>
                  </CardTitle>
                  <CardDescription>
                    {cls.created_at.slice(0, 10)}
                    {user?.role === 'school_admin' &&
                      !cls.can_edit &&
                      ` · ${cls.owner_name || '本校老师'}的班级 · 只读`}
                  </CardDescription>
                </CardHeader>
                <CardContent className='flex flex-wrap gap-2 px-4 text-xs'>
                  <Badge variant='secondary'>
                    {cls.student_count ?? 0} 名学生
                  </Badge>
                  <Badge variant='outline'>{cls.mode_label}名单</Badge>
                  {gradeSubject && (
                    <Badge variant='outline'>{gradeSubject}</Badge>
                  )}
                </CardContent>
              </div>
              <CardFooter className='flex items-center gap-2 border-t px-4 pt-3'>
                <Button size='sm' variant='outline' asChild>
                  <Link to='/grading' search={{ classId: cls.id }}>
                    <Upload className='size-3.5' /> 收作业
                  </Link>
                </Button>
                <Button size='sm' variant='outline' asChild>
                  <Link to='/grading/capture' search={{ classId: cls.id }}>
                    <Camera className='size-3.5' /> 连拍
                  </Link>
                </Button>
              </CardFooter>
            </Card>
          )
        })}
      </div>
    </PageLayout>
  )
}

function NewClassDialog() {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [grade, setGrade] = useState<GradeId | ''>('')
  const [subject, setSubject] = useState<SubjectId | ''>('')
  const [mode, setMode] = useState<ClassMode>('name')
  const [confirmed, setConfirmed] = useState(false)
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

  const create = useMutation({
    mutationFn: () =>
      rosterApi.createClass({
        name: name.trim(),
        grade: grade || null,
        subject: subject || null,
        mode,
        privacy_confirmed: mode === 'name' && confirmed,
      }),
    onSuccess: async (cls) => {
      toast.success(`已创建 ${cls.name}，下一步导入名单`)
      setOpen(false)
      setName('')
      setGrade('')
      setSubject('')
      setMode('name')
      setConfirmed(false)
      await queryClient.invalidateQueries({ queryKey: rosterKey('classes') })
    },
    onError: (e) => toast.error(e.message),
  })
  const ready = name.trim().length > 0 && (mode !== 'name' || confirmed)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> 新建班级
        </Button>
      </DialogTrigger>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>新建班级</DialogTitle>
          <DialogDescription>
            名单模式决定会保存哪些学生信息；之后导入名单时按这个模式解析。
          </DialogDescription>
        </DialogHeader>
        <form
          className='space-y-4'
          onSubmit={(e) => {
            e.preventDefault()
            if (ready) create.mutate()
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='class-name'>班级名称</Label>
            <Input
              id='class-name'
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder='例如：初二(1)班'
              maxLength={40}
            />
          </div>
          <div className='grid gap-3 sm:grid-cols-2'>
            <div className='space-y-2'>
              <Label htmlFor='class-grade'>年级（可选）</Label>
              <Select
                value={grade}
                onValueChange={(v) => setGrade(v as GradeId)}
              >
                <SelectTrigger id='class-grade' className='w-full'>
                  <SelectValue placeholder='选择年级' />
                </SelectTrigger>
                <SelectContent>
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
              <Label htmlFor='class-subject'>学科（可选）</Label>
              <Select
                value={subject}
                onValueChange={(v) => setSubject(v as SubjectId)}
              >
                <SelectTrigger id='class-subject' className='w-full'>
                  <SelectValue placeholder='选择学科' />
                </SelectTrigger>
                <SelectContent>
                  {subjectList.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className='space-y-2'>
            <Label>名单模式</Label>
            <RadioGroup
              value={mode}
              onValueChange={(v) => setMode(v as ClassMode)}
              aria-label='名单模式'
              className='gap-2'
            >
              {MODE_OPTIONS.map((option) => (
                <Label
                  key={option.value}
                  className='flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal'
                >
                  <RadioGroupItem value={option.value} className='mt-0.5' />
                  <span>
                    <span className='font-medium'>{option.label}</span>
                    <span className='block text-xs text-muted-foreground'>
                      {option.hint}
                    </span>
                  </span>
                </Label>
              ))}
            </RadioGroup>
          </div>
          {mode === 'name' && (
            <Label className='flex cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-normal dark:bg-amber-950/20'>
              <Checkbox
                checked={confirmed}
                onCheckedChange={(v) => setConfirmed(v === true)}
                aria-label='隐私授权确认'
                className='mt-0.5'
              />
              <span>
                我确认已获得学生及家长的授权，可以在校内批改中使用学生实名信息，并仅用于教学。
              </span>
            </Label>
          )}
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button type='submit' disabled={!ready || create.isPending}>
              {create.isPending && <Loader2 className='animate-spin' />}
              创建
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
