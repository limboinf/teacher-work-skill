import { Link } from '@tanstack/react-router'
import {
  assignments,
  classes,
  errorCauses,
  lessonStatusMeta,
  lessons,
  questionStats,
  questions,
  statusMeta,
} from '@/data/mock'
import {
  AlertTriangle,
  Camera,
  CheckCheck,
  Clock,
  NotebookPen,
  Plus,
  Sparkles,
} from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { PageLayout } from '@/components/layout/page-layout'
import { percent } from '@/components/teacher/format'
import { ProgressBar, StatCard } from '@/components/teacher/widgets'

const className = (id: string) => classes.find((c) => c.id === id)?.name ?? ''

export function Home() {
  const user = useAuthStore((s) => s.auth.user)
  const active = assignments.filter((a) => a.status !== 'done')
  const upcoming = lessons.filter((l) => l.status !== 'done').slice(0, 3)
  const hotQuestions = questions
    .map((q) => ({ q, stats: questionStats(q.id) }))
    .sort((a, b) => b.stats.wrong - a.stats.wrong)
    .slice(0, 3)

  return (
    <PageLayout
      title={`你好，${user?.display_name ?? '老师'}`}
      description={`${user?.school_name ?? '教师工作台'} · 教学工作概览（示例）`}
      actions={
        <>
          <Button variant='outline'>
            <Camera /> 连拍上传
          </Button>
          <Button asChild>
            <Link to='/grading'>
              <Plus /> 新建作业
            </Link>
          </Button>
        </>
      }
    >
      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <StatCard
          title='待复核'
          value='17 题'
          hint='5.1 课时作业 · 3 班'
          icon={AlertTriangle}
        />
        <StatCard
          title='收集进度'
          value='31 / 40'
          hint='5 班 5.1 课时作业'
          icon={Camera}
        />
        <StatCard
          title='本周节省时间'
          value='3.2 小时'
          hint='对比手工批改估算'
          icon={Clock}
        />
        <StatCard
          title='本周采用的 AI 产出'
          value='126 份'
          hint='118 份作业 + 8 课时备课'
          icon={CheckCheck}
        />
      </div>

      <div className='mt-4 grid gap-4 lg:grid-cols-7'>
        <Card className='lg:col-span-4'>
          <CardHeader>
            <CardTitle>进行中的作业</CardTitle>
            <CardDescription>
              按截止时间排序，点击进入收集、复核或报告
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-3'>
            {active.map((a) => (
              <Link
                key={a.id}
                to='/assignments/$assignmentId'
                params={{ assignmentId: a.id }}
                className='flex items-center gap-4 rounded-lg border p-3 transition-colors hover:bg-accent'
              >
                <div className='min-w-0 flex-1 space-y-1'>
                  <div className='flex items-center gap-2'>
                    <span className='truncate font-medium'>{a.title}</span>
                    <Badge variant={statusMeta[a.status].variant}>
                      {statusMeta[a.status].label}
                    </Badge>
                  </div>
                  <p className='text-xs text-muted-foreground'>
                    {className(a.classId)} · 截止 {a.dueDate} · 已交{' '}
                    {a.submitted}/{a.total}
                  </p>
                  <ProgressBar
                    value={a.submitted / a.total}
                    className='h-1.5'
                  />
                </div>
                <div className='text-end text-sm'>
                  {a.pendingReview > 0 ? (
                    <span className='font-medium text-amber-600'>
                      {a.pendingReview} 题待复核
                    </span>
                  ) : (
                    <span className='text-muted-foreground'>
                      正确率 {percent(a.accuracy)}
                    </span>
                  )}
                </div>
              </Link>
            ))}
          </CardContent>
        </Card>

        <Card className='lg:col-span-3'>
          <CardHeader>
            <CardTitle>备课进度</CardTitle>
            <CardDescription>
              本周还有 {upcoming.length} 个课时未定稿
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-3'>
            {upcoming.map((l) => (
              <Link
                key={l.id}
                to='/lessons'
                className='flex items-center justify-between rounded-lg border p-3 hover:bg-accent'
              >
                <div>
                  <p className='font-medium'>{l.title}</p>
                  <p className='text-xs text-muted-foreground'>
                    {l.date} · {l.classes}
                  </p>
                </div>
                <Badge variant={l.status === 'draft' ? 'secondary' : 'outline'}>
                  {lessonStatusMeta[l.status]}
                </Badge>
              </Link>
            ))}
            <Button variant='outline' className='w-full' asChild>
              <Link to='/lessons'>
                <NotebookPen /> 去备课
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      <Card className='mt-4'>
        <CardHeader className='flex flex-row items-start justify-between'>
          <div className='space-y-1.5'>
            <CardTitle>明天讲什么</CardTitle>
            <CardDescription>
              来自 3 班「5.1 课时作业」，按错误人数排序
            </CardDescription>
          </div>
          <Button size='sm' asChild>
            <Link to='/lessons'>
              <Sparkles /> 生成讲评课
            </Link>
          </Button>
        </CardHeader>
        <CardContent className='grid gap-3 md:grid-cols-3'>
          {hotQuestions.map(({ q, stats }) => (
            <div key={q.id} className='space-y-2 rounded-lg border p-4'>
              <div className='flex items-center justify-between'>
                <span className='font-medium'>
                  第 {q.index} 题 · {q.type}
                </span>
                <span className='text-sm font-semibold text-red-600'>
                  {stats.wrong} 人错
                </span>
              </div>
              <p className='text-sm text-muted-foreground'>
                {q.knowledgePoint}
              </p>
              <p className='text-sm'>
                {errorCauses[q.id]?.cause ?? '错因待老师补充'}
              </p>
            </div>
          ))}
        </CardContent>
      </Card>
    </PageLayout>
  )
}
