import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  Download,
  FileDown,
  FileText,
  FolderArchive,
  Loader2,
  MessageSquareText,
  Printer,
  Send,
  Users,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ConfigDrawer } from '@/components/config-drawer'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { ThemeSwitch } from '@/components/theme-switch'
import {
  type ChecklistItem,
  type LearningReport,
  type ReportKnowledgePoint,
  gradingApi,
  gradingKey,
} from './api'
import { DraftDialog } from './drafts'
import { RichText } from './editor/rich-text'
import { byStudentZipUrl, downloadUrl } from './roster-api'
import { useFocusMode } from './use-focus-mode'

const WRONG_STUDENTS_PREVIEW_LIMIT = 10

const percent = (value: number | null) =>
  value === null ? '—' : `${(value * 100).toFixed(1)}%`

export function BatchReport({ batchId }: { batchId: string }) {
  useFocusMode()
  const report = useQuery({
    queryKey: gradingKey('report', batchId),
    queryFn: () => gradingApi.getReport(batchId),
  })
  const data = report.data
  const profileLabel = data
    ? [
        data.batch.grade_label,
        data.batch.subject_label,
        data.batch.task_type === 'essay' ? '作文' : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : ''

  return (
    <>
      <Header>
        <Button variant='ghost' size='sm' asChild>
          <Link to='/grading/$batchId' params={{ batchId }}>
            <ArrowLeft /> 返回批次
          </Link>
        </Button>
        <span className='truncate font-semibold'>
          学情报告 · {data?.batch.title ?? ''}
        </span>
        {profileLabel && (
          <Badge variant='secondary' className='shrink-0'>
            {profileLabel}
          </Badge>
        )}
        <div className='ms-auto flex flex-wrap items-center gap-2 print:hidden'>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size='sm'>
                <Send /> 发回学生{' '}
                <ChevronDown className='size-3.5 opacity-80' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-64'>
              {data?.batch.class_id && (
                <>
                  <DropdownMenuItem
                    onSelect={() => downloadUrl(byStudentZipUrl(batchId))}
                  >
                    <FolderArchive />
                    <div className='flex flex-col'>
                      <span className='font-medium'>
                        按学生打包批注图（推荐）
                      </span>
                      <span className='text-xs text-muted-foreground'>
                        按学生姓名分文件夹，方便单独发回
                      </span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem
                onSelect={() => downloadUrl(gradingApi.exportPdfUrl(batchId))}
              >
                <Printer />
                <div className='flex flex-col'>
                  <span>整班合并打印 PDF</span>
                  <span className='text-xs text-muted-foreground'>
                    合并为一份 PDF，适合统一打印发放
                  </span>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => downloadUrl(gradingApi.exportZipUrl(batchId))}
              >
                <Download />
                <div className='flex flex-col'>
                  <span>整批原图留痕包</span>
                  <span className='text-xs text-muted-foreground'>
                    按上传页序打包全部批注留痕图
                  </span>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {data && (
            <div className='flex items-center gap-1.5'>
              <DraftDialog
                kind='lessonPlan'
                batchId={batchId}
                trigger={
                  <Button size='sm' variant='outline'>
                    <BookOpen /> 讲评课教案
                  </Button>
                }
              />
              <DraftDialog
                kind='notice'
                batchId={batchId}
                trigger={
                  <Button size='sm' variant='outline'>
                    <MessageSquareText /> 家校通报
                  </Button>
                }
              />
            </div>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size='sm' variant='outline'>
                <Printer /> 打印 / 导出讲评单{' '}
                <ChevronDown className='size-3.5 opacity-70' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end' className='w-52'>
              <DropdownMenuItem onSelect={() => window.print()}>
                <Printer /> 打印讲评单
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() =>
                  downloadUrl(gradingApi.reportDownloadUrl(batchId, 'html'))
                }
              >
                <FileDown /> 离线网页版（HTML）
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  downloadUrl(gradingApi.reportDownloadUrl(batchId, 'markdown'))
                }
              >
                <FileText /> 文本版（Markdown）
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <ThemeSwitch />
          <ConfigDrawer />
          <ProfileDropdown />
        </div>
      </Header>
      <Main fixed fluid className='p-0'>
        <div className='min-h-0 flex-1 border-t'>
          {report.isLoading && (
            <div className='flex h-full items-center justify-center text-muted-foreground'>
              <Loader2 className='me-2 size-4 animate-spin' /> 生成学情报告…
            </div>
          )}
          {report.error && (
            <p className='p-6 text-sm text-destructive'>
              {report.error.message}
            </p>
          )}
          {data && (
            <ScrollArea className='h-full'>
              <article className='mx-auto max-w-4xl space-y-8 p-6'>
                <Summary report={data} />
                {data.essays.length > 0 && (
                  <Essays batchId={batchId} report={data} />
                )}
                <Checklist batchId={batchId} report={data} />
                <KnowledgePoints report={data} />
                <Recommendations report={data} />
                {data.teacher_comments.length > 0 && <Comments report={data} />}
                {(data.coverage.failed > 0 || data.coverage.pending > 0) && (
                  <Coverage report={data} />
                )}
                <p className='text-xs leading-relaxed text-muted-foreground'>
                  {data.scope}
                </p>
              </article>
            </ScrollArea>
          )}
        </div>
      </Main>
    </>
  )
}

const Section = ({
  title,
  note,
  children,
}: {
  title: string
  note?: string
  children: React.ReactNode
}) => (
  <section className='space-y-3'>
    <div className='flex flex-wrap items-baseline gap-x-3 gap-y-1'>
      <h2 className='text-lg font-semibold'>{title}</h2>
      {note && <span className='text-xs text-muted-foreground'>{note}</span>}
    </div>
    {children}
  </section>
)

function Summary({ report }: { report: LearningReport }) {
  const totals = report.totals
  const chips: [string, number | undefined, string][] = [
    ['题目', totals.questions, ''],
    ['作答', totals.answers, ''],
    ['正确', totals.correct, 'text-emerald-700 dark:text-emerald-400'],
    ['错误', totals.wrong, 'text-red-700 dark:text-red-400'],
    ['未判定', totals.unknown, 'text-amber-700 dark:text-amber-400'],
    ['已复核', report.review.reviewed, ''],
  ]
  return (
    <div className='rounded-lg border bg-muted/30 p-4'>
      <div className='flex flex-wrap items-center gap-6'>
        <div>
          <div className='text-xs text-muted-foreground'>已判定作答正确率</div>
          <div className='text-3xl font-semibold tabular-nums'>
            {percent(report.accuracy)}
          </div>
        </div>
        <p className='min-w-48 flex-1 text-sm leading-relaxed'>
          {report.summary}
        </p>
      </div>
      <div className='mt-3 flex flex-wrap gap-2 text-xs'>
        {chips.map(([label, value, tone]) => (
          <span
            key={label}
            className='rounded bg-background px-2 py-1 tabular-nums'
          >
            {label} <b className={tone}>{value ?? 0}</b>
          </span>
        ))}
      </div>
    </div>
  )
}

function Checklist({
  batchId,
  report,
}: {
  batchId: string
  report: LearningReport
}) {
  const items = report.review_checklist
  return (
    <Section
      title='讲评清单'
      note='按错误人数排序；错例截图取自学生作答区域，识别文本由 AI 提供'
    >
      {items.length === 0 ? (
        <p className='rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground'>
          {report.totals.questions
            ? '本次已判定作答未发现错答，无需安排讲评。'
            : '当前没有可分析的题目，先完成批改再生成讲评内容。'}
        </p>
      ) : (
        <ol className='space-y-4'>
          {items.map((item) => (
            <ChecklistRow key={item.rank} batchId={batchId} item={item} />
          ))}
        </ol>
      )}
    </Section>
  )
}

function ChecklistRow({
  batchId,
  item,
}: {
  batchId: string
  item: ChecklistItem
}) {
  const [showAllStudents, setShowAllStudents] = useState(false)
  const wrongStudents = item.wrong_students ?? []
  const hiddenCount = Math.max(
    0,
    wrongStudents.length - WRONG_STUDENTS_PREVIEW_LIMIT
  )
  const visibleStudents = showAllStudents
    ? wrongStudents
    : wrongStudents.slice(0, WRONG_STUDENTS_PREVIEW_LIMIT)

  return (
    <li className='space-y-3 rounded-lg border p-4'>
      <div className='flex flex-wrap items-start gap-2'>
        <span className='rounded bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground tabular-nums'>
          {item.rank}
        </span>
        <Link
          to='/grading/$batchId'
          params={{ batchId }}
          search={{ page: item.page_id }}
          title={item.image_name ? `原图：${item.image_name}` : undefined}
          className='font-medium hover:underline'
        >
          {item.reference}
        </Link>
        <span className='ms-auto text-xs tabular-nums'>
          错误 <b className='text-red-700 dark:text-red-400'>{item.wrong}</b> /{' '}
          {item.total} 份作答
        </span>
      </div>
      {item.title && (
        <p className='text-sm leading-relaxed'>
          <RichText text={item.title} />
        </p>
      )}
      <div className='flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground'>
        <span>
          知识点：
          {item.knowledge_points.length
            ? item.knowledge_points.join('、')
            : '无标签'}
        </span>
        {item.right_answer && (
          <span>
            参考答案：
            <RichText text={item.right_answer} />
          </span>
        )}
        {item.image_name && (
          <span className='ms-auto text-[11px] text-muted-foreground/55 print:hidden'>
            {item.image_name}
          </span>
        )}
      </div>
      {wrongStudents.length > 0 && (
        <div className='rounded-md border border-red-200/70 bg-red-50/50 px-3 py-2 dark:border-red-900/50 dark:bg-red-950/20'>
          <div className='mb-1.5 flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400'>
            <Users className='size-3.5' />
            <span>错题学生（{wrongStudents.length} 人）</span>
          </div>
          <div className='flex flex-wrap items-center gap-1.5'>
            {visibleStudents.map((student) => (
              <Badge
                key={`${student.student_id}-${student.page_id}`}
                variant='secondary'
                asChild
                className='border border-red-200/80 bg-background text-foreground hover:bg-red-100/70 dark:border-red-900/60 dark:hover:bg-red-950/50'
              >
                <Link
                  to='/classes/students/$studentId'
                  params={{ studentId: student.student_id }}
                >
                  {student.display_name}
                </Link>
              </Badge>
            ))}
            {hiddenCount > 0 && (
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='h-6 px-2 text-xs text-muted-foreground hover:text-foreground'
                onClick={() => setShowAllStudents((prev) => !prev)}
              >
                {showAllStudents ? '收起名单' : `展开其余 ${hiddenCount} 人`}
              </Button>
            )}
          </div>
        </div>
      )}
      {item.examples.length > 0 && (
        <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
          {item.examples.map((example) => {
            const studentName = example.student_name?.trim()
            const authorLabel = studentName
              ? `${studentName}：`
              : `作答 ${example.answer_index}：`
            return (
              <figure key={example.answer_index} className='space-y-1'>
                {example.crop ? (
                  <img
                    src={gradingApi.cropUrl(item.page_id, example.crop, 360)}
                    alt={`${item.reference} ${studentName || `作答${example.answer_index}`} 截图`}
                    className='aspect-[4/3] w-full rounded border bg-muted object-contain'
                    loading='lazy'
                  />
                ) : (
                  <div className='flex aspect-[4/3] items-center justify-center rounded border border-dashed text-[11px] text-muted-foreground'>
                    云端未返回位置
                  </div>
                )}
                <figcaption className='text-[11px] text-muted-foreground'>
                  <span className='font-medium text-foreground'>
                    {authorLabel}
                  </span>
                  {example.handwriting ? (
                    <RichText text={example.handwriting} />
                  ) : (
                    '（未识别）'
                  )}
                </figcaption>
              </figure>
            )
          })}
        </div>
      )}
    </li>
  )
}

function KnowledgePoints({ report }: { report: LearningReport }) {
  const points = report.knowledge_points
  const max = Math.max(1, ...points.map((p) => p.questions))
  return (
    <Section title='知识点本次表现' note='同题多份作答不重复；标签由 AI 提供'>
      {points.length === 0 ? (
        <p className='text-sm text-muted-foreground'>
          暂无知识点标签，待老师补充。
        </p>
      ) : (
        <ul className='space-y-2'>
          {points.map((point) => (
            <PointBar key={point.name} point={point} max={max} />
          ))}
        </ul>
      )}
      {report.untagged_questions.length > 0 && (
        <p className='text-xs text-muted-foreground'>
          标签待补充：{report.untagged_questions.join('、')}
        </p>
      )}
    </Section>
  )
}

function PointBar({
  point,
  max,
}: {
  point: ReportKnowledgePoint
  max: number
}) {
  return (
    <li className='grid gap-1 text-xs sm:grid-cols-[10rem_1fr] sm:items-center sm:gap-3'>
      <span className='truncate font-medium' title={point.name}>
        {point.name}
      </span>
      <div className='space-y-1'>
        <div className='flex h-2 overflow-hidden rounded bg-muted'>
          <div
            className='h-full bg-emerald-500/80'
            style={{ width: `${(point.correct / max) * 100}%` }}
          />
          <div
            className='h-full bg-red-500/80'
            style={{ width: `${(point.wrong / max) * 100}%` }}
          />
          <div
            className='h-full bg-amber-400/80'
            style={{ width: `${(point.unknown / max) * 100}%` }}
          />
        </div>
        <div className='flex flex-wrap gap-x-3 text-muted-foreground tabular-nums'>
          <span>正确 {point.correct}</span>
          <span>错误 {point.wrong}</span>
          <span>未判定 {point.unknown}</span>
          <span className='truncate' title={point.references.join('、')}>
            {point.references.join('、')}
          </span>
        </div>
      </div>
    </li>
  )
}

function Recommendations({ report }: { report: LearningReport }) {
  return (
    <Section title='讲评与订正建议'>
      <ol className='list-decimal space-y-1.5 ps-5 text-sm leading-relaxed'>
        {report.recommendations.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ol>
    </Section>
  )
}

function Comments({ report }: { report: LearningReport }) {
  return (
    <Section title='老师批语汇总'>
      <ul className='space-y-1.5 text-sm'>
        {report.teacher_comments.map((item) => (
          <li key={item.reference}>
            <span className='text-xs text-muted-foreground'>
              {item.reference}
            </span>
            ：{item.teacher_comment}
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Essays({
  batchId,
  report,
}: {
  batchId: string
  report: LearningReport
}) {
  return (
    <Section title='作文评分汇总' note='分数与等级为 AI 建议，以老师确认为准'>
      <ul className='grid gap-2 text-sm sm:grid-cols-2'>
        {report.essays.map((essay) => (
          <li
            key={essay.page_id + essay.reference}
            className='flex items-center justify-between gap-2 rounded border px-3 py-2'
          >
            <Link
              to='/grading/$batchId'
              params={{ batchId }}
              search={{ page: essay.page_id }}
              className='truncate hover:underline'
            >
              {essay.image_name || essay.reference}
            </Link>
            <span className='shrink-0 font-medium tabular-nums'>
              {essay.status !== 'done'
                ? '未完成'
                : essay.total != null && essay.full_score != null
                  ? `${essay.total}/${essay.full_score}`
                  : essay.level || '未评分'}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Coverage({ report }: { report: LearningReport }) {
  const pending = report.coverage.pages.filter((page) => page.status !== 'done')
  return (
    <Section
      title='未完成图片'
      note='失败或未完成的图片未纳入统计，补齐后请重新生成'
    >
      <ul className='space-y-1.5 text-sm'>
        {pending.map((page) => (
          <li key={page.reference} className='flex items-start gap-2'>
            <AlertTriangle className='mt-0.5 size-4 shrink-0 text-amber-600' />
            <span>
              {page.reference}（{page.image_name}）：{page.error || page.status}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  )
}
