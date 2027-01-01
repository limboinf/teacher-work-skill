import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Loader2,
  Save,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { PageLayout } from '@/components/layout/page-layout'
import {
  paperApi,
  paperKey,
  RULE_TYPE_LABELS,
  type Rule,
  type RuleType,
  type TemplateQuestion,
} from '../answer-key-api'
import { gradingApi, gradingKey } from '../api'

// 模板编辑：粘贴答案生成草稿，逐行修正答案、规则与分值，保存草稿后确认成不可变版本
export function PaperDetail({ paperId }: { paperId: string }) {
  const queryClient = useQueryClient()
  const paper = useQuery({
    queryKey: paperKey('detail', paperId),
    queryFn: () => paperApi.getPaper(paperId),
  })
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: paperKey('detail', paperId) })
  const [questions, setQuestions] = useState<TemplateQuestion[] | null>(null)
  const [paste, setPaste] = useState('')
  const [sourceBatch, setSourceBatch] = useState('')
  const batches = useQuery({
    queryKey: gradingKey('batches', 'answer-sheet'),
    queryFn: () => gradingApi.listBatches(),
  })
  const finished = (batches.data ?? []).filter((b) => b.done > 0)
  const parse = useMutation({
    mutationFn: () => paperApi.parseAnswers(paste),
    onSuccess: ({ slots }) => {
      if (!slots.length) {
        toast.error(
          '没有解析到答案，请检查格式：每行「题号 答案」，如「3 B」「(4) 0.5 m」'
        )
        return
      }
      setQuestions(
        slots.map((s) => ({
          question_id: `q_${Math.random().toString(36).slice(2, 10)}`,
          display_path: s.display_path,
          question_summary: '',
          expected_slots: 1,
          slots: [
            {
              slot_id: `s_${Math.random().toString(36).slice(2, 10)}`,
              accepted_answers: s.accepted_answers,
              rule: s.rule,
              scoring_mode: 'scored',
              max_score: '1',
            },
          ],
        }))
      )
      toast.success(`已解析 ${slots.length} 道题，请补题干摘要并核对规则`)
    },
    onError: (e) => toast.error(e.message),
  })
  const importBatch = useMutation({
    mutationFn: () => paperApi.importFromBatch(paperId, sourceBatch),
    onSuccess: async (version) => {
      setQuestions(version.template.questions.map(cloneQuestion))
      toast.success(
        `已从答案卷导入 ${version.template.questions.length} 道题，请核对规则`
      )
      await invalidate()
    },
    onError: (e) => toast.error(e.message),
  })
  const save = useMutation({
    mutationFn: () => paperApi.saveDraft(paperId, { questions: questions! }),
    onSuccess: async (version) => {
      toast.success(`草稿已保存（v${version.version_no}）`)
      await invalidate()
    },
    onError: (e) => toast.error(e.message),
  })
  const confirm = useMutation({
    mutationFn: (versionId: string) => paperApi.confirm(paperId, versionId),
    onSuccess: async (version) => {
      toast.success(`已确认 v${version.version_no}，可以绑定到批次了`)
      setQuestions(null)
      await invalidate()
    },
    onError: (e) => toast.error(e.message),
  })

  const data = paper.data
  const draft = data?.versions?.find((v) => v.state === 'draft')
  const rows: TemplateQuestion[] =
    questions ?? data?.latest_confirmed?.template.questions ?? []

  const update = (qi: number, patch: Partial<TemplateQuestion>) =>
    setQuestions((prev) => {
      const base = prev ?? data?.latest_confirmed?.template.questions ?? []
      return base.map((q, i) => (i === qi ? { ...q, ...patch } : q))
    })
  const updateSlot = (
    qi: number,
    patch: Partial<TemplateQuestion['slots'][number]>
  ) =>
    setQuestions((prev) => {
      const base = prev ?? data?.latest_confirmed?.template.questions ?? []
      return base.map((q, i) =>
        i === qi ? { ...q, slots: q.slots.map((s) => ({ ...s, ...patch })) } : q
      )
    })
  const addRow = () =>
    setQuestions((prev) => [
      ...(prev ?? data?.latest_confirmed?.template.questions ?? []),
      {
        question_id: `q_${Math.random().toString(36).slice(2, 10)}`,
        display_path: [String((prev ?? []).length + 1)],
        question_summary: '',
        expected_slots: 1,
        slots: [
          {
            slot_id: `s_${Math.random().toString(36).slice(2, 10)}`,
            accepted_answers: [''],
            rule: { type: 'text_set' },
            scoring_mode: 'scored',
            max_score: '1',
          },
        ],
      },
    ])
  const removeRow = (qi: number) =>
    setQuestions((prev) => (prev ?? []).filter((_, i) => i !== qi))

  return (
    <PageLayout
      title={data?.name ?? '试卷'}
      description={
        data
          ? `${data.edition ? `卷版 ${data.edition} · ` : ''}${
              data.latest_confirmed
                ? `当前已确认 v${data.latest_confirmed.version_no}`
                : '还没有确认版本'
            } · ${data.latest_confirmed?.template.questions.length ?? 0} 道题`
          : undefined
      }
      actions={
        <Button variant='outline' asChild>
          <Link to='/papers'>
            <ArrowLeft /> 所有试卷
          </Link>
        </Button>
      }
    >
      <Tabs defaultValue={questions ? 'edit' : 'view'}>
        <TabsList>
          <TabsTrigger value='view'>当前版本</TabsTrigger>
          <TabsTrigger value='edit'>
            {questions ? '编辑草稿' : '新建草稿'}
          </TabsTrigger>
        </TabsList>

        <TabsContent value='view' className='mt-4 space-y-3'>
          {!data?.latest_confirmed && (
            <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
              还没有确认版本。切到「新建草稿」粘贴答案开始。
            </p>
          )}
          {data?.latest_confirmed && (
            <QuestionTable
              questions={data.latest_confirmed.template.questions}
              readOnly
            />
          )}
          {data && data.versions && data.versions.length > 0 && (
            <section className='space-y-2'>
              <h2 className='text-sm font-semibold'>版本历史</h2>
              <ul className='divide-y rounded-lg border text-sm'>
                {data.versions
                  .slice()
                  .reverse()
                  .map((v) => (
                    <li
                      key={v.paper_version_id}
                      className='flex items-center justify-between gap-3 px-4 py-2'
                    >
                      <span className='flex items-center gap-2'>
                        v{v.version_no}
                        <Badge
                          variant={
                            v.state === 'confirmed' ? 'default' : 'secondary'
                          }
                        >
                          {v.state === 'confirmed' ? '已确认' : '草稿'}
                        </Badge>
                      </span>
                      <span className='text-xs text-muted-foreground'>
                        {(v.confirmed_at || v.created_at).replace('T', ' ')}
                      </span>
                    </li>
                  ))}
              </ul>
            </section>
          )}
        </TabsContent>

        <TabsContent value='edit' className='mt-4 space-y-4'>
          {!questions && (
            <div className='space-y-3 rounded-lg border bg-muted/30 p-4'>
              <Label
                htmlFor='paste-answers'
                className='flex items-center gap-2 text-sm'
              >
                <ClipboardPaste className='size-4' /> 粘贴答案（每行「题号
                答案」）
              </Label>
              <Textarea
                id='paste-answers'
                aria-label='粘贴答案'
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                rows={6}
                placeholder={'3 B\n4 0.5 m\n5 ACD\n二、3 对\n6 相等'}
              />
              <p className='text-xs text-muted-foreground'>
                规则类型会按答案形态自动猜（单选字母 / 判断词 / 数值 /
                文字），解析后可以逐行修改；也可以基于当前版本继续编辑。
              </p>
              <div className='flex flex-wrap gap-2'>
                <Button
                  onClick={() => parse.mutate()}
                  disabled={!paste.trim() || parse.isPending}
                >
                  {parse.isPending ? (
                    <Loader2 className='animate-spin' />
                  ) : (
                    <ClipboardPaste />
                  )}
                  解析为草稿
                </Button>
                {data?.latest_confirmed && (
                  <Button
                    variant='outline'
                    onClick={() =>
                      setQuestions(
                        data.latest_confirmed!.template.questions.map(
                          cloneQuestion
                        )
                      )
                    }
                  >
                    基于当前版本修改
                  </Button>
                )}
              </div>
            </div>
          )}

          {!questions && (
            <div className='space-y-2 rounded-lg border bg-muted/30 p-4'>
              <Label className='flex items-center gap-2 text-sm'>
                <Camera className='size-4' /> 从已识别的答案卷导入
              </Label>
              <p className='text-xs text-muted-foreground'>
                把标准答案卷拍照或上传成一个批次，批改完成后选它导入：题干和题号取自识别结果，每题手写内容成为认可答案。
              </p>
              <div className='flex flex-wrap gap-2'>
                <Select value={sourceBatch} onValueChange={setSourceBatch}>
                  <SelectTrigger aria-label='答案卷批次' className='w-72'>
                    <SelectValue placeholder='选择已批改完成的批次' />
                  </SelectTrigger>
                  <SelectContent>
                    {finished.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.title} · {b.done}/{b.total} 页
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  onClick={() => importBatch.mutate()}
                  disabled={!sourceBatch || importBatch.isPending}
                >
                  {importBatch.isPending ? (
                    <Loader2 className='animate-spin' />
                  ) : (
                    <Camera />
                  )}
                  导入为草稿
                </Button>
              </div>
            </div>
          )}

          {questions && (
            <>
              <QuestionTable
                questions={rows}
                onChange={update}
                onSlotChange={updateSlot}
                onRemove={removeRow}
              />
              <div className='flex flex-wrap items-center gap-2'>
                <Button variant='outline' onClick={addRow}>
                  加一题
                </Button>
                <div className='ms-auto flex gap-2'>
                  <Button variant='outline' onClick={() => setQuestions(null)}>
                    放弃
                  </Button>
                  <Button
                    onClick={() => save.mutate()}
                    disabled={save.isPending}
                  >
                    {save.isPending ? (
                      <Loader2 className='animate-spin' />
                    ) : (
                      <Save />
                    )}
                    保存草稿
                  </Button>
                  <Button
                    variant='outline'
                    disabled={!draft || confirm.isPending}
                    onClick={() =>
                      draft && confirm.mutate(draft.paper_version_id)
                    }
                    title={
                      draft
                        ? '确认后不可修改；之后的修改会形成新版本'
                        : '先保存草稿'
                    }
                  >
                    {confirm.isPending ? (
                      <Loader2 className='animate-spin' />
                    ) : (
                      <CheckCircle2 />
                    )}
                    确认版本{draft ? `（v${draft.version_no}）` : ''}
                  </Button>
                </div>
              </div>
              <p className='text-xs text-muted-foreground'>
                确认前会校验：每条认可答案都必须能被它自己的规则接受，计分题的分值非负。确认后的版本不可改，批次绑定的就是这个版本。
              </p>
            </>
          )}
        </TabsContent>
      </Tabs>
    </PageLayout>
  )
}

