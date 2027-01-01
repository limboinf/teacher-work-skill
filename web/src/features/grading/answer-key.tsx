import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileCheck2,
  Loader2,
  Play,
  RefreshCw,
  Users,
} from 'lucide-react'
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
import {
  answerKeyApi,
  matchReasonText,
  paperApi,
  paperKey,
  reasonText,
  statusLabel,
  type Preview,
} from './answer-key-api'
import { gradingKey, type Batch } from './api'

type Step = 'group' | 'preview' | 'done'

// 批次里的「标准答案批改」：归组 → 绑定模板 → 预览影响 → 发布
export function AnswerKeyDialog({
  batch,
  pages,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  batch: Batch
  pages: Batch['pages']
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!hideTrigger && (
        <DialogTrigger asChild>
          <Button
            size='sm'
            variant='outline'
            title='同一套卷子批全班：绑定标准答案，本地规则判分'
          >
            <FileCheck2 /> 标准答案
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className='sm:max-w-4xl'>
        <DialogHeader>
          <DialogTitle>标准答案批改</DialogTitle>
          <DialogDescription>
            「{batch.title}
            」：先把答卷按学生归组（一人多页算一份），绑定一个已确认的答案模板，预览影响后发布。
            规则判分只用已有识别结果，不请求云端；有歧义的作答进入复核，老师已判的不会被覆盖。
          </DialogDescription>
        </DialogHeader>
        {open && <Panel batchId={batch.id} batch={batch} pages={pages} />}
      </DialogContent>
    </Dialog>
  )
}

function Panel({
  batchId,
  batch,
  pages,
}: {
  batchId: string
  batch: Batch
  pages: Batch['pages']
}) {
  const queryClient = useQueryClient()
  const [step, setStep] = useState<Step>(
    batch.grading_run_id ? 'done' : 'group'
  )
  // 绑定后先把版本传给下一步，父级 batch 刷新前也能直接预览
  const [boundVersion, setBoundVersion] = useState<string | null>(
    batch.paper_version_id ?? null
  )
  const refresh = async () => {
    await queryClient.invalidateQueries({
      queryKey: gradingKey('batch', batchId),
    })
    await queryClient.invalidateQueries({ queryKey: ['grading'] })
  }

  return (
    <div className='space-y-4'>
      <ol className='flex flex-wrap gap-2 text-xs'>
        {(['group', 'preview', 'done'] as Step[]).map((s, i) => (
          <li key={s}>
            <Badge variant={step === s ? 'default' : 'outline'}>
              {i + 1}.{' '}
              {s === 'group'
                ? '归组并绑定模板'
                : s === 'preview'
                  ? '预览影响并发布'
                  : '当前结果'}
            </Badge>
          </li>
        ))}
      </ol>
      {step === 'group' && (
        <GroupStep
          batchId={batchId}
          batch={batch}
          pages={pages}
          onBound={(paperVersionId) => {
            setBoundVersion(paperVersionId)
            setStep('preview')
            refresh()
          }}
        />
      )}
      {step === 'preview' && (
        <PreviewStep
          batchId={batchId}
          batch={batch}
          initialTarget={boundVersion}
          onPublished={() => {
            setStep('done')
            refresh()
          }}
          onBack={() => setStep('group')}
        />
      )}
      {step === 'done' && (
        <CurrentResult batchId={batchId} onRegrade={() => setStep('preview')} />
      )}
    </div>
  )
}

// ---- 第 1 步：归组 + 绑定 ----

function GroupStep({
  batchId,
  batch,
  pages,
  onBound,
}: {
  batchId: string
  batch: Batch
  pages: Batch['pages']
  onBound: (paperVersionId: string) => void
}) {
  const queryClient = useQueryClient()
  const subs = useQuery({
    queryKey: gradingKey('answer-key', 'submissions', batchId),
    queryFn: () => answerKeyApi.submissions(batchId),
  })
  const papers = useQuery({
    queryKey: paperKey('list'),
    queryFn: paperApi.listPapers,
  })
  const confirmed = (papers.data ?? []).filter((p) => p.confirmed_versions > 0)
  const [version, setVersion] = useState<string>(batch.paper_version_id ?? '')
  const [groups, setGroups] = useState<
    { label: string; page_ids: string[] }[] | null
  >(null)
  const allBoundToStudents =
    pages.length > 0 && pages.every((p) => Boolean(p.student_id))
  const [groupExpanded, setGroupExpanded] = useState(false)
  const showGroupDetails = !allBoundToStudents || groupExpanded
  const rows = groups ?? subs.data?.suggested ?? []
  const grouped = new Set(rows.flatMap((g) => g.page_ids))
  const ungrouped = pages.filter((p) => !grouped.has(p.id))
  const mergedCount =
    rows.length ||
    (subs.isLoading
      ? new Set(pages.map((p) => p.student_id).filter(Boolean)).size
      : 0)

  const group = useMutation({
    mutationFn: () => answerKeyApi.group(batchId, rows),
    onSuccess: async () => {
      toast.success(`已归为 ${rows.length} 份答卷`)
      await queryClient.invalidateQueries({
        queryKey: gradingKey('answer-key', 'submissions', batchId),
      })
    },
    onError: (e) => toast.error(e.message),
  })
  const bind = useMutation({
    mutationFn: async () => {
      if (!rows.length) throw new Error('请先归组答卷')
      await answerKeyApi.group(batchId, rows)
      return answerKeyApi.bind(batchId, version)
    },
    onSuccess: async (res) => {
      toast.success('已绑定答案模板，可以预览影响了')
      onBound(res.paper_version_id)
    },
    onError: (e) => toast.error(e.message),
  })
  const isCurrent = (pv: string | null | undefined) =>
    Boolean(
      pv && confirmed.some((p) => p.latest_confirmed?.paper_version_id === pv)
    )

  return (
    <div className='space-y-4'>
      {allBoundToStudents && (
        <div className='flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-sm text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'>
          <CheckCircle2 className='size-4 shrink-0 text-emerald-600 dark:text-emerald-400' />
          <span>
            已按学生名单自动合并为 {mergedCount}{' '}
            份答卷（一人多页已自动归为一份）
          </span>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='ms-auto h-7 px-2 text-xs text-emerald-900 hover:bg-emerald-100/80 dark:text-emerald-200 dark:hover:bg-emerald-900/60'
            onClick={() => setGroupExpanded((prev) => !prev)}
          >
            {groupExpanded ? (
              <>
                <ChevronUp className='size-3.5' /> 收起归组明细
              </>
            ) : (
              <>
                <ChevronDown className='size-3.5' /> 展开调整归组
              </>
            )}
          </Button>
        </div>
      )}

      {showGroupDetails && (
        <section className='space-y-2'>
          <h3 className='flex items-center gap-2 text-sm font-semibold'>
            <Users className='size-4' /> 答卷归组（{rows.length} 份）
          </h3>
          <p className='text-xs text-muted-foreground'>
            按文件名前缀自动建议：前缀相同且带页码的算同一学生的多页。重名文件不会合并；解散后可把页面移入另一份答卷。
          </p>
          {rows.length > 0 ? (
            <ul className='divide-y rounded-lg border text-sm'>
              {rows.map((g, i) => (
                <li
                  key={g.label + i}
                  className='flex flex-wrap items-center gap-2 px-3 py-2'
                >
                  <span className='font-medium'>{g.label}</span>
                  <span className='text-xs text-muted-foreground'>
                    {g.page_ids.length} 页：
                    {g.page_ids
                      .map((id) => pages.find((p) => p.id === id)?.name)
                      .filter(Boolean)
                      .join('、')}
                  </span>
                  <Button
                    variant='ghost'
                    size='sm'
                    className='ms-auto'
                    onClick={() => setGroups(rows.filter((_, j) => j !== i))}
                  >
                    解散
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-sm text-muted-foreground'>
              还没有归组建议，点「重新生成建议」。
            </p>
          )}
          {ungrouped.length > 0 && (
            <div className='space-y-1 text-xs text-amber-700 dark:text-amber-400'>
              <p>未归组的页面不参与判分，可移入某份答卷：</p>
              <ul className='space-y-1'>
                {ungrouped.map((p) => (
                  <li key={p.id} className='flex flex-wrap items-center gap-2'>
                    <span>{p.name}</span>
                    {rows.length > 0 && (
                      <select
                        aria-label={`把 ${p.name} 移入答卷`}
                        className='rounded border bg-background px-2 py-1 text-xs'
                        value=''
                        onChange={(e) =>
                          setGroups(
                            rows.map((g) =>
                              g.label === e.target.value
                                ? { ...g, page_ids: [...g.page_ids, p.id] }
                                : g
                            )
                          )
                        }
                      >
                        <option value=''>移入答卷…</option>
                        {rows.map((g, i) => (
                          <option key={g.label + i} value={g.label}>
                            {g.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className='flex flex-wrap gap-2'>
            <Button variant='outline' size='sm' onClick={() => setGroups(null)}>
              <RefreshCw /> 重新生成建议
            </Button>
            <Button
              size='sm'
              onClick={() => group.mutate()}
              disabled={!rows.length || group.isPending}
            >
              保存归组
            </Button>
          </div>
        </section>
      )}

      <section className='space-y-2'>
        <h3 className='text-sm font-semibold'>绑定答案模板</h3>
        <Select
          value={version}
          onValueChange={setVersion}
          disabled={papers.isLoading}
        >
          <SelectTrigger aria-label='答案模板' className='w-full'>
            <SelectValue
              placeholder={
                confirmed.length ? '选择已确认的模板版本' : '还没有已确认的模板'
              }
            />
          </SelectTrigger>
          <SelectContent>
            {confirmed.map((p) => (
              <SelectItem
                key={p.paper_id}
                value={p.latest_confirmed!.paper_version_id}
              >
                {p.name}
                {p.edition ? ` · ${p.edition}` : ''} · v
                {p.latest_confirmed!.version_no}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!isCurrent(version) && batch.paper_version_id && (
          <p className='text-xs text-muted-foreground'>
            当前绑定：{batch.paper_version_id}
          </p>
        )}
        {confirmed.length === 0 && papers.data && (
          <p className='text-xs text-muted-foreground'>
            先去「答案模板」页创建并确认一份模板。
          </p>
        )}
        <Button
          onClick={() => bind.mutate()}
          disabled={!version || subs.isLoading || bind.isPending}
        >
          {bind.isPending ? (
            <Loader2 className='animate-spin' />
          ) : (
            <FileCheck2 />
          )}
          绑定并继续
        </Button>
      </section>
    </div>
  )
}

// ---- 第 2 步：预览 + 发布 ----

function PreviewStep({
  batchId,
  batch,
  initialTarget,
  onPublished,
  onBack,
}: {
  batchId: string
  batch: Batch
  initialTarget: string | null
  onPublished: () => void
  onBack: () => void
}) {
  const papers = useQuery({
    queryKey: paperKey('list'),
    queryFn: paperApi.listPapers,
  })
  const [target, setTarget] = useState<string | null>(initialTarget)
  const [preview, setPreview] = useState<Preview | null>(null)
  const run = useMutation({
    mutationFn: () => answerKeyApi.preview(batchId, target),
    onSuccess: (p) => setPreview(p),
    onError: (e) => toast.error(e.message),
  })
  const publish = useMutation({
    mutationFn: () => answerKeyApi.publish(batchId, preview!.grading_run_id),
    onSuccess: (out) => {
      toast.success(
        out.unchanged
          ? '这个结果已经发布过'
          : `已发布，${out.pages_written} 页写回`
      )
      onPublished()
    },
    onError: (e) => {
      toast.error(e.message, { duration: 10000 })
      if ((e as { status?: number }).status === 409) run.mutate()
    },
  })
  const versions = (papers.data ?? [])
    .filter((p) => p.confirmed_versions > 0)
    .map((p) => ({
      id: p.latest_confirmed!.paper_version_id,
      label: `${p.name}${p.edition ? ` · ${p.edition}` : ''} · v${p.latest_confirmed!.version_no}`,
    }))

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-end gap-2'>
        <div className='min-w-56 flex-1 space-y-1'>
          <span className='text-xs text-muted-foreground'>目标模板版本</span>
          <Select value={target ?? ''} onValueChange={(v) => setTarget(v)}>
            <SelectTrigger aria-label='目标模板版本' className='w-full'>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {versions.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          onClick={() => run.mutate()}
          disabled={!target || run.isPending}
        >
          {run.isPending ? <Loader2 className='animate-spin' /> : <RefreshCw />}
          预览影响
        </Button>
        <Button variant='outline' onClick={onBack}>
          返回归组
        </Button>
      </div>

      {!preview && (
        <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
          点「预览影响」看看按这个模板判下来会怎样：多少人、多少空会变，有多少进入待复核。预览不会改动任何结果。
        </p>
      )}

      {preview && (
        <>
          <div className='grid gap-3 sm:grid-cols-4'>
            {[
              { label: '涉及答卷', value: preview.impact.submissions },
              { label: '作答空位', value: preview.impact.slots },
              {
                label: '规则判对 / 判错',
                value: `${preview.impact.counts.correct} / ${preview.impact.counts.wrong}`,
              },
              {
                label: '待复核 / 未作答',
                value: `${preview.impact.counts.pending_review} / ${preview.impact.counts.ungraded}`,
              },
            ].map((c) => (
              <div key={c.label} className='rounded-lg border p-3'>
                <div className='text-xs text-muted-foreground'>{c.label}</div>
                <div className='text-xl font-semibold'>{c.value}</div>
              </div>
            ))}
          </div>
          <p className='text-xs text-muted-foreground'>
            {preview.target_version_id !== batch.paper_version_id &&
              '目标模板版本与当前绑定不同，发布会把整批切到新版本。'}
            {preview.current_run_id && '已有一份生效结果，发布会整体替换它。'}
            老师已判定的 {preview.impact.teacher_overrides}{' '}
            处会保留老师的判定（与新规则冲突的会标为待重新确认）。
            {!preview.impact.complete &&
              ' 还有待复核或未作答项，暂不显示最终总分。'}
          </p>
          <SnapshotTable preview={preview} />
          <div className='flex justify-end gap-2'>
            <Button
              onClick={() => publish.mutate()}
              disabled={publish.isPending}
            >
              {publish.isPending ? (
                <Loader2 className='animate-spin' />
              ) : (
                <Play />
              )}
              发布判分结果
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

// ---- 第 3 步：当前结果 ----

function CurrentResult({
  batchId,
  onRegrade,
}: {
  batchId: string
  onRegrade: () => void
}) {
  const current = useQuery({
    queryKey: gradingKey('answer-key', 'current', batchId),
    queryFn: () => answerKeyApi.current(batchId),
  })
  const snap = current.data?.snapshot
  if (current.isLoading) {
    return (
      <p className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Loader2 className='size-4 animate-spin' /> 载入中…
      </p>
    )
  }
  if (!snap) {
    return (
      <div className='space-y-2'>
        <p className='text-sm text-muted-foreground'>还没有发布过判分结果。</p>
        <Button onClick={onRegrade}>去预览</Button>
      </div>
    )
  }
  return (
    <div className='space-y-3'>
      <p className='text-sm text-muted-foreground'>
        当前生效运行{' '}
        <span className='font-mono text-xs'>{snap.grading_run_id}</span> ·
        发布于 {(snap.published_at || '').replace('T', ' ')} · 模板版本{' '}
        <span className='font-mono text-xs'>{snap.paper_version_id}</span>
      </p>
      <SnapshotTable
        preview={{
          grading_run_id: snap.grading_run_id,
          input_digest: '',
          snapshot: snap.snapshot,
          impact: snap.impact,
          current_run_id: snap.grading_run_id,
          target_version_id: snap.paper_version_id,
        }}
      />
      <div className='flex justify-end'>
        <Button variant='outline' onClick={onRegrade}>
          <RefreshCw /> 修改模板后重新预览
        </Button>
      </div>
    </div>
  )
}

function SnapshotTable({ preview }: { preview: Preview }) {
  const [onlyIssues, setOnlyIssues] = useState(true)
  const items = preview.snapshot.items.filter(
    (i) =>
      !onlyIssues ||
      i.match_status !== 'matched' ||
      i.slots.some(
        (s) =>
          (s.rule_result.status !== 'correct' &&
            s.rule_result.status !== 'wrong') ||
          s.teacher_override
      )
  )
  return (
    <div className='space-y-2'>
      <label className='flex items-center gap-2 text-xs'>
        <input
          type='checkbox'
          checked={onlyIssues}
          onChange={(e) => setOnlyIssues(e.target.checked)}
        />
        只看待复核与老师判定（其余已由规则判对/判错）
      </label>
      <div className='max-h-80 overflow-auto rounded-lg border'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>答卷</TableHead>
              <TableHead className='w-20'>题号</TableHead>
              <TableHead>识别</TableHead>
              <TableHead className='w-24'>规则</TableHead>
              <TableHead className='w-20'>云端</TableHead>
              <TableHead>说明</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.flatMap((item) =>
              item.slots.map((slot, si) => (
                <TableRow
                  key={`${item.submission_id}-${item.question_id}-${si}`}
                >
                  <TableCell className='font-medium'>{item.label}</TableCell>
                  <TableCell>{item.display_path.join('.')}</TableCell>
                  <TableCell
                    className='max-w-48 truncate'
                    title={slot.recognized_text_raw}
                  >
                    {slot.recognized_text_raw || (
                      <span className='text-muted-foreground'>—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        slot.rule_result.status === 'correct'
                          ? 'default'
                          : slot.rule_result.status === 'wrong'
                            ? 'destructive'
                            : 'secondary'
                      }
                    >
                      {statusLabel(slot.rule_result.status)}
                    </Badge>
                    {slot.teacher_override && (
                      <Badge variant='outline' className='ms-1'>
                        老师已判
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className='text-xs text-muted-foreground'>
                    {slot.cloud_result?.status === 'correct'
                      ? '对'
                      : slot.cloud_result?.status === 'wrong'
                        ? '错'
                        : '—'}
                  </TableCell>
                  <TableCell className='text-xs text-muted-foreground'>
                    {item.match_status !== 'matched'
                      ? matchReasonText(item.match_reason)
                      : slot.rule_result.reason_code
                        ? reasonText(slot.rule_result.reason_code)
                        : slot.rule_result.normalized &&
                            slot.rule_result.normalized !==
                              slot.recognized_text_effective
                          ? `规范为 ${slot.rule_result.normalized}`
                          : ''}
                  </TableCell>
                </TableRow>
              ))
            )}
            {items.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className='text-center text-muted-foreground'
                >
                  没有待复核项。
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
