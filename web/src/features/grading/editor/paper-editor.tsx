import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Download,
  ListChecks,
  Loader2,
  Printer,
  Pin,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react'
import { toast } from 'sonner'
import { identityKey, useAuthStore } from '@/stores/auth-store'
import { printImage } from '@/lib/print'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import {
  ApiError,
  DEFAULT_MARK,
  type ErrorType,
  type GradeId,
  type MarkPlacement,
  type PageResult,
  type Verdict,
  type VerdictChange,
  gradingApi,
  gradingKey,
} from '../api'
import { PaperStage, type PaperStageHandle } from './paper-stage'
import { QuestionPanel } from './question-panel'
import {
  fmtScore,
  isHighConfidence,
  rememberComments,
  scoreOf,
} from './review-rules'
import { Toolbar } from './toolbar'
import { type ToolSettings, toolShortcuts } from './tools'
import { type Snapshot, useEditorState, verdictKey } from './use-editor-state'

// 导出图片时写在卷面右上角的作文分：老师确认的优先，其次 AI 建议分
const essayScoreText = (result: PageResult) => {
  const teacher = result.essay_review_teacher
  if (teacher?.status === 'done') {
    if (teacher.full_score != null && teacher.total != null)
      return `${teacher.total}/${teacher.full_score}`
    if (teacher.level) return teacher.level
  }
  const review = result.essay_review
  if (!review || review.status !== 'done') return undefined
  if (review.full_score != null && review.total != null)
    return `${review.total}/${review.full_score}`
  return review.level ?? undefined
}

// 补充发现一键落标：等老师在卷面上点一下放置位置
export type PendingTextRequest = { id: string; text: string }

export function PaperEditor({
  batchId,
  pageId,
  readOnly = false,
}: {
  batchId?: string
  pageId: string
  readOnly?: boolean
}) {
  const { data, error, isLoading } = useQuery({
    queryKey: gradingKey('result', pageId),
    queryFn: () => gradingApi.getResult(pageId),
  })

  if (isLoading) {
    return (
      <div className='flex h-full items-center justify-center text-muted-foreground'>
        <Loader2 className='me-2 size-4 animate-spin' /> 载入批改结果…
      </div>
    )
  }
  if (error || !data) {
    return (
      <div className='p-6 text-sm text-destructive'>
        {error?.message ?? '载入失败'}
      </div>
    )
  }
  // 版本变化即重建编辑器，撤销栈只属于一个已保存版本
  return (
    <EditorSession
      key={`${pageId}-${data.revision}`}
      batchId={batchId}
      result={data}
      readOnly={readOnly}
    />
  )
}

const draftKey = (pageId: string, revision: number) =>
  `grading-draft:${identityKey(useAuthStore.getState().auth.user)}:${pageId}:${revision}`

const defaultSettings: ToolSettings = {
  tool: 'select',
  color: '#d92d20',
  size: 6,
  stamp: 'check',
}

const SETTINGS_KEY = 'grading-toolbar-settings'

// 只持久化颜色和粗度，工具/印章每次进入都回到安全默认
function readSettings(): ToolSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return defaultSettings
    const saved = JSON.parse(raw) as Partial<ToolSettings>
    return {
      ...defaultSettings,
      color:
        typeof saved.color === 'string' ? saved.color : defaultSettings.color,
      size:
        typeof saved.size === 'number' && saved.size >= 1 && saved.size <= 16
          ? saved.size
          : defaultSettings.size,
    }
  } catch {
    return defaultSettings
  }
}

function readDraft(key: string): Snapshot | null {
  try {
    const raw = localStorage.getItem(key)
    // 兼容旧版草稿（没有 marks 字段）
    if (!raw) return null
    const draft = JSON.parse(raw) as Partial<Snapshot>
    return {
      items: draft.items ?? [],
      verdicts: draft.verdicts ?? {},
      marks: draft.marks ?? {},
      comments: draft.comments ?? {},
      confirms: draft.confirms ?? {},
      errorTypes: draft.errorTypes ?? {},
    }
  } catch {
    return null
  }
}