function cloneQuestion(q: TemplateQuestion): TemplateQuestion {
  return {
    ...q,
    slots: q.slots.map((s) => ({
      ...s,
      rule: {
        ...s.rule,
        accepted_answers: [...(s.rule.accepted_answers ?? s.accepted_answers)],
      },
      accepted_answers: [...s.accepted_answers],
    })),
  }
}

function QuestionTable({
  questions,
  readOnly,
  onChange,
  onSlotChange,
  onRemove,
}: {
  questions: TemplateQuestion[]
  readOnly?: boolean
  onChange?: (qi: number, patch: Partial<TemplateQuestion>) => void
  onSlotChange?: (
    qi: number,
    patch: Partial<TemplateQuestion['slots'][number]>
  ) => void
  onRemove?: (qi: number) => void
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className='w-24'>题号</TableHead>
          <TableHead>题干摘要</TableHead>
          <TableHead className='w-56'>认可答案（多个用 | 分隔）</TableHead>
          <TableHead className='w-36'>规则</TableHead>
          <TableHead className='w-24'>分值</TableHead>
          {onRemove && <TableHead className='w-12' />}
        </TableRow>
      </TableHeader>
      <TableBody>
        {questions.map((q, qi) => {
          const slot = q.slots[0]
          const rule = slot?.rule
          return (
            <TableRow key={q.question_id}>
              <TableCell>
                <Input
                  aria-label={`第 ${qi + 1} 题题号`}
                  value={q.display_path.join('.')}
                  readOnly={readOnly}
                  onChange={(e) =>
                    onChange?.(qi, {
                      display_path: e.target.value
                        .split(/[.、\s]+/)
                        .filter(Boolean),
                    })
                  }
                  className='h-8'
                />
              </TableCell>
              <TableCell>
                <Input
                  aria-label={`第 ${qi + 1} 题题干`}
                  value={q.question_summary}
                  readOnly={readOnly}
                  placeholder='题干前十几个字，用于和答卷对题'
                  onChange={(e) =>
                    onChange?.(qi, { question_summary: e.target.value })
                  }
                  className='h-8'
                />
              </TableCell>
              <TableCell>
                <Input
                  aria-label={`第 ${qi + 1} 题认可答案`}
                  value={slot?.accepted_answers.join(' | ') ?? ''}
                  readOnly={readOnly}
                  onChange={(e) =>
                    onSlotChange?.(qi, {
                      accepted_answers: e.target.value
                        .split('|')
                        .map((s) => s.trim()),
                      rule: {
                        ...(rule as Rule),
                        accepted_answers: e.target.value
                          .split('|')
                          .map((s) => s.trim()),
                      },
                    })
                  }
                  className='h-8'
                />
              </TableCell>
              <TableCell>
                {readOnly ? (
                  <span className='text-sm'>
                    {rule ? RULE_TYPE_LABELS[rule.type] : ''}
                  </span>
                ) : (
                  <Select
                    value={rule?.type ?? 'text_set'}
                    onValueChange={(v) => {
                      const type = v as RuleType
                      onSlotChange?.(qi, { rule: { ...(rule as Rule), type } })
                    }}
                  >
                    <SelectTrigger
                      aria-label={`第 ${qi + 1} 题规则`}
                      className='h-8'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(RULE_TYPE_LABELS).map(([key, label]) => (
                        <SelectItem key={key} value={key}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </TableCell>
              <TableCell>
                <Input
                  aria-label={`第 ${qi + 1} 题分值`}
                  value={slot?.max_score ?? ''}
                  readOnly={readOnly}
                  onChange={(e) =>
                    onSlotChange?.(qi, {
                      max_score: e.target.value,
                      rule: { ...(rule as Rule), max_score: e.target.value },
                    })
                  }
                  className='h-8'
                />
              </TableCell>
              {onRemove && (
                <TableCell>
                  <Button
                    variant='ghost'
                    size='sm'
                    onClick={() => onRemove(qi)}
                  >
                    删除
                  </Button>
                </TableCell>
              )}
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
