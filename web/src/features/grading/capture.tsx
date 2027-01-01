import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  Camera,
  Check,
  ChevronRight,
  Copy,
  FilePlus2,
  ImagePlus,
  Loader2,
  RotateCcw,
  Search,
  SkipForward,
  Sparkles,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { identityKey, useAuthStore } from '@/stores/auth-store'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
  type GradeId,
  type SubjectId,
  gradingApi,
  gradingKey,
  isUploadAccepted,
  UNSUPPORTED_HINT,
  UPLOAD_ACCEPT,
} from './api'
import {
  describeIssues,
  inspectImageFile,
  INTERRUPTING_ISSUES,
  type QualityIssue,
} from './photo-quality'
import { rosterApi, rosterKey, type Student } from './roster-api'

export type Shot = {
  id: string
  file: File
  url: string
  issues: QualityIssue[]
  studentId: string | null
}

const NO_CLASS = '__none__'
const UNBOUND_STUDENT = '__unbound__'

// 连拍时每张照片先过质量检查；有问题不拦着上传，只提醒老师决定要不要重拍
const ISSUE_HINTS: Record<QualityIssue, string> = {
  blur: '画面发虚：稳住手机，等对焦清楚再按拍摄',
  dark: '光线不足：开灯或换个亮一点的位置',
  overexposed: '画面过亮：避开灯光直射纸面',
  tilted: '作业本放歪了：尽量摆正，让纸边与画面边框平行',
  cropped: '纸张可能被裁掉：退后一点，让整页都进画面',
  too_small: '离得太远：靠近一些，让纸张占满画面',
}

const prefStorageKey = (idKey: string) => `grading-profile-pref:${idKey}`

function readSavedPref(idKey: string): {
  subject?: SubjectId
  grade?: GradeId
} {
  try {
    const raw = localStorage.getItem(prefStorageKey(idKey))
    return raw
      ? (JSON.parse(raw) as { subject?: SubjectId; grade?: GradeId })
      : {}
  } catch {
    return {}
  }
}

function studentLabel(student: Student): string {
  const name = student.display_name || student.name || student.student_no
  if (student.student_no && student.student_no !== name) {
    return `${student.student_no} ${name}`
  }
  return name
}

function findNextUncapturedId(
  fromIndex: number,
  students: Student[],
  capturedIds: Set<string>,
  skippedIds: Set<string>
): string | null {
  const total = students.length
  if (total === 0) return null
  for (let offset = 1; offset < total; offset++) {
    const candidate = students[(fromIndex + offset) % total]
    if (!capturedIds.has(candidate.id) && !skippedIds.has(candidate.id)) {
      return candidate.id
    }
  }
  return null
}