function EditorSession({
  batchId,
  result,
  readOnly,
}: {
  batchId?: string
  result: PageResult
  readOnly: boolean
}) {
  const page = result.pages[0]
  const questions = page.questions
  const queryClient = useQueryClient()
  const stageRef = useRef<PaperStageHandle>(null)
  const storageKey = draftKey(result.page_id, result.revision)

  const baseline = useMemo<Snapshot>(
    () => ({
      items: page.teacher_annotations ?? [],
      verdicts: {},
      marks: {},
      comments: {},
      confirms: {},
      errorTypes: {},
    }),
    [page.teacher_annotations]
  )
  const [restored] = useState(() => (readOnly ? null : readDraft(storageKey)))
  const editor = useEditorState(restored ?? baseline)
  const { snapshot } = editor

  const [settings, setSettingsState] = useState<ToolSettings>(() =>
    readOnly ? { ...defaultSettings, tool: 'hand' } : readSettings()
  )
  const setSettings = (
    next: ToolSettings | ((s: ToolSettings) => ToolSettings)
  ) => {
    setSettingsState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next
      try {
        localStorage.setItem(
          SETTINGS_KEY,
          JSON.stringify({ color: value.color, size: value.size })
        )
      } catch {
        // 存储不可用时静默降级，仅本次会话有效
      }
      return value
    })
  }
  const [showAi, setShowAi] = useState(true)
  const [showTeacher, setShowTeacher] = useState(true)
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null)
  // 窄屏和平板：题目面板收进右侧抽屉
  const [panelOpen, setPanelOpen] = useState(false)
  const [placeText, setPlaceText] = useState<PendingTextRequest | null>(null)
  const [saving, setSaving] = useState(false)
  const [changingGrade, setChangingGrade] = useState(false)

  const serverVerdict = (qi: number, ai: number): Verdict =>
    questions[qi]?.answers[ai]?.is_correct ?? null
  // 当前卷面上的判定：老师改判优先，其余沿用服务器结果
  const verdicts = useMemo(
    () =>
      questions.map((q, qi) =>
        q.answers.map((a, ai) => {
          const key = verdictKey(qi, ai)
          return key in snapshot.verdicts
            ? snapshot.verdicts[key]
            : a.is_correct
        })
      ),
    [questions, snapshot.verdicts]
  )
  const verdictOf = (qi: number, ai: number) => verdicts[qi]?.[ai] ?? null

  const verdictChanges = Object.entries(snapshot.verdicts)
    .map(([key, value]) => {
      const [qi, ai] = key.split('-').map(Number)
      return { question_index: qi, answer_index: ai, is_correct: value }
    })
    .filter(
      (c) => c.is_correct !== serverVerdict(c.question_index, c.answer_index)
    )

  const serverMark = (qi: number, ai: number) =>
    questions[qi]?.answers[ai]?.mark ?? DEFAULT_MARK
  const markOf = (qi: number, ai: number) =>
    snapshot.marks[verdictKey(qi, ai)] ?? serverMark(qi, ai)
  const sameMark = (a: MarkPlacement, b: MarkPlacement) =>
    a.dx === b.dx && a.dy === b.dy && a.hidden === b.hidden

  const markChanges = Object.entries(snapshot.marks)
    .map(([key, mark]) => {
      const [qi, ai] = key.split('-').map(Number)
      return { question_index: qi, answer_index: ai, ...mark }
    })
    .filter((c) => !sameMark(c, serverMark(c.question_index, c.answer_index)))

  // 批语：以服务器保存的为基线，只提交改过的
  const serverComment = (qi: number, ai: number) =>
    questions[qi]?.answers[ai]?.teacher_comment ?? ''
  const commentOf = (qi: number, ai: number) =>
    snapshot.comments[verdictKey(qi, ai)] ?? serverComment(qi, ai)
  const isConfirmed = (qi: number, ai: number) =>
    snapshot.confirms[verdictKey(qi, ai)] === true ||
    Boolean(questions[qi]?.answers[ai]?.reviewed)
  const commentChanges = Object.entries(snapshot.comments)
    .map(([key, text]) => {
      const [qi, ai] = key.split('-').map(Number)
      return { question_index: qi, answer_index: ai, teacher_comment: text }
    })
    .filter(
      (c) =>
        (c.teacher_comment ?? '').trim() !==
        serverComment(c.question_index, c.answer_index).trim()
    )
  // 改判、确认、批语合并成每处作答最多一条动作，后端一次事务落库
  const reviewChanges = (() => {
    const merged = new Map<string, VerdictChange>()
    const add = (key: string, change: VerdictChange) =>
      merged.set(key, { ...merged.get(key), ...change })
    for (const change of verdictChanges)
      add(verdictKey(change.question_index, change.answer_index), change)
    for (const key of Object.keys(snapshot.confirms)) {
      const [qi, ai] = key.split('-').map(Number)
      if (!questions[qi]?.answers[ai]?.reviewed)
        add(key, { question_index: qi, answer_index: ai, confirm: true })
    }
    for (const change of commentChanges)
      add(verdictKey(change.question_index, change.answer_index), change)
    for (const [key, value] of Object.entries(snapshot.errorTypes)) {
      const [qi, ai] = key.split('-').map(Number)
      if (value !== (questions[qi]?.answers[ai]?.error_type ?? null))
        add(key, { question_index: qi, answer_index: ai, error_type: value })
    }
    return [...merged.values()]
  })()

  const bulkConfirmable = questions.flatMap((q, qi) =>
    q.answers.flatMap((a, ai) => {
      const key = verdictKey(qi, ai)
      return a.reviewed || snapshot.confirms[key]
        ? []
        : isHighConfidence(a, verdictOf(qi, ai))
          ? [{ key, qi, ai }]
          : []
    })
  )
  const bulkConfirm = () =>
    editor.confirmMany(bulkConfirmable.map((item) => item.key))
  const confirm = (qi: number, ai: number) =>
    editor.confirmMany([verdictKey(qi, ai)])
  // 采纳 LLM 第二意见：就是一次普通改判，仍可撤销、仍保留 AI 原判
  const adoptLlm = (qi: number, ai: number) => {
    const verdict = questions[qi]?.answers[ai]?.llm_review?.verdict
    if (verdict !== undefined && verdict !== null) setVerdict(qi, ai, verdict)
  }

  // 画了又擦掉、改了又改回，都不算未保存
  const itemsChanged = useMemo(
    () => JSON.stringify(snapshot.items) !== JSON.stringify(baseline.items),
    [snapshot.items, baseline.items]
  )
  const dirty =
    reviewChanges.length > 0 || markChanges.length > 0 || itemsChanged

  useEffect(() => {
    if (restored) {
      toast.info('已恢复上次未保存的修改', {
        id: storageKey,
        action: { label: '丢弃', onClick: () => editor.reset(baseline) },
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 未保存的草稿留在本机，刷新或误关页面都能找回
  useEffect(() => {
    if (readOnly) return
    try {
      if (dirty) localStorage.setItem(storageKey, JSON.stringify(snapshot))
      else localStorage.removeItem(storageKey)
    } catch {
      // 浏览器禁用存储时只是失去草稿能力
    }
  }, [dirty, snapshot, storageKey, readOnly])

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const setVerdict = (qi: number, ai: number, value: Verdict) => {
    if (readOnly || verdictOf(qi, ai) === value) return
    editor.setVerdict(verdictKey(qi, ai), value)
  }
  const setErrorType = (qi: number, ai: number, value: ErrorType | null) => {
    if (readOnly) return
    editor.setErrorType(verdictKey(qi, ai), value)
  }
  // 错因：老师改过的优先，其余沿用服务器结果
  const errorTypeOf = (qi: number, ai: number): ErrorType | null =>
    verdictKey(qi, ai) in snapshot.errorTypes
      ? snapshot.errorTypes[verdictKey(qi, ai)]
      : (questions[qi]?.answers[ai]?.error_type ?? null)
  const setMark = (qi: number, ai: number, mark: MarkPlacement) => {
    if (readOnly || sameMark(markOf(qi, ai), mark)) return
    editor.setMark(verdictKey(qi, ai), mark)
  }
  const cycleVerdict = (qi: number, ai: number) => {
    const current = verdictOf(qi, ai)
    setVerdict(
      qi,
      ai,
      current === true
        ? 'partial'
        : current === 'partial'
          ? false
          : current === false
            ? null
            : true
    )
  }

  const save = async () => {
    if (readOnly || !dirty || saving) return
    setSaving(true)
    try {
      await gradingApi.saveCanvas(result.page_id, {
        expected_revision: result.revision,
        event_id: crypto.randomUUID(),
        annotations: snapshot.items,
        verdicts: reviewChanges,
        marks: markChanges,
      })
      if (commentChanges.length)
        rememberComments(commentChanges.map((c) => c.teacher_comment ?? ''))
      localStorage.removeItem(storageKey)
      toast.success('已保存，AI 原始判定已留痕')
      await queryClient.invalidateQueries({ queryKey: ['grading'] })
    } catch (e) {
      const message = e instanceof Error ? e.message : '保存失败'
      toast.error(
        message,
        e instanceof ApiError && e.status === 409
          ? { duration: 10000 }
          : undefined
      )
    } finally {
      setSaving(false)
    }
  }

  const exportName = `${result.name.replace(/\.[^.]+$/, '')}-批改`

  const exportPng = () => {
    const url = stageRef.current?.exportPng()
    if (!url) return
    const link = document.createElement('a')
    link.href = url
    link.download = `${exportName}.png`
    link.click()
  }

  const print = () => {
    const url = stageRef.current?.exportPng()
    if (url) printImage(url, exportName)
  }

  // 快捷键：工具字母、1/2/3 改判、撤销重做、保存
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === 'Escape' && placeText) {
      setPlaceText(null)
      return
    }
    if (readOnly) return
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement
    )
      return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault()
      save()
    } else if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) editor.redo()
      else editor.undo()
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault()
      editor.redo()
    } else if (!mod && toolShortcuts[e.key.toLowerCase()]) {
      setSettings((s) => ({ ...s, tool: toolShortcuts[e.key.toLowerCase()] }))
    } else if (!mod && selectedAnswer && ['1', '2', '3', '4'].includes(e.key)) {
      const [qi, ai] = selectedAnswer.split('-').map(Number)
      setVerdict(
        qi,
        ai,
        e.key === '1'
          ? true
          : e.key === '2'
            ? false
            : e.key === '3'
              ? 'partial'
              : null
      )
    }
  })
  useEffect(() => {
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const changeGrade = async (targetGrade: GradeId) => {
    if (readOnly || !batchId || changingGrade) return
    if (dirty) {
      toast.warning('当前页有未保存的修改，请先保存后再切换年级')
      return
    }
    setChangingGrade(true)
    try {
      const updated = await gradingApi.updateBatchProfile(batchId, {
        grade: targetGrade,
      })
      toast.success(
        `已切换为${updated.profile.grade_label}并本地重算规则（不重新计费）`
      )
      await queryClient.invalidateQueries({ queryKey: ['grading'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '切换年级失败')
    } finally {
      setChangingGrade(false)
    }
  }

  const panelProps = {
    readOnly,
    profile: result.profile,
    reviewSummary: result.review_summary,
    llmSummary: result.llm_summary,
    essayReview: result.essay_review,
    essayTeacher: result.essay_review_teacher,
    pageId: result.page_id,
    onPlaceText: (text: string) =>
      setPlaceText({ id: crypto.randomUUID(), text }),
    questions,
    verdictOf,
    markOf,
    commentOf,
    isConfirmed,
    bulkConfirmable: bulkConfirmable.length,
    selectedAnswer,
    onSetVerdict: setVerdict,
    onSetMark: setMark,
    onSetErrorType: setErrorType,
    errorTypeOf,
    onSetComment: (qi: number, ai: number, text: string) =>
      editor.setComment(verdictKey(qi, ai), text),
    onConfirm: confirm,
    onBulkConfirm: bulkConfirm,
    onAdoptLlm: adoptLlm,
    onChangeGrade: readOnly || !batchId ? undefined : changeGrade,
    changingGrade,
  }

  const counts = questions.reduce(
    (acc, q, qi) => {
      q.answers.forEach((a, ai) => {
        const v = verdictOf(qi, ai)
        acc[
          v === true
            ? 'correct'
            : v === false
              ? 'wrong'
              : v === 'partial'
                ? 'partial'
                : 'unknown'
        ] += 1
        if (a.needs_review && !(verdictKey(qi, ai) in snapshot.verdicts)) {
          acc.flagged += 1
        }
      })
      return acc
    },
    { correct: 0, wrong: 0, partial: 0, unknown: 0, flagged: 0 }
  )
  // 得分：有半对时才在标题栏显示
  const scoreTotal = questions.reduce(
    (sum, q, qi) =>
      sum +
      q.answers.reduce(
        (s, a, ai) => s + scoreOf(verdictOf(qi, ai)) * (a.full_score ?? 1),
        0
      ),
    0
  )
  const scoreFull = questions.reduce(
    (sum, q) => sum + q.answers.reduce((s, a) => s + (a.full_score ?? 1), 0),
    0
  )
  // 有半对时写在卷面右上角的红笔得分；作文分优先
  const half = (v: number) => Math.round(v * 2) / 2
  const scoreText = `${fmtScore(half(scoreTotal))}/${fmtScore(half(scoreFull))}`

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex flex-wrap items-center gap-3 border-b px-3 py-2'>
        <span className='max-w-56 truncate text-sm font-medium'>
          {result.name}
        </span>
        <div className='flex gap-2 text-xs'>
          <span className='rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-400'>
            对 {counts.correct}
          </span>
          <span className='rounded bg-red-500/15 px-1.5 py-0.5 text-red-700 dark:text-red-400'>
            错 {counts.wrong}
          </span>
          {counts.partial > 0 && (
            <span className='rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-700 dark:text-orange-400'>
              半对 {counts.partial}
            </span>
          )}
          {counts.partial > 0 && (
            <span className='rounded bg-muted px-1.5 py-0.5 text-foreground'>
              得分 {scoreText}
            </span>
          )}
          <span className='rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-400'>
            待定 {counts.unknown}
          </span>
          {counts.flagged > 0 && (
            <span className='rounded bg-orange-500/15 px-1.5 py-0.5 text-orange-700 dark:text-orange-300'>
              需复核 {counts.flagged}
            </span>
          )}
        </div>
        <div className='ms-auto flex flex-wrap items-center gap-3'>
          <Button
            size='sm'
            variant='outline'
            className='lg:hidden'
            onClick={() => setPanelOpen(true)}
          >
            <ListChecks /> 逐题列表
          </Button>
          <div className='flex items-center gap-1.5'>
            <Switch id='show-ai' checked={showAi} onCheckedChange={setShowAi} />
            <Label htmlFor='show-ai' className='text-xs'>
              AI 勾叉
            </Label>
          </div>
          <div className='flex items-center gap-1.5'>
            <Switch
              id='show-teacher'
              checked={showTeacher}
              onCheckedChange={setShowTeacher}
            />
            <Label htmlFor='show-teacher' className='text-xs'>
              {readOnly ? '老师笔迹' : '我的笔迹'}
            </Label>
          </div>
          {!readOnly && (
            <div className='flex'>
              <Button
                size='icon'
                variant='ghost'
                disabled={!editor.canUndo}
                onClick={editor.undo}
                aria-label='撤销'
              >
                <Undo2 />
              </Button>
              <Button
                size='icon'
                variant='ghost'
                disabled={!editor.canRedo}
                onClick={editor.redo}
                aria-label='重做'
              >
                <Redo2 />
              </Button>
            </div>
          )}
          <Button size='sm' variant='outline' onClick={exportPng}>
            <Download /> 导出图片
          </Button>
          <Button size='sm' variant='outline' onClick={print}>
            <Printer /> 打印
          </Button>
          {!readOnly && (
            <Button size='sm' onClick={save} disabled={!dirty || saving}>
              {saving ? <Loader2 className='animate-spin' /> : <Save />}
              {dirty ? '保存批改' : '已保存'}
            </Button>
          )}
        </div>
      </div>

      {placeText && (
        <div
          role='status'
          className='flex items-center gap-2 border-b bg-sky-500/10 px-3 py-1.5 text-xs text-sky-900 dark:text-sky-200'
        >
          <Pin className='size-3.5 shrink-0' />
          <span className='min-w-0 flex-1 truncate'>
            点击卷面放置标注：{placeText.text}
          </span>
          <button
            type='button'
            className='shrink-0 text-primary hover:underline'
            onClick={() => setPlaceText(null)}
          >
            取消（Esc）
          </button>
        </div>
      )}

      <div className='flex min-h-0 flex-1'>
        {!readOnly && <Toolbar settings={settings} onChange={setSettings} />}
        <div className='min-w-0 flex-1'>
          <PaperStage
            readOnly={readOnly}
            ref={stageRef}
            scoreText={
              essayScoreText(result) ??
              (counts.partial > 0 ? scoreText : undefined)
            }
            pendingTextRequest={placeText}
            onPendingTextHandled={() => setPlaceText(null)}
            imageUrl={gradingApi.imageUrl(result.page_id)}
            width={page.width}
            height={page.height}
            questions={questions}
            verdictOf={verdictOf}
            markOf={markOf}
            items={snapshot.items}
            settings={settings}
            showAi={showAi}
            showTeacher={showTeacher}
            selectedAnswer={selectedAnswer}
            onSelectAnswer={setSelectedAnswer}
            onCycleVerdict={cycleVerdict}
            onSetVerdict={setVerdict}
            onSetMark={setMark}
            onAddItem={editor.addItem}
            onReplaceItem={editor.replaceItem}
            onRemoveItems={editor.removeItems}
          />
        </div>
        <div className='hidden w-72 shrink-0 border-s lg:block 2xl:w-80'>
          <QuestionPanel {...panelProps} onSelect={setSelectedAnswer} />
        </div>
      </div>

      <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
        <SheetContent
          side='right'
          className='w-[88vw] gap-0 p-0 sm:max-w-sm lg:hidden'
        >
          <SheetHeader className='border-b'>
            <SheetTitle>逐题列表</SheetTitle>
            <SheetDescription>
              点一处作答，抽屉收起并在卷面上定位
            </SheetDescription>
          </SheetHeader>
          <div className='min-h-0 flex-1'>
            <QuestionPanel
              {...panelProps}
              onSelect={(key) => {
                setSelectedAnswer(key)
                setPanelOpen(false)
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
