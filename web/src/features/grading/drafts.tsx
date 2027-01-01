import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { gradingApi } from './api'
import {
  copyText,
  DRAFT_STYLE_LABELS,
  type Draft,
  type DraftStyle,
  teachingApi,
  teachingKey,
} from './teaching-api'

type Kind = 'notice' | 'message' | 'lessonPlan'

const COPY: Record<
  Kind,
  { title: string; description: string; button: string }
> = {
  notice: {
    title: '班级通报草稿',
    description:
      '按本次作业的完成情况、得分率与薄弱知识点生成家长群通报。默认不点名未交学生；只生成草稿，由你复制后自行发送。',
    button: '生成通报',
  },
  message: {
    title: '个别沟通草稿',
    description:
      '只引用这位学生自己的作答证据：近期得分率、薄弱知识点和最近的错题。只生成草稿，由你复制后自行发送。',
    button: '生成沟通草稿',
  },
  lessonPlan: {
    title: '讲评课教案草稿',
    description:
      '基于讲评清单与薄弱知识点生成教案：目标、重难点、学情分析、教学过程（含时间分配）、板书与作业。生成后自动存入「我的资料」。',
    button: '生成教案',
  },
}

// 家校沟通 / 讲评课教案草稿：选风格 → 生成 → 可改 → 复制；每份草稿自动沉淀到「我的资料」
export function DraftDialog({
  kind,
  trigger,
  batchId,
  studentId,
}: {
  kind: Kind
  trigger: React.ReactNode
  batchId?: string
  studentId?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className='sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>{COPY[kind].title}</DialogTitle>
          <DialogDescription>{COPY[kind].description}</DialogDescription>
        </DialogHeader>
        {open && (
          <DraftPanel
            kind={kind}
            batchId={batchId}
            studentId={studentId}
            onDone={() => setOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function DraftPanel({
  kind,
  batchId,
  studentId,
  onDone,
}: {
  kind: Kind
  batchId?: string
  studentId?: string
  onDone: () => void
}) {
  const queryClient = useQueryClient()
  const options = useQuery({
    queryKey: teachingKey('options'),
    queryFn: gradingApi.getOptions,
  })
  const styles = (
    options.data as { draft_styles?: Record<string, string> } | undefined
  )?.draft_styles
  const llmAvailable = Boolean(
    (options.data as { llm_available?: boolean } | undefined)?.llm_available
  )
  const [style, setStyle] = useState<DraftStyle>('warm')
  const [duration, setDuration] = useState(40)
  const [includePraise, setIncludePraise] = useState(true)
  const [includeMissing, setIncludeMissing] = useState(false)
  const [polish, setPolish] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [text, setText] = useState('')

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: teachingKey('materials') })
  const generate = useMutation({
    mutationFn: async () => {
      const body = {
        style,
        include_praise: includePraise,
        include_missing_names: includeMissing,
        polish,
        duration,
      }
      if (kind === 'notice' && batchId) return teachingApi.notice(batchId, body)
      if (kind === 'message' && studentId)
        return teachingApi.studentMessage(studentId, body)
      if (kind === 'lessonPlan' && batchId)
        return teachingApi.lessonPlan(batchId, { duration, polish })
      throw new Error('缺少批次或学生')
    },
    onSuccess: (out) => {
      setDraft(out)
      setText(out.text)
      invalidate()
    },
    onError: (e: { message: string }) => toast.error(e.message),
  })
  const save = useMutation({
    mutationFn: () =>
      teachingApi.updateMaterial(draft!.material_id, { body: text }),
    onSuccess: async () => {
      toast.success('修改已保存到「我的资料」')
      if (draft) setDraft({ ...draft, text })
      await invalidate()
    },
    onError: (e: { message: string }) => toast.error(e.message),
  })
  const copy = async () => {
    const ok = await copyText(text)
    toast[ok ? 'success' : 'error'](
      ok ? '已复制，去粘贴发送吧' : '复制失败，请手动选择文本复制'
    )
  }

  return (
    <div className='space-y-4'>
      {!draft && (
        <div className='space-y-4'>
          {kind !== 'lessonPlan' && (
            <div className='space-y-2'>
              <Label>风格</Label>
              <Select
                value={style}
                onValueChange={(v) => setStyle(v as DraftStyle)}
              >
                <SelectTrigger aria-label='草稿风格' className='w-full'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(DRAFT_STYLE_LABELS).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {styles?.[key] ?? label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {kind === 'lessonPlan' && (
            <div className='space-y-2'>
              <Label htmlFor='lesson-duration'>课时长度（分钟）</Label>
              <Input
                id='lesson-duration'
                type='number'
                min={10}
                max={120}
                step={5}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className='w-32'
              />
            </div>
          )}
          {kind === 'notice' && (
            <div className='space-y-2 text-sm'>
              <label className='flex items-center gap-2'>
                <Checkbox
                  checked={includePraise}
                  onCheckedChange={(v) => setIncludePraise(Boolean(v))}
                />
                带上全对学生的表扬名单
              </label>
              <label className='flex items-center gap-2'>
                <Checkbox
                  checked={includeMissing}
                  onCheckedChange={(v) => setIncludeMissing(Boolean(v))}
                />
                点名未交学生（群里公开点名请谨慎）
              </label>
            </div>
          )}
          {llmAvailable && (
            <label className='flex items-center gap-2 text-sm'>
              <Checkbox
                checked={polish}
                onCheckedChange={(v) => setPolish(Boolean(v))}
              />
              用 LLM 润色措辞（保留数字与事实）
            </label>
          )}
          <Button
            onClick={() => generate.mutate()}
            disabled={generate.isPending}
          >
            {generate.isPending ? <Loader2 className='animate-spin' /> : null}
            {COPY[kind].button}
          </Button>
        </div>
      )}

      {draft && (
        <>
          {(draft.weak_points?.length || draft.tree) && (
            <div className='flex flex-wrap items-center gap-1 text-xs'>
              <span className='text-muted-foreground'>涉及知识点：</span>
              {(draft.knowledge_points ?? draft.weak_points ?? []).map((p) => (
                <Badge
                  key={p}
                  variant='secondary'
                  title={draft.tree?.[p]?.path ?? ''}
                >
                  {p}
                </Badge>
              ))}
            </div>
          )}
          <Textarea
            aria-label='草稿内容'
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={Math.min(24, Math.max(8, text.split('\n').length + 1))}
            className='max-h-96'
          />
          <p className='text-xs text-muted-foreground'>
            已自动存入「我的资料」{draft.polished ? '（已 LLM 润色）' : ''}
            。系统不会代发，请复制后自行发送。
          </p>
          <DialogFooter className='gap-2 sm:justify-between'>
            <Button variant='outline' onClick={() => setDraft(null)}>
              <RefreshCw /> 重新生成
            </Button>
            <div className='flex gap-2'>
              <Button
                variant='outline'
                onClick={() => save.mutate()}
                disabled={save.isPending || text === draft.text}
              >
                {save.isPending ? <Loader2 className='animate-spin' /> : null}
                保存修改
              </Button>
              <Button onClick={copy}>复制</Button>
              <Button variant='secondary' onClick={onDone}>
                关闭
              </Button>
            </div>
          </DialogFooter>
        </>
      )}
    </div>
  )
}
