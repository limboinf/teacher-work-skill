import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  Camera,
  ChevronDown,
  FileText,
  GraduationCap,
  ImagePlus,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Users,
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
import { paperApi, paperKey } from './answer-key-api'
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
import { rosterApi, rosterKey } from './roster-api'

const ALL_VALUE = '__all__'
const UNASSIGNED_CLASS = '__unassigned__'
const NO_PAPER_VALUE = '__none__'

type SavedPref = {
  classId?: string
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
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.auth.user)
  const idKey = identityKey(user)
  const [savedPref] = useState<SavedPref>(() => readSavedPref(idKey))

  const [prevInitialClassId, setPrevInitialClassId] = useState(initialClassId)
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialClassId ?? savedPref.classId ?? ''
  )
  const [selectedPaperVersionId, setSelectedPaperVersionId] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const [items, setItems] = useState<UploadItem[]>([])
  const files = items.map((item) => item.file)
  const [title, setTitle] = useState('')
  const [manualSubject, setManualSubject] = useState<SubjectId | ''>(
    savedPref.subject ?? ''
  )
  const [manualGrade, setManualGrade] = useState<GradeId | ''>(
    savedPref.grade ?? ''
  )
  const [taskType, setTaskType] = useState<TaskTypeId>(
    savedPref.taskType ?? 'general'
  )
  const [stepOverride, setStepOverride] = useState<boolean | null>(null)
  const [essayFullScore, setEssayFullScore] = useState('')
  const [dragging, setDragging] = useState(false)

  const [filterClassId, setFilterClassId] = useState<string>('')
  const [filterSubject, setFilterSubject] = useState<string>('')
  const [filterGrade, setFilterGrade] = useState<string>('')

  if (initialClassId !== prevInitialClassId) {
    setPrevInitialClassId(initialClassId)
    if (initialClassId) {
      setSelectedClassId(initialClassId)
      setStepOverride(null)
    }
  }

  const optionsQuery = useQuery({
    queryKey: gradingKey('options'),
    queryFn: gradingApi.getOptions,
    staleTime: 5 * 60 * 1000,
  })

  const classesQuery = useQuery({
    queryKey: rosterKey('classes'),
    queryFn: rosterApi.listClasses,
    staleTime: 60 * 1000,
  })

  const papersQuery = useQuery({
    queryKey: paperKey('list'),
    queryFn: paperApi.listPapers,
    staleTime: 60 * 1000,
  })

  const subjects = optionsQuery.data?.subjects ?? FALLBACK_SUBJECTS
  const grades = optionsQuery.data?.grades ?? FALLBACK_GRADES
  const taskTypes = optionsQuery.data?.task_types ?? FALLBACK_TASK_TYPES
  const profiles = optionsQuery.data?.profiles ?? {}

  const classes = useMemo(() => classesQuery.data ?? [], [classesQuery.data])
  const editableClasses = useMemo(
    () => classes.filter((cls) => cls.can_edit !== false),
    [classes]
  )
  const selectedClass = useMemo(
    () => editableClasses.find((cls) => cls.id === selectedClassId) ?? null,
    [editableClasses, selectedClassId]
  )

  const confirmedPapers = useMemo(
    () =>
      (papersQuery.data ?? []).filter(
        (paper) => paper.confirmed_versions > 0 && paper.latest_confirmed
      ),
    [papersQuery.data]
  )

  const inheritedSubject: SubjectId | '' =
    selectedClass?.subject &&
    subjects.some((item) => item.id === selectedClass.subject)
      ? (selectedClass.subject as SubjectId)
      : ''
  const inheritedGrade: GradeId | '' =
    selectedClass?.grade &&
    grades.some((item) => item.id === selectedClass.grade)
      ? (selectedClass.grade as GradeId)
      : ''

  const effectiveSubject: SubjectId | '' = inheritedSubject || manualSubject
  const effectiveGrade: GradeId | '' = inheritedGrade || manualGrade
  const effectiveTaskType: TaskTypeId =
    effectiveSubject === 'math' && taskType === 'essay' ? 'general' : taskType

  const needsSubjectPicker = !inheritedSubject
  const needsGradePicker = !inheritedGrade
  const showProfilePickers = needsSubjectPicker || needsGradePicker

  const profileKey =
    effectiveSubject && effectiveGrade
      ? `${effectiveSubject}:${effectiveGrade}:${effectiveTaskType}`
      : ''
  const activeProfile = profileKey ? profiles[profileKey] : undefined

  const defaultStep =
    activeProfile?.default_step_correction ??
    (effectiveSubject === 'math' &&
      effectiveGrade !== '' &&
      !['g1', 'g2', 'g3'].includes(effectiveGrade))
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

  const effectiveFilterSubject =
    filterClassId && filterClassId !== 'unassigned'
      ? undefined
      : filterSubject || undefined
  const effectiveFilterGrade =
    filterClassId && filterClassId !== 'unassigned'
      ? undefined
      : filterGrade || undefined

  const batches = useQuery({
    queryKey: gradingKey(
      'batches',
      filterClassId,
      effectiveFilterSubject ?? '',
      effectiveFilterGrade ?? ''
    ),
    queryFn: () =>
      gradingApi.listBatches({
        classId: filterClassId || undefined,
        subject: effectiveFilterSubject,
        grade: effectiveFilterGrade,
      }),
  })

  const create = useMutation({
    mutationFn: () => {
      if (!effectiveSubject || !effectiveGrade) {
        throw new Error('请先选择学科和年级')
      }
      return gradingApi.createBatch({
        files,
        title,
        subject: effectiveSubject,
        grade: effectiveGrade,
        taskType: effectiveTaskType,
        classId: selectedClass ? selectedClass.id : undefined,
        paperVersionId: selectedPaperVersionId || undefined,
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
      if (effectiveSubject && effectiveGrade) {
        writeSavedPref(idKey, {
          classId: selectedClass ? selectedClass.id : '',
          subject: effectiveSubject,
          grade: effectiveGrade,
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

  const handleClassChange = (value: string) => {
    const nextClassId = value === UNASSIGNED_CLASS ? '' : value
    setSelectedClassId(nextClassId)
    setStepOverride(null)
    const nextClass = editableClasses.find((cls) => cls.id === nextClassId)
    if (nextClass?.subject === 'math' && taskType === 'essay') {
      setTaskType('general')
    }
  }

  const handleSubjectChange = (next: SubjectId) => {
    setManualSubject(next)
    setStepOverride(null)
    if (next === 'math' && taskType === 'essay') {
      setTaskType('general')
    }
  }

  const handleGradeChange = (next: GradeId) => {
    setManualGrade(next)
    setStepOverride(null)
  }

  const handleTaskTypeChange = (next: TaskTypeId) => {
    setTaskType(next)
    setStepOverride(null)
  }

  const subjectLabelOf = (id: string | null | undefined) =>
    subjects.find((item) => item.id === id)?.label ?? ''
  const gradeLabelOf = (id: string | null | undefined) =>
    grades.find((item) => item.id === id)?.label ?? ''

  const selectedSubjectLabel = subjectLabelOf(effectiveSubject)
  const selectedGradeLabel = gradeLabelOf(effectiveGrade)
  const readyToSubmit =
    files.length > 0 && !!effectiveSubject && !!effectiveGrade
  // 语文一二年级看图写话只评等级，不打分
  const levelsOnly =
    effectiveSubject === 'chinese' &&
    (effectiveGrade === 'g1' || effectiveGrade === 'g2')

  const classNaturalTagParts = selectedClass
    ? [
        selectedClass.name,
        gradeLabelOf(inheritedGrade),
        subjectLabelOf(inheritedSubject),
      ].filter(Boolean)
    : []

  const activeCaptureClassId = selectedClass ? selectedClass.id : undefined

  return (
    <PageLayout
      title='作业批改'
      description={
        user?.role === 'school_admin'
          ? '按班级上传批改自己的作业，也可只读查看本校其他老师的作业。'
          : '选定班级上传作业照片或 PDF，批完后在卷面上直接复核并跟踪实交与缺交。'
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>新建批改</CardTitle>
          <CardDescription>
            选班级 → 传作业 → 开始批改，已建班级会自动带出年级与学科
          </CardDescription>
        </CardHeader>
        <CardContent className='space-y-5'>
          <div className='grid gap-4 md:grid-cols-2'>
            <div className='space-y-2'>
              <Label htmlFor='batch-class'>选择班级</Label>
              <Select
                value={selectedClass ? selectedClass.id : UNASSIGNED_CLASS}
                onValueChange={handleClassChange}
              >
                <SelectTrigger id='batch-class' className='w-full'>
                  <SelectValue placeholder='请选择班级' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNASSIGNED_CLASS}>
                    不归属班级（临时批改）
                  </SelectItem>
                  {editableClasses.map((cls) => {
                    const meta = [
                      gradeLabelOf(cls.grade),
                      subjectLabelOf(cls.subject),
                    ]
                      .filter(Boolean)
                      .join(' · ')
                    return (
                      <SelectItem key={cls.id} value={cls.id}>
                        {cls.name}
                        {meta ? `（${meta}）` : ''}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className='space-y-2'>
              <Label htmlFor='batch-paper'>套用答案模板（可选）</Label>
              <Select
                value={selectedPaperVersionId || NO_PAPER_VALUE}
                onValueChange={(v) =>
                  setSelectedPaperVersionId(v === NO_PAPER_VALUE ? '' : v)
                }
              >
                <SelectTrigger id='batch-paper' className='w-full'>
                  <SelectValue placeholder='不套用（AI 直接判题）' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PAPER_VALUE}>
                    不套用（AI 直接判题）
                  </SelectItem>
                  {confirmedPapers.map((paper) => {
                    const version = paper.latest_confirmed!
                    return (
                      <SelectItem
                        key={version.paper_version_id}
                        value={version.paper_version_id}
                      >
                        {paper.name}
                        {paper.edition ? ` · ${paper.edition}` : ''}（v
                        {version.version_no}）
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>
          </div>

          {!classesQuery.isLoading && editableClasses.length === 0 && (
            <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed bg-muted/20 px-4 py-2.5 text-sm text-muted-foreground'>
              <span className='flex items-center gap-2'>
                <Users className='size-4 shrink-0' />
                还没有建立班级？建班后每次批改可自动带出年级和学科，还能统计缺交。
              </span>
              <Button variant='link' size='sm' className='h-auto p-0' asChild>
                <Link to='/classes'>去班级管理建班</Link>
              </Button>
            </div>
          )}

          {selectedClass && !showProfilePickers && (
            <div className='flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3.5 py-2.5 text-sm'>
              <GraduationCap className='size-4 shrink-0 text-primary' />
              <span className='font-medium'>
                {classNaturalTagParts.join(' · ')}
              </span>
              {typeof selectedClass.student_count === 'number' &&
                selectedClass.student_count > 0 && (
                  <span className='text-xs text-muted-foreground'>
                    共 {selectedClass.student_count} 人
                  </span>
                )}
            </div>
          )}

          {showProfilePickers && (
            <div className='space-y-3 rounded-lg border bg-muted/20 p-4'>
              {selectedClass && (
                <div className='flex flex-wrap items-center gap-2 text-sm'>
                  <GraduationCap className='size-4 shrink-0 text-primary' />
                  <span className='font-medium'>
                    {classNaturalTagParts.join(' · ')}
                  </span>
                  <span className='text-xs text-muted-foreground'>
                    该班级尚未补全学科或年级，请补充本次批改信息
                  </span>
                </div>
              )}

              <div className='grid gap-4 md:grid-cols-2'>
                {needsSubjectPicker && (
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
                        const active = effectiveSubject === item.id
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
                )}

                {needsGradePicker && (
                  <div className='space-y-2'>
                    <Label htmlFor='batch-grade'>
                      年级 <span className='text-destructive'>*</span>
                    </Label>
                    <Select
                      value={effectiveGrade}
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
                )}
              </div>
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
              每张图片按文件名排序单独批改，PDF 会自动拆成单页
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
              <Link
                to='/grading/capture'
                search={
                  activeCaptureClassId
                    ? { classId: activeCaptureClassId }
                    : undefined
                }
              >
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

          <div>
            <div className='flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className='h-auto gap-1.5 px-1 py-0.5 text-sm font-medium'
              >
                <SlidersHorizontal className='size-4 text-muted-foreground' />
                <span>高级批改设置</span>
                <ChevronDown
                  className={cn(
                    'size-4 text-muted-foreground transition-transform',
                    advancedOpen && 'rotate-180'
                  )}
                />
              </Button>
              <div className='flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground'>
                <span>
                  {effectiveTaskType === 'essay'
                    ? '作文批改'
                    : '常规作业 / 试卷'}
                </span>
                {effectiveTaskType === 'general' && (
                  <>
                    <span>·</span>
                    <span>步骤批改{stepCorrection ? '已开启' : '已关闭'}</span>
                  </>
                )}
              </div>
            </div>

            {advancedOpen && (
              <div className='mt-3 space-y-4 rounded-lg border bg-muted/20 p-4'>
                <div className='grid gap-4 md:grid-cols-2'>
                  <div className='space-y-2'>
                    <Label>作业类型</Label>
                    <div
                      role='radiogroup'
                      aria-label='选择作业类型'
                      className='grid grid-cols-2 gap-2'
                    >
                      {taskTypes.map((item) => {
                        const supported =
                          !effectiveSubject ||
                          item.subjects.includes(effectiveSubject)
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

                  {effectiveTaskType === 'essay' ? (
                    <div className='space-y-2'>
                      <Label htmlFor='essay-full-score'>作文满分</Label>
                      <Input
                        id='essay-full-score'
                        type='number'
                        min={1}
                        max={150}
                        placeholder={
                          levelsOnly ? '写话只评等级' : '留空按年级默认'
                        }
                        disabled={levelsOnly}
                        value={essayFullScore}
                        onChange={(e) => setEssayFullScore(e.target.value)}
                      />
                    </div>
                  ) : (
                    <div className='flex items-center gap-2 self-end pb-1.5'>
                      <Switch
                        id='step'
                        checked={stepCorrection}
                        onCheckedChange={setStepOverride}
                      />
                      <Label htmlFor='step'>
                        步骤批改
                        <span className='ms-1 text-xs font-normal text-muted-foreground'>
                          （默认按年级{defaultStep ? '开启' : '关闭'}
                          ，可手动调整）
                        </span>
                      </Label>
                    </div>
                  )}
                </div>

                {activeProfile && (
                  <div className='rounded-md border bg-background/70 px-3.5 py-2.5 text-xs'>
                    <div className='flex flex-wrap items-center gap-1.5 font-medium'>
                      <span>
                        批改策略：{activeProfile.grade_label} ·{' '}
                        {activeProfile.subject_label}
                        {activeProfile.task_type === 'essay'
                          ? ' · 作文批改'
                          : ''}
                      </span>
                      <Badge variant='secondary'>
                        {activeProfile.engine === 'essay_mark'
                          ? '作文批改引擎'
                          : '试题批改引擎'}
                      </Badge>
                      {activeProfile.engine === 'question_mark' &&
                        stepCorrection && (
                          <Badge variant='outline'>步骤批改</Badge>
                        )}
                      {activeProfile.enable_deep_think && (
                        <Badge variant='outline'>深度思考</Badge>
                      )}
                      {activeProfile.use_coord_assist && (
                        <Badge variant='outline'>坐标精调</Badge>
                      )}
                    </div>
                    <p className='mt-1 leading-relaxed text-muted-foreground'>
                      {activeProfile.summary}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className='flex flex-wrap items-end gap-4'>
            <div className='w-72 space-y-2'>
              <Label htmlFor='batch-title'>作业名称</Label>
              <Input
                id='batch-title'
                placeholder={
                  selectedClass
                    ? `例如：${selectedClass.name} 课时作业`
                    : selectedGradeLabel && selectedSubjectLabel
                      ? `例如：${selectedGradeLabel}${selectedSubjectLabel} 课时作业`
                      : '例如：第 3 单元课时作业'
                }
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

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
              {!effectiveSubject || !effectiveGrade
                ? '请先选择学科与年级'
                : selectedClass
                  ? `开始批改 · ${selectedClass.name}${
                      files.length > 0 ? `（${files.length} 张）` : ''
                    }`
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
        {(!filterClassId || filterClassId === 'unassigned') && (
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
        )}
      </div>

      <div
        role='tablist'
        aria-label='按班级筛选历史批改'
        className='mb-4 inline-flex flex-wrap items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground'
      >
        {[
          { value: '', label: '全部作业' },
          ...classes.map((cls) => ({ value: cls.id, label: cls.name })),
          { value: 'unassigned', label: '未归班' },
        ].map((tab) => {
          const active = filterClassId === tab.value
          return (
            <button
              key={tab.value || ALL_VALUE}
              type='button'
              role='tab'
              aria-selected={active}
              onClick={() => {
                setFilterClassId(tab.value)
                if (tab.value && tab.value !== 'unassigned') {
                  setFilterSubject('')
                  setFilterGrade('')
                }
              }}
              className={cn(
                'inline-flex items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-[color,box-shadow]',
                active
                  ? 'bg-background text-foreground shadow-sm'
                  : 'hover:text-foreground'
              )}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      {batches.error && (
        <p className='text-sm text-destructive'>
          无法连接批改服务：{batches.error.message}
        </p>
      )}

      {!batches.isLoading && !batches.error && batches.data?.length === 0 && (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          {filterClassId === 'unassigned'
            ? '暂无未归班的历史批改记录。'
            : filterClassId
              ? '当前班级暂无历史批改记录。'
              : filterSubject || filterGrade
                ? '当前学科或年级筛选下暂无历史批改记录。'
                : '还没有批改记录，选择班级并上传作业照片即可开始。'}
        </p>
      )}

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
        {batches.data?.map((b) => {
          const profileLabel = batchProfileLabel(b)
          const hasRosterStats =
            Boolean(b.class_id) &&
            b.missing_count !== null &&
            b.missing_count !== undefined
          const submittedCount = b.submitted_count ?? 0
          const missingCount = b.missing_count ?? 0
          const expectedCount = submittedCount + missingCount
          const unreviewedCount = b.unreviewed_count ?? 0

          return (
            <Link key={b.id} to='/grading/$batchId' params={{ batchId: b.id }}>
              <Card className='h-full gap-3 py-4 transition-colors hover:bg-accent/40'>
                <CardHeader className='gap-1.5 px-4'>
                  <div className='flex flex-wrap items-center gap-1.5'>
                    {b.class_name ? (
                      <Badge variant='default'>{b.class_name}</Badge>
                    ) : (
                      <Badge
                        variant='outline'
                        className='text-muted-foreground'
                      >
                        未归班
                      </Badge>
                    )}
                    {profileLabel && (
                      <Badge variant='secondary'>{profileLabel}</Badge>
                    )}
                    {user?.role === 'school_admin' && (
                      <Badge variant='outline'>
                        {canEditBatch(b)
                          ? '我的作业'
                          : `${b.owner_name || '本校老师'}的作业 · 只读`}
                      </Badge>
                    )}
                  </div>
                  <CardTitle className='truncate text-base'>
                    {b.title}
                  </CardTitle>
                  <CardDescription>
                    {new Date(b.created_at).toLocaleString('zh-CN')}
                  </CardDescription>
                </CardHeader>
                <CardContent className='flex flex-wrap items-center gap-1.5 px-4 text-xs'>
                  {hasRosterStats && expectedCount > 0 ? (
                    <>
                      <Badge variant='outline'>
                        实交 {submittedCount}/{expectedCount}
                      </Badge>
                      {missingCount > 0 && (
                        <Badge
                          variant='outline'
                          className='border-amber-500/40 bg-amber-500/15 font-medium text-amber-800 dark:text-amber-300'
                        >
                          缺交 {missingCount}
                        </Badge>
                      )}
                    </>
                  ) : (
                    <Badge variant='secondary'>{b.total} 张</Badge>
                  )}

                  {unreviewedCount > 0 && (
                    <Badge
                      variant='outline'
                      className='border-blue-500/40 bg-blue-500/15 font-medium text-blue-800 dark:text-blue-300'
                    >
                      待复核 {unreviewedCount}
                    </Badge>
                  )}

                  {b.pending > 0 && <Badge>进行中 {b.pending}</Badge>}
                  {b.failed > 0 && (
                    <Badge variant='destructive'>失败 {b.failed}</Badge>
                  )}

                  {b.done > 0 &&
                    unreviewedCount === 0 &&
                    b.pending === 0 &&
                    b.failed === 0 && (
                      <Badge
                        variant='outline'
                        className='text-muted-foreground'
                      >
                        已复核
                      </Badge>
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
