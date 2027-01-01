import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  Camera,
  Check,
  FilePlus2,
  ImagePlus,
  Loader2,
  RotateCcw,
  Sparkles,
  Video,
  VideoOff,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { identityKey, useAuthStore } from '@/stores/auth-store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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

export type Shot = {
  id: string
  file: File
  url: string
  issues: QualityIssue[]
}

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

// 作业收集的移动端入口：手机浏览器打开后直接对着作业本连拍，拍完整批上传
export function CaptureUpload({
  initialClassId,
}: { initialClassId?: string } = {}) {
  void initialClassId
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.auth.user)
  const idKey = identityKey(user)
  const [saved] = useState(() => readSavedPref(idKey))
  const [subject, setSubject] = useState<SubjectId | ''>(saved.subject ?? '')
  const [grade, setGrade] = useState<GradeId | ''>(saved.grade ?? '')
  const [title, setTitle] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [camera, setCamera] = useState<
    'idle' | 'starting' | 'on' | 'unavailable'
  >('idle')
  const [shots, setShots] = useState<Shot[]>([])
  const [pending, setPending] = useState<Shot | null>(null)
  const [flash, setFlash] = useState(false)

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
  }

  const takePhoto = async () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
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
      })
    }
    if (!incoming.length) return
    setShots((prev) => [...prev, ...incoming])
    const flagged = incoming.filter((shot) => shot.issues.length)
    if (flagged.length)
      toast.warning(
        `${flagged.length} 张照片有质量问题，缩略图上已标出，建议重拍`
      )
  }

  const upload = useMutation({
    mutationFn: () => {
      if (!subject || !grade) throw new Error('请先选择学科和年级')
      return gradingApi.createBatch({
        files: shots.map((shot) => shot.file),
        title,
        subject,
        grade,
        taskType: 'general',
      })
    },
    onSuccess: ({ id }) => {
      try {
        localStorage.setItem(
          prefStorageKey(idKey),
          JSON.stringify({ subject, grade, taskType: 'general' })
        )
      } catch {
        /* 浏览器禁用存储时静默降级 */
      }
      navigate({ to: '/grading/$batchId', params: { batchId: id } })
    },
    onError: (e) => toast.error(e.message),
  })

  const warnCount = shots.filter((shot) => shot.issues.length).length

  return (
    <PageLayout
      title='拍照上传'
      description='用手机对着作业本连拍，拍完成批上传批改。每张照片会先检查模糊、过暗、倾斜和缺角。'
      actions={
        <Button variant='outline' asChild>
          <Link to='/grading'>返回作业批改</Link>
        </Button>
      }
    >
      <div className='grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]'>
        <div className='space-y-4'>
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
            <span>可一次选中多张；PDF 会自动拆成单页。</span>
          </div>

          {shots.length > 0 && (
            <div className='space-y-2'>
              <div className='flex items-center gap-2 text-sm'>
                <span className='font-medium'>已拍 {shots.length} 张</span>
                {warnCount > 0 && (
                  <Badge variant='destructive'>{warnCount} 张建议重拍</Badge>
                )}
              </div>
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
                      onClick={() => {
                        URL.revokeObjectURL(shot.url)
                        setShots((prev) => prev.filter((s) => s.id !== shot.id))
                      }}
                    >
                      <X className='size-3.5' />
                    </button>
                  </figure>
                ))}
              </div>
            </div>
          )}
        </div>

        <aside className='space-y-3 rounded-lg border p-4'>
          <div className='space-y-2'>
            <label className='text-sm font-medium' htmlFor='capture-subject'>
              学科
            </label>
            <Select
              value={subject || undefined}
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
          <div className='space-y-2'>
            <label className='text-sm font-medium' htmlFor='capture-grade'>
              年级
            </label>
            <Select
              value={grade || undefined}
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
            disabled={!shots.length || !subject || !grade || upload.isPending}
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
        </aside>
      </div>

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
              <Button className='flex-1' onClick={() => setPending(null)}>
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
