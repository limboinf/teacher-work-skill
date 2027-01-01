import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  Camera,
  FileText,
  ImagePlus,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { identityKey, useAuthStore } from '@/stores/auth-store'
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { PageLayout } from '@/components/layout/page-layout'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  FALLBACK_TASK_TYPES,
  type GradeId,
  type SubjectId,
  type TaskTypeId,
  batchProfileLabel,
  canEditBatch,
  gradingApi,
  gradingKey,
  isUploadAccepted,
  UNSUPPORTED_HINT,
  UPLOAD_ACCEPT,
} from './api'
import {
  describeIssues,
  inspectImageFile,
  type QualityIssue,
} from './photo-quality'

const ALL_VALUE = '__all__'

type SavedPref = {
  subject?: SubjectId
  grade?: GradeId
  taskType?: TaskTypeId
}

type UploadItem = { id: string; file: File; issues: QualityIssue[] }

const prefStorageKey = (idKey: string) => `grading-profile-pref:${idKey}`

function readSavedPref(idKey: string): SavedPref {
  try {
    const raw = localStorage.getItem(prefStorageKey(idKey))
    if (!raw) return {}
    return JSON.parse(raw) as SavedPref
  } catch {
    return {}
  }
}

function writeSavedPref(idKey: string, pref: SavedPref) {
  try {
    localStorage.setItem(prefStorageKey(idKey), JSON.stringify(pref))
  } catch {
    /* 浏览器禁用存储时静默降级 */
  }
}

