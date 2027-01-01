import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  FileDown,
  FileText,
  Loader2,
  MessageSquareText,
  Printer,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { PageLayout } from '@/components/layout/page-layout'
import { gradingApi } from '../api'
import { DraftDialog } from '../drafts'
import { RichText } from '../editor/rich-text'
import {
  downloadUrl,
  mistakesUrl,
  percent,
  rosterApi,
  rosterKey,
  type Mistake,
} from '../roster-api'

// 学生个人学情档案：跨批次正确率、缺交记录、知识点掌握与错题本
export function StudentProfilePage({ studentId }: { studentId: string }) {
  const profile = useQuery({
    queryKey: rosterKey('profile', studentId),
    queryFn: () => rosterApi.studentProfile(studentId),
  })
  const student = profile.data?.student
  const missingBatches = profile.data?.missing_batches ?? []
  const hasMistakes = Boolean(profile.data?.mistakes.length)
  const summaryCards = profile.data
    ? [
        { label: '作业次数', value: profile.data.totals.batches, alert: false },
        { label: '作答题数', value: profile.data.totals.answers, alert: false },
        { label: '错题数', value: profile.data.totals.wrong, alert: false },
        {
          label: '总体正确率',
          value: percent(profile.data.totals.accuracy),
          alert: false,
        },
        ...(missingBatches.length > 0
          ? [
              {
                label: '缺交次数',
                value: missingBatches.length,
                alert: true,
              },
            ]
          : []),
      ]
    : []

  return (
    <PageLayout
      title={student ? `${student.display_name} 的学情档案` : '学情档案'}
      description={
        student
          ? [
              student.class_name,
              `${profile.data?.totals.batches ?? 0} 次作业`,
              missingBatches.length > 0
                ? `缺交 ${missingBatches.length} 次`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined
      }
      actions={
        <>
          <Button variant='outline' asChild>
            <Link
              to='/classes/$classId'
              params={{ classId: student?.class_id ?? '' }}
            >
              <ArrowLeft /> 返回班级
            </Link>
          </Button>
          {student && (
            <>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant='outline'>
                    <FileDown /> 导出错题本{' '}
                    <ChevronDown className='size-3.5 opacity-70' />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end' className='w-60'>
                  <DropdownMenuItem
                    disabled={!hasMistakes}
                    onSelect={() => downloadUrl(mistakesUrl(student.id, 'pdf'))}
                  >
                    <Printer />
                    <div className='flex flex-col'>
                      <span className='font-medium'>打印版错题本（PDF）</span>
                      <span className='text-xs text-muted-foreground'>
                        {hasMistakes
                          ? '适合打印发给学生订正'
                          : '暂无错题可打印'}
                      </span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      downloadUrl(mistakesUrl(student.id, 'html'))
                    }
                  >
                    <FileText />
                    <div className='flex flex-col'>
                      <span>离线网页版（HTML）</span>
                      <span className='text-xs text-muted-foreground'>
                        浏览器打开或发给家长查看
                      </span>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <DraftDialog
                kind='message'
                studentId={student.id}
                trigger={
                  <Button>
                    <MessageSquareText /> 家校沟通草稿
                  </Button>
                }
              />
            </>
          )}
        </>
      }
    >
      {profile.isLoading && (
        <p className='flex items-center gap-2 text-sm text-muted-foreground'>
          <Loader2 className='size-4 animate-spin' /> 载入中…
        </p>
      )}
      {profile.error && (
        <p className='text-sm text-destructive'>{profile.error.message}</p>
      )}
      {profile.data && (
        <div className='space-y-6'>
          <div
            className={
              missingBatches.length > 0
                ? 'grid gap-3 sm:grid-cols-5'
                : 'grid gap-3 sm:grid-cols-4'
            }
          >
            {summaryCards.map((card) => (
              <div
                key={card.label}
                className={
                  card.alert
                    ? 'rounded-lg border border-amber-300/80 bg-amber-50/60 p-4 dark:border-amber-800/70 dark:bg-amber-950/30'
                    : 'rounded-lg border p-4'
                }
              >
                <div
                  className={
                    card.alert
                      ? 'flex items-center gap-1 text-xs font-medium text-amber-800 dark:text-amber-300'
                      : 'text-xs text-muted-foreground'
                  }
                >
                  {card.alert && <AlertTriangle className='size-3.5' />}
                  {card.label}
                </div>
                <div
                  className={
                    card.alert
                      ? 'text-2xl font-semibold text-amber-700 tabular-nums dark:text-amber-400'
                      : 'text-2xl font-semibold tabular-nums'
                  }
                >
                  {card.value}
                </div>
              </div>
            ))}
          </div>
          <p className='text-xs text-muted-foreground'>{profile.data.scope}</p>

          {missingBatches.length > 0 && (
            <section className='space-y-2 rounded-lg border border-amber-200/80 bg-amber-50/40 p-4 dark:border-amber-900/60 dark:bg-amber-950/20'>
              <div className='flex items-center gap-2'>
                <AlertTriangle className='size-4 text-amber-600 dark:text-amber-400' />
                <h2 className='font-semibold text-amber-900 dark:text-amber-200'>
                  缺交作业（{missingBatches.length} 次）
                </h2>
              </div>
              <ul className='divide-y divide-amber-200/60 text-sm dark:divide-amber-900/50'>
                {missingBatches.map((batch) => (
                  <li
                    key={batch.id}
                    className='flex items-center justify-between gap-4 py-2 first:pt-1 last:pb-0'
                  >
                    <Link
                      className='font-medium text-foreground underline-offset-2 hover:underline'
                      to='/grading/$batchId'
                      params={{ batchId: batch.id }}
                    >
                      {batch.title}
                    </Link>
                    <span className='shrink-0 text-xs text-muted-foreground tabular-nums'>
                      {(batch.created_at || '').slice(0, 10)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {profile.data.totals.batches === 0 ? (
            <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
              这名学生还没有绑定到任何已批改的作业页。在批次页打开「名单与进度」把页面绑给
              TA 即可。
            </p>
          ) : (
            <>
              <section className='space-y-2'>
                <h2 className='font-semibold'>每次作业</h2>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>作业</TableHead>
                      <TableHead>日期</TableHead>
                      <TableHead className='w-24'>作答</TableHead>
                      <TableHead className='w-24'>错题</TableHead>
                      <TableHead className='w-24'>正确率</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {profile.data.batches.map((b) => (
                      <TableRow key={b.id}>
                        <TableCell className='font-medium'>
                          <Link
                            className='underline-offset-2 hover:underline'
                            to='/grading/$batchId'
                            params={{ batchId: b.id }}
                          >
                            {b.title}
                          </Link>
                        </TableCell>
                        <TableCell className='text-muted-foreground'>
                          {(b.created_at || '').slice(0, 10)}
                        </TableCell>
                        <TableCell>{b.answers}</TableCell>
                        <TableCell>{b.wrong}</TableCell>
                        <TableCell>{percent(b.accuracy)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>

              <section className='space-y-2'>
                <h2 className='font-semibold'>知识点掌握（按错题数排序）</h2>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>知识点</TableHead>
                      <TableHead className='w-24'>作答</TableHead>
                      <TableHead className='w-24'>错题</TableHead>
                      <TableHead className='w-24'>正确率</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {profile.data.knowledge_points.map((point) => (
                      <TableRow key={point.label}>
                        <TableCell className='font-medium'>
                          {point.label}
                        </TableCell>
                        <TableCell>{point.total}</TableCell>
                        <TableCell>{point.wrong}</TableCell>
                        <TableCell>
                          {percent(
                            point.wrong ? 1 - point.wrong / point.total : 1
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>

              <section className='space-y-3'>
                <h2 className='font-semibold'>
                  错题（{profile.data.mistakes.length}）
                </h2>
                {profile.data.mistakes.length === 0 && (
                  <p className='text-sm text-muted-foreground'>
                    目前没有错题，继续保持。
                  </p>
                )}
                {profile.data.mistakes.map((mistake, index) => (
                  <MistakeCard
                    key={`${mistake.page_id}-${index}`}
                    mistake={mistake}
                  />
                ))}
              </section>
            </>
          )}
        </div>
      )}
    </PageLayout>
  )
}

function MistakeCard({ mistake }: { mistake: Mistake }) {
  const crop =
    mistake.box && mistake.page_id
      ? gradingApi.cropUrl(mistake.page_id, mistake.box, 640)
      : null
  return (
    <div className='flex gap-4 rounded-lg border p-3'>
      {crop && (
        <img
          src={crop}
          alt={`第 ${mistake.page_number} 页错题截图`}
          className='h-40 w-40 shrink-0 rounded-md border bg-muted object-contain'
          loading='lazy'
        />
      )}
      <div className='min-w-0 flex-1 space-y-1 text-sm'>
        <div className='text-xs text-muted-foreground'>
          {mistake.batch_title} · 第 {mistake.page_number} 页 · 第{' '}
          {mistake.question_index} 题
        </div>
        <RichText text={mistake.question_title} className='font-medium' />
        <div>
          作答：
          <span className='text-destructive'>
            {mistake.answer || '（未识别）'}
          </span>
          <span className='mx-2 text-muted-foreground'>→</span>
          正确答案：
          <RichText text={mistake.right_answer || '—'} />
        </div>
        {mistake.teacher_comment && (
          <div className='text-xs text-muted-foreground'>
            老师批语：{mistake.teacher_comment}
          </div>
        )}
        <div className='flex flex-wrap gap-1'>
          {mistake.knowledge_points.map((label) => (
            <Badge key={label} variant='outline'>
              {label}
            </Badge>
          ))}
        </div>
      </div>
    </div>
  )
}