// 作业收集的移动端入口：手机浏览器打开后选班并按名单边拍边绑人，拍完整批上传
export function CaptureUpload({
  initialClassId,
}: { initialClassId?: string } = {}) {
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.auth.user)
  const idKey = identityKey(user)
  const [saved] = useState(() => readSavedPref(idKey))
  const [subject, setSubject] = useState<SubjectId | ''>(saved.subject ?? '')
  const [grade, setGrade] = useState<GradeId | ''>(saved.grade ?? '')
  const [title, setTitle] = useState('')
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialClassId ?? ''
  )
  const [currentStudentId, setCurrentStudentId] = useState<string | null>(null)
  const [skippedIds, setSkippedIds] = useState<Set<string>>(() => new Set())
  const [autoAdvance, setAutoAdvance] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [studentSearch, setStudentSearch] = useState('')

  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [camera, setCamera] = useState<
    'idle' | 'starting' | 'on' | 'unavailable'
  >('idle')
  const [shots, setShots] = useState<Shot[]>([])
  const [pending, setPending] = useState<Shot | null>(null)
  const [flash, setFlash] = useState(false)

  const prevInitialClassId = useRef(initialClassId)
  useEffect(() => {
    if (prevInitialClassId.current !== initialClassId) {
      prevInitialClassId.current = initialClassId
      setSelectedClassId(initialClassId ?? '')
      setCurrentStudentId(null)
      setSkippedIds(new Set())
      setShots((prev) =>
        prev.some((s) => s.studentId !== null)
          ? prev.map((s) => ({ ...s, studentId: null }))
          : prev
      )
    }
  }, [initialClassId])

  const options = useQuery({
    queryKey: gradingKey('options'),
    queryFn: gradingApi.getOptions,
    staleTime: 5 * 60 * 1000,
  })
  const subjects = options.data?.subjects ?? FALLBACK_SUBJECTS
  const grades = options.data?.grades ?? FALLBACK_GRADES
  const gradeGroups = (['primary_low', 'primary_high', 'middle'] as const)
    .map((stage) => ({
      stage,
      label: grades.find((g) => g.stage === stage)?.stage_label ?? stage,
      items: grades.filter((g) => g.stage === stage),
    }))
    .filter((group) => group.items.length > 0)

  const classesQuery = useQuery({
    queryKey: rosterKey('classes'),
    queryFn: rosterApi.listClasses,
  })
  const editableClasses = useMemo(
    () => (classesQuery.data ?? []).filter((c) => c.can_edit !== false),
    [classesQuery.data]
  )
  const selectedClass = useMemo(
    () =>
      editableClasses.find((c) => c.id === selectedClassId) ??
      classesQuery.data?.find((c) => c.id === selectedClassId) ??
      null,
    [classesQuery.data, editableClasses, selectedClassId]
  )

  const studentsQuery = useQuery({
    queryKey: rosterKey('students', selectedClassId),
    queryFn: () => rosterApi.listStudents(selectedClassId),
    enabled: Boolean(selectedClassId),
  })
  const activeStudents = useMemo(
    () =>
      (studentsQuery.data ?? [])
        .filter((s) => s.active !== false)
        .sort((a, b) => a.position - b.position),
    [studentsQuery.data]
  )
  const studentById = useMemo(
    () => new Map(activeStudents.map((s) => [s.id, s])),
    [activeStudents]
  )

  const inheritedSubject: SubjectId | null =
    selectedClass?.subject &&
    subjects.some((s) => s.id === selectedClass.subject)
      ? (selectedClass.subject as SubjectId)
      : null
  const inheritedGrade: GradeId | null =
    selectedClass?.grade && grades.some((g) => g.id === selectedClass.grade)
      ? (selectedClass.grade as GradeId)
      : null
  const effectiveSubject: SubjectId | '' = inheritedSubject ?? subject
  const effectiveGrade: GradeId | '' = inheritedGrade ?? grade

  const subjectLabel = (id: SubjectId | '') =>
    subjects.find((s) => s.id === id)?.label ?? id
  const gradeLabel = (id: GradeId | '') =>
    grades.find((g) => g.id === id)?.label ?? id

  const currentIndex = useMemo(() => {
    if (activeStudents.length === 0) return -1
    if (currentStudentId) {
      const idx = activeStudents.findIndex((s) => s.id === currentStudentId)
      if (idx >= 0) return idx
    }
    return 0
  }, [activeStudents, currentStudentId])
  const currentStudent = currentIndex >= 0 ? activeStudents[currentIndex] : null

  const shotCountByStudent = useMemo(() => {
    const counts = new Map<string, number>()
    for (const shot of shots) {
      if (shot.studentId) {
        counts.set(shot.studentId, (counts.get(shot.studentId) ?? 0) + 1)
      }
    }
    return counts
  }, [shots])

  const capturedStudentIds = useMemo(
    () => new Set(shotCountByStudent.keys()),
    [shotCountByStudent]
  )
  const submittedStudents = useMemo(
    () => activeStudents.filter((s) => capturedStudentIds.has(s.id)),
    [activeStudents, capturedStudentIds]
  )
  const missingStudents = useMemo(
    () => activeStudents.filter((s) => !capturedStudentIds.has(s.id)),
    [activeStudents, capturedStudentIds]
  )

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase()
    if (!q) return activeStudents
    return activeStudents.filter((s) =>
      [s.display_name, s.name, s.student_no, s.alias, s.seat]
        .filter(Boolean)
        .some((field) => field.toLowerCase().includes(q))
    )
  }, [activeStudents, studentSearch])

  const groupedShots = useMemo(() => {
    if (!selectedClassId) return []
    const groups: {
      key: string
      student: Student | null
      label: string
      shots: Shot[]
    }[] = []
    const byStudent = new Map<string, Shot[]>()
    const unbound: Shot[] = []
    for (const shot of shots) {
      if (shot.studentId && studentById.has(shot.studentId)) {
        const list = byStudent.get(shot.studentId) ?? []
        list.push(shot)
        byStudent.set(shot.studentId, list)
      } else {
        unbound.push(shot)
      }
    }
    for (const student of activeStudents) {
      const list = byStudent.get(student.id)
      if (list && list.length > 0) {
        groups.push({
          key: student.id,
          student,
          label: studentLabel(student),
          shots: list,
        })
      }
    }
    if (unbound.length > 0) {
      groups.push({
        key: UNBOUND_STUDENT,
        student: null,
        label: '未绑定学生',
        shots: unbound,
      })
    }
    return groups
  }, [activeStudents, selectedClassId, shots, studentById])

  const handleClassChange = (value: string) => {
    const nextId = value === NO_CLASS ? '' : value
    if (nextId === selectedClassId) return
    setSelectedClassId(nextId)
    setCurrentStudentId(null)
    setSkippedIds(new Set())
    setShots((prev) =>
      prev.some((s) => s.studentId !== null)
        ? prev.map((s) => ({ ...s, studentId: null }))
        : prev
    )
  }

  const advanceToNextStudent = (
    fromIndex: number,
    nextCaptured: Set<string>,
    nextSkipped: Set<string>,
    silentWhenDone = false
  ) => {
    const nextId = findNextUncapturedId(
      fromIndex,
      activeStudents,
      nextCaptured,
      nextSkipped
    )
    if (nextId) {
      setCurrentStudentId(nextId)
      return true
    }
    if (!silentWhenDone) {
      toast.info('全班学生都已拍摄或标为缺交，可点「切换学生」补拍')
    }
    return false
  }

  const handleNextStudent = () => {
    if (currentIndex < 0) return
    advanceToNextStudent(currentIndex, capturedStudentIds, skippedIds)
  }

  const handleSkipMissing = () => {
    if (!currentStudent || currentIndex < 0) return
    const nextSkipped = new Set(skippedIds)
    nextSkipped.add(currentStudent.id)
    setSkippedIds(nextSkipped)
    const moved = advanceToNextStudent(
      currentIndex,
      capturedStudentIds,
      nextSkipped,
      true
    )
    if (!moved) {
      toast.info(`已标记 ${currentStudent.display_name} 缺交，全班已核对完成`)
    }
  }

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCamera('idle')
  }
  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((track) => track.stop())
    },
    []
  )

  const startCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamera('unavailable')
      toast.warning('当前浏览器不支持直接拍照，请改用「选择照片」')
      return
    }
    setCamera('starting')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1920 },
        },
        audio: false,
      })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }
      setCamera('on')
    } catch {
      setCamera('unavailable')
      toast.warning('无法打开相机（可能未授权），可以改用「选择照片」上传')
    }
  }

  const keep = (shot: Shot) => {
    setShots((prev) => [...prev, shot])
    setPending(null)
    const nextCaptured = new Set(capturedStudentIds)
    const nextSkipped = new Set(skippedIds)
    if (shot.studentId) {
      nextCaptured.add(shot.studentId)
      if (nextSkipped.delete(shot.studentId)) {
        setSkippedIds(nextSkipped)
      }
    }
    if (autoAdvance && selectedClassId && activeStudents.length > 0) {
      const fromIdx = shot.studentId
        ? activeStudents.findIndex((s) => s.id === shot.studentId)
        : currentIndex
      const moved = advanceToNextStudent(
        fromIdx >= 0 ? fromIdx : currentIndex,
        nextCaptured,
        nextSkipped,
        true
      )
      if (!moved) {
        toast.success('全班学生已核对完成，可以上传批改')
      }
    }
  }

  const takePhoto = async () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    const targetStudentId =
      selectedClassId && currentStudent ? currentStudent.id : null
    const scale = Math.min(
      1,
      2000 / Math.max(video.videoWidth, video.videoHeight)
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.9)
    )
    if (!blob) {
      toast.error('拍照失败，请重试')
      return
    }
    const file = new File([blob], `拍摄-${shots.length + 1}.jpg`, {
      type: 'image/jpeg',
    })
    const report = await inspectImageFile(file)
    const shot: Shot = {
      id: crypto.randomUUID(),
      file,
      url: URL.createObjectURL(file),
      issues: report?.issues ?? [],
      studentId: targetStudentId,
    }
    setFlash(true)
    window.setTimeout(() => setFlash(false), 180)
    // 连拍不停顿：模糊/太暗/倾斜/太远才停下来让老师看一眼，缺角、过曝只在缩略图上标出
    const interrupting = shot.issues.some((issue) =>
      INTERRUPTING_ISSUES.includes(issue)
    )
    if (interrupting) setPending(shot)
    else {
      keep(shot)
      if (shot.issues.length)
        toast.warning(
          `这张照片${describeIssues(shot.issues)}，缩略图上已标出，可以删除后重拍`
        )
    }
  }

  const addFiles = async (list: FileList | null) => {
    const accepted = [...(list ?? [])].filter(isUploadAccepted)
    if (list && accepted.length < list.length) toast.warning(UNSUPPORTED_HINT)
    const targetStudentId =
      selectedClassId && currentStudent ? currentStudent.id : null
    const incoming: Shot[] = []
    for (const file of accepted) {
      const report = file.type.startsWith('image/')
        ? await inspectImageFile(file)
        : null
      incoming.push({
        id: crypto.randomUUID(),
        file,
        url: URL.createObjectURL(file),
        issues: report?.issues ?? [],
        studentId: targetStudentId,
      })
    }
    if (!incoming.length) return
    setShots((prev) => [...prev, ...incoming])
    const nextCaptured = new Set(capturedStudentIds)
    const nextSkipped = new Set(skippedIds)
    if (targetStudentId) {
      nextCaptured.add(targetStudentId)
      if (nextSkipped.delete(targetStudentId)) {
        setSkippedIds(nextSkipped)
      }
    }
    const flagged = incoming.filter((shot) => shot.issues.length)
    if (flagged.length)
      toast.warning(
        `${flagged.length} 张照片有质量问题，缩略图上已标出，建议重拍`
      )
    if (
      autoAdvance &&
      selectedClassId &&
      targetStudentId &&
      currentIndex >= 0
    ) {
      const moved = advanceToNextStudent(
        currentIndex,
        nextCaptured,
        nextSkipped,
        true
      )
      if (!moved) {
        toast.success('全班学生已核对完成，可以上传批改')
      }
    }
  }

  const rebindShot = (shotId: string, studentId: string | null) => {
    setShots((prev) =>
      prev.map((s) => (s.id === shotId ? { ...s, studentId } : s))
    )
    if (studentId && skippedIds.has(studentId)) {
      const next = new Set(skippedIds)
      next.delete(studentId)
      setSkippedIds(next)
    }
  }

  const removeShot = (shot: Shot) => {
    URL.revokeObjectURL(shot.url)
    setShots((prev) => prev.filter((s) => s.id !== shot.id))
  }

  const copyMissingList = async () => {
    if (!selectedClass || missingStudents.length === 0) return
    const text = `${selectedClass.name} 缺交（${missingStudents.length}人）：${missingStudents
      .map((s) => s.display_name)
      .join('、')}`
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        document.execCommand('copy')
        textarea.remove()
      }
      toast.success(`已复制缺交名单（${missingStudents.length} 人）`)
    } catch {
      toast.error('复制失败，请手动复制缺交名单')
    }
  }

  const upload = useMutation({
    mutationFn: () => {
      if (!effectiveSubject || !effectiveGrade) {
        throw new Error('请先选择学科和年级')
      }
      return gradingApi.createBatch({
        files: shots.map((shot) => shot.file),
        title,
        subject: effectiveSubject,
        grade: effectiveGrade,
        taskType: 'general',
        ...(selectedClassId
          ? {
              classId: selectedClassId,
              studentIds: shots.map((shot) => shot.studentId),
            }
          : {}),
      })
    },
    onSuccess: ({ id }) => {
      try {
        localStorage.setItem(
          prefStorageKey(idKey),
          JSON.stringify({
            subject: effectiveSubject,
            grade: effectiveGrade,
            taskType: 'general',
          })
        )
      } catch {
        /* 浏览器禁用存储时静默降级 */
      }
      navigate({ to: '/grading/$batchId', params: { batchId: id } })
    },
    onError: (e) => toast.error(e.message),
  })

  const warnCount = shots.filter((shot) => shot.issues.length).length
  const currentShotCount = currentStudent
    ? (shotCountByStudent.get(currentStudent.id) ?? 0)
    : 0
  const showSubjectSelect = !inheritedSubject
  const showGradeSelect = !inheritedGrade

  return (
    <PageLayout
      title='拍照上传'
      description='选好班级后对着作业本连拍，边拍边绑人、顺手点名缺交；拍完直接成批上传批改。'
      actions={
        <Button variant='outline' asChild>
          <Link to='/grading'>返回作业批改</Link>
        </Button>
      }
    >
      <div className='grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]'>
        <div className='space-y-4'>
          {/* 前置选班级栏 */}
          <div className='flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3'>
            <div className='flex min-w-52 flex-1 items-center gap-2'>
              <label
                className='shrink-0 text-sm font-medium'
                htmlFor='capture-class'
              >
                选择班级
              </label>
              <Select
                value={selectedClassId || NO_CLASS}
                onValueChange={handleClassChange}
                disabled={classesQuery.isLoading}
              >
                <SelectTrigger id='capture-class' className='w-full max-w-xs'>
                  <SelectValue placeholder='选择班级' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_CLASS}>
                    不关联班级（临时拍摄）
                  </SelectItem>
                  {editableClasses.map((cls) => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.name}
                      {cls.student_count !== undefined
                        ? `（${cls.student_count} 人）`
                        : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {selectedClass && (inheritedSubject || inheritedGrade) && (
              <Badge variant='secondary'>
                已继承：
                {[
                  inheritedGrade ? gradeLabel(inheritedGrade) : null,
                  inheritedSubject ? subjectLabel(inheritedSubject) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Badge>
            )}
            {selectedClass && (!inheritedSubject || !inheritedGrade) && (
              <span className='text-xs text-amber-600 dark:text-amber-400'>
                班级未完善
                {!inheritedSubject && !inheritedGrade
                  ? '学科和年级'
                  : !inheritedSubject
                    ? '学科'
                    : '年级'}
                ，请在右侧补选
              </span>
            )}
          </div>

          {/* 当前学生条（选班后展示） */}
          {selectedClassId && (
            <div
              aria-label='当前学生'
              className='space-y-3 rounded-lg border-2 border-primary/30 bg-primary/5 p-3'
            >
              {studentsQuery.isLoading ? (
                <div className='flex items-center gap-2 text-sm text-muted-foreground'>
                  <Loader2 className='size-4 animate-spin' />
                  正在加载班级名单…
                </div>
              ) : currentStudent ? (
                <>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <div className='flex flex-wrap items-center gap-2'>
                      <span className='text-base font-semibold'>
                        第 {currentIndex + 1} / {activeStudents.length} 位 ·{' '}
                        {studentLabel(currentStudent)}（本生已拍{' '}
                        {currentShotCount} 页）
                      </span>
                      {skippedIds.has(currentStudent.id) &&
                        currentShotCount === 0 && (
                          <Badge variant='destructive'>已标缺交</Badge>
                        )}
                    </div>
                    <div className='flex items-center gap-2'>
                      <Switch
                        id='capture-auto-advance'
                        checked={autoAdvance}
                        onCheckedChange={setAutoAdvance}
                      />
                      <Label
                        htmlFor='capture-auto-advance'
                        className='cursor-pointer text-xs font-normal'
                      >
                        自动跳下一位
                      </Label>
                    </div>
                  </div>
                  <div className='flex flex-wrap items-center gap-2'>
                    <Button type='button' size='sm' onClick={handleNextStudent}>
                      下一位 <ChevronRight />
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      onClick={handleSkipMissing}
                    >
                      <SkipForward /> 跳过（标缺交）
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      onClick={() => {
                        setStudentSearch('')
                        setPickerOpen(true)
                      }}
                    >
                      <Users /> 切换学生
                    </Button>
                  </div>
                </>
              ) : (
                <div className='flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground'>
                  <span>
                    该班级暂无活跃学生，拍摄的照片将以未绑定方式上传。
                  </span>
                  <Button variant='outline' size='sm' asChild>
                    <Link
                      to='/classes/$classId'
                      params={{ classId: selectedClassId }}
                    >
                      去导入名单
                    </Link>
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* 相机取景框 */}
          <div className='relative flex aspect-[3/4] max-h-[70vh] min-h-64 items-center justify-center overflow-hidden rounded-lg border bg-black'>
            <video
              ref={videoRef}
              playsInline
              muted
              className='absolute inset-0 h-full w-full object-contain'
            />
            {camera !== 'on' && (
              <div className='relative z-10 space-y-3 text-center text-sm text-white/90'>
                {camera === 'starting' ? (
                  <Loader2 className='mx-auto size-8 animate-spin' />
                ) : camera === 'unavailable' ? (
                  <>
                    <VideoOff className='mx-auto size-8' />
                    <p>相机不可用，可以改用下方「选择照片 / PDF」</p>
                  </>
                ) : (
                  <>
                    <Camera className='mx-auto size-8' />
                    <p>打开相机开始连拍（需 HTTPS 与相机权限）</p>
                  </>
                )}
                <Button onClick={startCamera} className='mt-2'>
                  <Video /> 打开相机
                </Button>
              </div>
            )}
            {camera === 'on' && (
              <div className='absolute inset-x-0 bottom-0 z-10 flex items-center justify-center gap-3 bg-gradient-to-t from-black/70 to-transparent p-4'>
                <Button
                  size='lg'
                  className='rounded-full px-8'
                  onClick={takePhoto}
                  aria-label='拍照'
                >
                  <Camera className='size-6' /> 拍摄
                </Button>
                <Button
                  size='icon'
                  variant='secondary'
                  onClick={stopCamera}
                  aria-label='关闭相机'
                >
                  <VideoOff />
                </Button>
              </div>
            )}
            {flash && (
              <div className='pointer-events-none absolute inset-0 bg-white/80' />
            )}
          </div>

          <input
            ref={fileInput}
            type='file'
            multiple
            accept={UPLOAD_ACCEPT.join(',')}
            className='hidden'
            aria-label='选择照片'
            onChange={(e) => {
              addFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <div className='flex flex-wrap items-center gap-2 text-sm text-muted-foreground'>
            <Button
              variant='outline'
              size='sm'
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus /> 选择照片 / PDF
            </Button>
            <span>
              {currentStudent
                ? `选中的照片将自动归属到 ${currentStudent.display_name}`
                : '可一次选中多张；PDF 会自动拆成单页。'}
            </span>
          </div>

          {/* 已拍列表：选班后按学生分组，未选班平铺 */}
          {shots.length > 0 && (
            <div className='space-y-3'>
              <div className='flex items-center gap-2 text-sm'>
                <span className='font-medium'>已拍 {shots.length} 张</span>
                {warnCount > 0 && (
                  <Badge variant='destructive'>{warnCount} 张建议重拍</Badge>
                )}
              </div>
              {selectedClassId ? (
                <div className='space-y-3'>
                  {groupedShots.map((group) => (
                    <div
                      key={group.key}
                      className='space-y-2 rounded-lg border p-3'
                    >
                      <div className='flex flex-wrap items-center justify-between gap-2'>
                        <div className='flex items-center gap-2 text-sm font-medium'>
                          <span>{group.label}</span>
                          <Badge variant='secondary'>
                            {group.shots.length} 页
                          </Badge>
                        </div>
                        {group.student && (
                          <Button
                            type='button'
                            size='sm'
                            variant='ghost'
                            className='h-7 text-xs'
                            onClick={() =>
                              setCurrentStudentId(group.student!.id)
                            }
                          >
                            续拍此生
                          </Button>
                        )}
                      </div>
                      <div className='grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4'>
                        {group.shots.map((shot) => {
                          const owner = shot.studentId
                            ? studentById.get(shot.studentId)
                            : null
                          return (
                            <figure
                              key={shot.id}
                              className='flex flex-col overflow-hidden rounded-md border'
                            >
                              <div className='relative'>
                                {shot.file.type.startsWith('image/') ? (
                                  <img
                                    src={shot.url}
                                    alt={shot.file.name}
                                    className='aspect-[3/4] w-full object-cover'
                                  />
                                ) : (
                                  <div className='flex aspect-[3/4] items-center justify-center bg-muted'>
                                    <FilePlus2 className='size-8 text-muted-foreground' />
                                  </div>
                                )}
                                {shot.issues.length > 0 && (
                                  <span className='absolute inset-x-0 bottom-0 bg-amber-500/90 px-1 py-0.5 text-[11px] text-amber-950'>
                                    {describeIssues(shot.issues)}
                                  </span>
                                )}
                                <button
                                  type='button'
                                  aria-label='移除'
                                  className='absolute end-1 top-1 rounded-full bg-background/90 p-0.5'
                                  onClick={() => removeShot(shot)}
                                >
                                  <X className='size-3.5' />
                                </button>
                              </div>
                              <figcaption className='border-t bg-muted/30 p-1.5'>
                                <Select
                                  value={shot.studentId ?? UNBOUND_STUDENT}
                                  onValueChange={(v) =>
                                    rebindShot(
                                      shot.id,
                                      v === UNBOUND_STUDENT ? null : v
                                    )
                                  }
                                >
                                  <SelectTrigger
                                    aria-label={`归属学生：${shot.file.name}`}
                                    className='h-7 w-full text-xs'
                                  >
                                    <SelectValue
                                      placeholder={
                                        owner?.display_name ?? '未绑定'
                                      }
                                    />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value={UNBOUND_STUDENT}>
                                      未绑定
                                    </SelectItem>
                                    {activeStudents.map((s) => (
                                      <SelectItem key={s.id} value={s.id}>
                                        {studentLabel(s)}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </figcaption>
                            </figure>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className='grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6'>
                  {shots.map((shot) => (
                    <figure
                      key={shot.id}
                      className='relative overflow-hidden rounded-md border'
                    >
                      {shot.file.type.startsWith('image/') ? (
                        <img
                          src={shot.url}
                          alt={shot.file.name}
                          className='aspect-[3/4] w-full object-cover'
                        />
                      ) : (
                        <div className='flex aspect-[3/4] items-center justify-center bg-muted'>
                          <FilePlus2 className='size-8 text-muted-foreground' />
                        </div>
                      )}
                      {shot.issues.length > 0 && (
                        <figcaption className='absolute inset-x-0 bottom-0 bg-amber-500/90 px-1 py-0.5 text-[11px] text-amber-950'>
                          {describeIssues(shot.issues)}
                        </figcaption>
                      )}
                      <button
                        type='button'
                        aria-label='移除'
                        className='absolute end-1 top-1 rounded-full bg-background/90 p-0.5'
                        onClick={() => removeShot(shot)}
                      >
                        <X className='size-3.5' />
                      </button>
                    </figure>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <aside className='space-y-4'>
          {/* 收集汇总 + 缺交名单 */}
          {selectedClass && activeStudents.length > 0 && (
            <div className='space-y-3 rounded-lg border p-4'>
              <div className='flex items-center justify-between gap-2'>
                <h2 className='text-sm font-semibold'>收集汇总</h2>
                <span className='text-xs font-medium text-muted-foreground'>
                  已拍 {submittedStudents.length} 人 / 缺交{' '}
                  {missingStudents.length} 人
                </span>
              </div>
              {missingStudents.length > 0 ? (
                <div className='space-y-2'>
                  <div className='rounded-md bg-muted/50 p-2.5 text-xs leading-relaxed text-muted-foreground'>
                    <span className='font-medium text-foreground'>
                      缺交（{missingStudents.length} 人）：
                    </span>
                    {missingStudents.map((s) => s.display_name).join('、')}
                  </div>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    className='w-full'
                    onClick={copyMissingList}
                  >
                    <Copy /> 一键复制缺交名单
                  </Button>
                </div>
              ) : (
                <p className='rounded-md bg-emerald-50 p-2.5 text-xs text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'>
                  全班 {activeStudents.length} 人已全部收齐！
                </p>
              )}
            </div>
          )}

          {/* 批次配置与上传 */}
          <div className='space-y-3 rounded-lg border p-4'>
            {inheritedSubject && inheritedGrade ? (
              <div className='rounded-md border bg-muted/40 px-3 py-2 text-sm'>
                <div className='text-xs text-muted-foreground'>
                  学科与年级（自动继承自班级）
                </div>
                <div className='mt-0.5 font-medium'>
                  {gradeLabel(inheritedGrade)} ·{' '}
                  {subjectLabel(inheritedSubject)}
                </div>
              </div>
            ) : (
              <>
                {inheritedSubject && (
                  <div className='rounded-md border bg-muted/40 px-3 py-2 text-sm'>
                    <span className='text-xs text-muted-foreground'>
                      学科（继承自班级）：
                    </span>
                    <span className='font-medium'>
                      {subjectLabel(inheritedSubject)}
                    </span>
                  </div>
                )}
                {showSubjectSelect && (
                  <div className='space-y-2'>
                    <label
                      className='text-sm font-medium'
                      htmlFor='capture-subject'
                    >
                      学科
                    </label>
                    <Select
                      value={subject}
                      onValueChange={(v) => setSubject(v as SubjectId)}
                    >
                      <SelectTrigger id='capture-subject' className='w-full'>
                        <SelectValue placeholder='选择学科' />
                      </SelectTrigger>
                      <SelectContent>
                        {subjects.map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {inheritedGrade && (
                  <div className='rounded-md border bg-muted/40 px-3 py-2 text-sm'>
                    <span className='text-xs text-muted-foreground'>
                      年级（继承自班级）：
                    </span>
                    <span className='font-medium'>
                      {gradeLabel(inheritedGrade)}
                    </span>
                  </div>
                )}
                {showGradeSelect && (
                  <div className='space-y-2'>
                    <label
                      className='text-sm font-medium'
                      htmlFor='capture-grade'
                    >
                      年级
                    </label>
                    <Select
                      value={grade}
                      onValueChange={(v) => setGrade(v as GradeId)}
                    >
                      <SelectTrigger id='capture-grade' className='w-full'>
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
                )}
              </>
            )}

            <div className='space-y-2'>
              <label className='text-sm font-medium' htmlFor='capture-title'>
                作业名称（可选）
              </label>
              <input
                id='capture-title'
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder='例如：第 3 单元课时作业'
                className='flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm'
              />
            </div>

            <Button
              className='w-full'
              size='lg'
              disabled={
                !shots.length ||
                !effectiveSubject ||
                !effectiveGrade ||
                upload.isPending
              }
              onClick={() => upload.mutate()}
            >
              {upload.isPending ? (
                <Loader2 className='animate-spin' />
              ) : (
                <Sparkles />
              )}
              上传并批改{shots.length ? `（${shots.length} 张）` : ''}
            </Button>
            <p className='text-xs text-muted-foreground'>
              云端限频约 6 秒一张，上传后可以先离开页面，批完再回来看。
            </p>
          </div>
        </aside>
      </div>

      {/* 切换学生弹窗 */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle>切换学生</DialogTitle>
            <DialogDescription>
              按姓名或学号搜索，随时跳到任意学生补拍或续拍第二页。
            </DialogDescription>
          </DialogHeader>
          <div className='space-y-3'>
            <div className='relative'>
              <Search className='pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground' />
              <Input
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                placeholder='按姓名或学号搜索…'
                aria-label='搜索学生'
                className='ps-8'
              />
            </div>
            <div className='max-h-72 divide-y overflow-y-auto rounded-md border'>
              {filteredStudents.length === 0 ? (
                <p className='p-4 text-center text-sm text-muted-foreground'>
                  没有匹配的学生
                </p>
              ) : (
                filteredStudents.map((student) => {
                  const count = shotCountByStudent.get(student.id) ?? 0
                  const isCurrent = currentStudent?.id === student.id
                  const isSkipped = skippedIds.has(student.id) && count === 0
                  return (
                    <button
                      key={student.id}
                      type='button'
                      className={cn(
                        'flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm transition-colors hover:bg-accent',
                        isCurrent && 'bg-primary/10 font-medium'
                      )}
                      onClick={() => {
                        setCurrentStudentId(student.id)
                        setPickerOpen(false)
                      }}
                    >
                      <span>{studentLabel(student)}</span>
                      <span className='flex items-center gap-1.5'>
                        {count > 0 ? (
                          <Badge variant='secondary'>已拍 {count} 页</Badge>
                        ) : isSkipped ? (
                          <Badge variant='destructive'>已跳过</Badge>
                        ) : (
                          <Badge variant='outline'>未拍</Badge>
                        )}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 照片质量确认弹窗 */}
      {pending && (
        <div
          role='alertdialog'
          aria-label='照片质量提醒'
          className='fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4'
        >
          <div className='w-full max-w-sm space-y-3 rounded-lg bg-background p-4'>
            <img
              src={pending.url}
              alt='刚拍摄的照片'
              className='aspect-[3/4] w-full rounded border object-contain'
            />
            <div className='text-sm font-medium'>
              这张照片有问题：{describeIssues(pending.issues)}
            </div>
            <ul className='list-disc space-y-0.5 ps-5 text-xs text-muted-foreground'>
              {pending.issues.map((issue) => (
                <li key={issue}>{ISSUE_HINTS[issue]}</li>
              ))}
            </ul>
            <div className='flex gap-2'>
              <Button
                className='flex-1'
                onClick={() => {
                  URL.revokeObjectURL(pending.url)
                  setPending(null)
                }}
              >
                <RotateCcw /> 重拍
              </Button>
              <Button
                variant='outline'
                className='flex-1'
                onClick={() => keep(pending)}
              >
                <Check /> 仍然保留
              </Button>
            </div>
          </div>
        </div>
      )}
    </PageLayout>
  )
}