export function Grading({ initialClassId }: { initialClassId?: string } = {}) {
  void initialClassId
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.auth.user)
  const idKey = identityKey(user)
  const [savedPref] = useState<SavedPref>(() => readSavedPref(idKey))

  const [items, setItems] = useState<UploadItem[]>([])
  const files = items.map((item) => item.file)
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState<SubjectId | ''>(
    savedPref.subject ?? ''
  )
  const [grade, setGrade] = useState<GradeId | ''>(savedPref.grade ?? '')
  const [taskType, setTaskType] = useState<TaskTypeId>(
    savedPref.taskType ?? 'general'
  )
  const [stepOverride, setStepOverride] = useState<boolean | null>(null)
  const [essayFullScore, setEssayFullScore] = useState('')
  const [dragging, setDragging] = useState(false)

  const [filterSubject, setFilterSubject] = useState<string>('')
  const [filterGrade, setFilterGrade] = useState<string>('')

  const optionsQuery = useQuery({
    queryKey: gradingKey('options'),
    queryFn: gradingApi.getOptions,
    staleTime: 5 * 60 * 1000,
  })

  const subjects = optionsQuery.data?.subjects ?? FALLBACK_SUBJECTS
  const grades = optionsQuery.data?.grades ?? FALLBACK_GRADES
  const taskTypes = optionsQuery.data?.task_types ?? FALLBACK_TASK_TYPES
  const profiles = optionsQuery.data?.profiles ?? {}

  const effectiveTaskType: TaskTypeId =
    subject === 'math' && taskType === 'essay' ? 'general' : taskType

  const profileKey =
    subject && grade ? `${subject}:${grade}:${effectiveTaskType}` : ''
  const activeProfile = profileKey ? profiles[profileKey] : undefined

  const defaultStep =
    activeProfile?.default_step_correction ??
    (subject === 'math' && grade !== '' && !['g1', 'g2', 'g3'].includes(grade))
  const stepCorrection = stepOverride ?? defaultStep

  const gradeGroups = useMemo(() => {
    const order = ['primary_low', 'primary_high', 'middle'] as const
    return order
      .map((stage) => ({
        stage,
        label: grades.find((g) => g.stage === stage)?.stage_label ?? stage,
        items: grades.filter((g) => g.stage === stage),
      }))
      .filter((group) => group.items.length > 0)
  }, [grades])

  const batches = useQuery({
    queryKey: gradingKey('batches', filterSubject, filterGrade),
    queryFn: () =>
      gradingApi.listBatches({
        subject: filterSubject || undefined,
        grade: filterGrade || undefined,
      }),
  })

  const create = useMutation({
    mutationFn: () => {
      if (!subject || !grade) {
        throw new Error('请先选择学科和年级')
      }
      return gradingApi.createBatch({
        files,
        title,
        subject,
        grade,
        taskType: effectiveTaskType,
        stepCorrection:
          effectiveTaskType === 'general' ? stepCorrection : undefined,
        essayFullScore:
          effectiveTaskType === 'essay' &&
          !levelsOnly &&
          Number(essayFullScore) > 0
            ? Math.round(Number(essayFullScore))
            : undefined,
      })
    },
    onSuccess: ({ id }) => {
      if (subject && grade) {
        writeSavedPref(idKey, {
          subject,
          grade,
          taskType: effectiveTaskType,
        })
      }
      navigate({ to: '/grading/$batchId', params: { batchId: id } })
    },
    onError: (e) => toast.error(e.message),
  })

  // 图片先做质量检查（模糊/过暗/倾斜/缺角）；PDF 不检查，由服务端拆页
  const addFiles = async (list: FileList | null) => {
    const accepted = [...(list ?? [])].filter(isUploadAccepted)
    if (list && accepted.length < list.length) toast.warning(UNSUPPORTED_HINT)
    const checked: UploadItem[] = []
    for (const file of accepted) {
      const report =
        file.type === 'application/pdf' ? null : await inspectImageFile(file)
      checked.push({
        id: crypto.randomUUID(),
        file,
        issues: report?.issues ?? [],
      })
    }
    if (!checked.length) return
    setItems((prev) =>
      [...prev, ...checked].sort((a, b) =>
        a.file.name.localeCompare(b.file.name, 'zh')
      )
    )
    const flagged = checked.filter((item) => item.issues.length)
    if (flagged.length)
      toast.warning(
        `${flagged.length} 张照片质量欠佳（${describeIssues(flagged[0].issues)}），缩略图上已标出，建议重拍`
      )
  }

  const handleSubjectChange = (next: SubjectId) => {
    setSubject(next)
    setStepOverride(null)
    if (next === 'math' && taskType === 'essay') {
      setTaskType('general')
    }
  }

  const handleGradeChange = (next: GradeId) => {
    setGrade(next)
    setStepOverride(null)
  }

  const handleTaskTypeChange = (next: TaskTypeId) => {
    setTaskType(next)
    setStepOverride(null)
  }

  const selectedSubjectLabel = subjects.find((s) => s.id === subject)?.label
  const selectedGradeLabel = grades.find((g) => g.id === grade)?.label
  const readyToSubmit = files.length > 0 && !!subject && !!grade
  // 语文一二年级看图写话只评等级，不打分
  const levelsOnly = subject === 'chinese' && (grade === 'g1' || grade === 'g2')

  return (
    <PageLayout
      title='作业批改'
      description={
        user?.role === 'school_admin'
          ? '按学科与年级上传批改自己的作业，也可只读查看本校其他老师的作业。'
          : '先选定小学/初中与语数英学科，AI 将匹配对应策略批改，随后在卷面上画笔复核。'
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>新建批改</CardTitle>
          <CardDescription>
            专注小学 1–6 年级与初中 7–9 年级（语文 / 数学 /
            英语），按学科与年级自动启用针对性批改策略
          </CardDescription>
        </CardHeader>
        <CardContent className='space-y-5'>
          <div className='grid gap-4 md:grid-cols-3'>
            <div className='space-y-2'>
              <Label>
                学科 <span className='text-destructive'>*</span>
              </Label>
              <div
                role='radiogroup'
                aria-label='选择学科'
                className='grid grid-cols-3 gap-2'
              >
                {subjects.map((item) => {
                  const active = subject === item.id
                  return (
                    <Button
                      key={item.id}
                      type='button'
                      size='sm'
                      variant={active ? 'default' : 'outline'}
                      aria-pressed={active}
                      onClick={() => handleSubjectChange(item.id)}
                    >
                      {item.label}
                    </Button>
                  )
                })}
              </div>
            </div>

            <div className='space-y-2'>
              <Label htmlFor='batch-grade'>
                年级 <span className='text-destructive'>*</span>
              </Label>
              <Select
                value={grade || undefined}
                onValueChange={(v) => handleGradeChange(v as GradeId)}
              >
                <SelectTrigger id='batch-grade' className='w-full'>
                  <SelectValue placeholder='请选择小学或初中年级' />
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
              <Label>作业类型</Label>
              <div
                role='radiogroup'
                aria-label='选择作业类型'
                className='grid grid-cols-2 gap-2'
              >
                {taskTypes.map((item) => {
                  const supported = !subject || item.subjects.includes(subject)
                  const active = effectiveTaskType === item.id
                  return (
                    <Button
                      key={item.id}
                      type='button'
                      size='sm'
                      variant={active ? 'default' : 'outline'}
                      disabled={!supported}
                      aria-pressed={active}
                      onClick={() => handleTaskTypeChange(item.id)}
                    >
                      {item.label}
                    </Button>
                  )
                })}
              </div>
            </div>
          </div>

          {activeProfile ? (
            <div className='rounded-lg border bg-muted/40 px-4 py-3 text-sm'>
              <div className='flex flex-wrap items-center gap-2 font-medium'>
                <span>
                  当前策略：{activeProfile.grade_label} ·{' '}
                  {activeProfile.subject_label}
                  {activeProfile.task_type === 'essay' ? ' · 作文批改' : ''}
                </span>
                <Badge variant='secondary'>
                  {activeProfile.engine === 'essay_mark'
                    ? '作文批改引擎'
                    : '试题批改引擎'}
                </Badge>
                {activeProfile.engine === 'question_mark' && stepCorrection && (
                  <Badge variant='outline'>步骤批改</Badge>
                )}
                {activeProfile.enable_deep_think && (
                  <Badge variant='outline'>深度思考</Badge>
                )}
                {activeProfile.use_coord_assist && (
                  <Badge variant='outline'>坐标精调</Badge>
                )}
              </div>
              <p className='mt-1 text-xs leading-relaxed text-muted-foreground'>
                {activeProfile.summary}
              </p>
            </div>
          ) : (
            <div className='flex items-center gap-2 rounded-lg border border-dashed px-4 py-3 text-xs text-muted-foreground'>
              <ShieldAlert className='size-4 shrink-0 text-amber-600' />
              <span>
                请先选择学科与年级，系统将按对应学段课标自动匹配云端接口参数与本地复核规则。
              </span>
            </div>
          )}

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
            <span>
              拖入作业照片或 PDF，或点击选择（可多选，支持 JPG / PNG / BMP /
              PDF）
            </span>
            <span className='text-xs'>
              每张图片单独批改并按文件名排序，PDF 自动拆成单页；云端限频，约 6
              秒提交一张
            </span>
            <input
              type='file'
              multiple
              accept={UPLOAD_ACCEPT.join(',')}
              className='hidden'
              onChange={(e) => {
                addFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </label>

          <div className='flex flex-wrap items-center gap-2 text-sm text-muted-foreground'>
            <Button variant='outline' size='sm' asChild>
              <Link to='/grading/capture'>
                <Camera /> 手机拍照上传
              </Link>
            </Button>
            <span>
              在手机浏览器打开本页，点这里对着作业本连拍，拍完直接上传。
            </span>
          </div>

          {items.length > 0 && (
            <div className='grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8'>
              {items.map((item) => {
                const isPdf = item.file.type === 'application/pdf'
                return (
                  <div
                    key={item.id}
                    className='group relative overflow-hidden rounded-md border'
                  >
                    {isPdf ? (
                      <div className='flex aspect-[3/4] items-center justify-center bg-muted'>
                        <FileText className='size-8 text-muted-foreground' />
                      </div>
                    ) : (
                      <img
                        src={URL.createObjectURL(item.file)}
                        alt={item.file.name}
                        className='aspect-[3/4] w-full object-cover'
                      />
                    )}
                    <div className='truncate px-1.5 py-1 text-xs'>
                      {item.file.name}
                    </div>
                    {item.issues.length > 0 && (
                      <div
                        title={describeIssues(item.issues)}
                        className='absolute inset-x-0 bottom-6 bg-amber-500/90 px-1 py-0.5 text-[11px] text-amber-950'
                      >
                        <span className='block truncate'>
                          {describeIssues(item.issues)}
                        </span>
                      </div>
                    )}
                    <button
                      type='button'
                      aria-label='移除'
                      onClick={() =>
                        setItems(
                          items.filter((candidate) => candidate.id !== item.id)
                        )
                      }
                      className='absolute end-1 top-1 rounded-full bg-background/90 p-0.5 opacity-0 shadow group-hover:opacity-100'
                    >
                      <X className='size-3.5' />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          <div className='flex flex-wrap items-end gap-4'>
            <div className='w-72 space-y-2'>
              <Label htmlFor='batch-title'>作业名称</Label>
              <Input
                id='batch-title'
                placeholder={
                  selectedGradeLabel && selectedSubjectLabel
                    ? `例如：${selectedGradeLabel}${selectedSubjectLabel} 课时作业`
                    : '例如：第 3 单元课时作业'
                }
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            {effectiveTaskType === 'essay' && (
              <div className='w-44 space-y-2'>
                <Label htmlFor='essay-full-score'>作文满分</Label>
                <Input
                  id='essay-full-score'
                  type='number'
                  min={1}
                  max={150}
                  placeholder={levelsOnly ? '写话只评等级' : '留空按年级默认'}
                  disabled={levelsOnly}
                  value={essayFullScore}
                  onChange={(e) => setEssayFullScore(e.target.value)}
                />
              </div>
            )}

            {effectiveTaskType === 'general' && (
              <div className='flex items-center gap-2 pb-2'>
                <Switch
                  id='step'
                  checked={stepCorrection}
                  onCheckedChange={setStepOverride}
                />
                <Label htmlFor='step'>
                  步骤批改
                  <span className='ms-1 text-xs font-normal text-muted-foreground'>
                    （已按年级默认{defaultStep ? '开启' : '关闭'}，可手动调整）
                  </span>
                </Label>
              </div>
            )}

            <Button
              className='ms-auto'
              disabled={!readyToSubmit || create.isPending}
              onClick={() => create.mutate()}
            >
              {create.isPending ? (
                <Loader2 className='animate-spin' />
              ) : (
                <Sparkles />
              )}
              {!subject || !grade
                ? '请先选择学科与年级'
                : `开始批改 · ${selectedGradeLabel}${selectedSubjectLabel}${
                    files.length > 0 ? `（${files.length} 张）` : ''
                  }`}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className='mt-8 mb-3 flex flex-wrap items-center justify-between gap-3'>
        <h2 className='text-lg font-semibold'>
          {user?.role === 'school_admin' ? '本校历史批改' : '历史批改'}
        </h2>
        <div className='flex flex-wrap items-center gap-2'>
          <Select
            value={filterSubject || ALL_VALUE}
            onValueChange={(v) => setFilterSubject(v === ALL_VALUE ? '' : v)}
          >
            <SelectTrigger aria-label='按学科筛选' className='h-8 w-32'>
              <SelectValue placeholder='全部学科' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_VALUE}>全部学科</SelectItem>
              {subjects.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={filterGrade || ALL_VALUE}
            onValueChange={(v) => setFilterGrade(v === ALL_VALUE ? '' : v)}
          >
            <SelectTrigger aria-label='按年级筛选' className='h-8 w-36'>
              <SelectValue placeholder='全部年级' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_VALUE}>全部年级</SelectItem>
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
      </div>

      {batches.error && (
        <p className='text-sm text-destructive'>
          无法连接批改服务：{batches.error.message}
        </p>
      )}

      {!batches.isLoading && !batches.error && batches.data?.length === 0 && (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          {filterSubject || filterGrade
            ? '当前学科或年级筛选下暂无历史批改记录。'
            : '还没有批改记录，选择学科与年级并上传作业照片即可开始。'}
        </p>
      )}

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        {batches.data?.map((b) => {
          const profileLabel = batchProfileLabel(b)
          return (
            <Link key={b.id} to='/grading/$batchId' params={{ batchId: b.id }}>
              <Card className='gap-2 py-4 transition-colors hover:bg-accent/40'>
                <CardHeader className='px-4'>
                  <CardTitle className='truncate text-base'>
                    {b.title}
                  </CardTitle>
                  <CardDescription>
                    {new Date(b.created_at).toLocaleString('zh-CN')}
                  </CardDescription>
                </CardHeader>
                <CardContent className='flex flex-wrap gap-2 px-4 text-xs'>
                  {profileLabel ? (
                    <Badge variant='default'>{profileLabel}</Badge>
                  ) : (
                    <Badge variant='outline'>未分类历史批次</Badge>
                  )}
                  {user?.role === 'school_admin' && (
                    <Badge variant='outline'>
                      {canEditBatch(b)
                        ? '我的作业'
                        : `${b.owner_name || '本校老师'}的作业 · 只读`}
                    </Badge>
                  )}
                  <Badge variant='secondary'>{b.total} 张</Badge>
                  {b.done > 0 && (
                    <Badge variant='outline'>已批改 {b.done}</Badge>
                  )}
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
          )
        })}
      </div>
    </PageLayout>
  )
}
