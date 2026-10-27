import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type Assignment, classStudents, statusMeta } from '@/data/mock'
import {
  AlertTriangle,
  ArrowLeft,
  BellRing,
  CheckCheck,
  Clock,
  FileKey,
  Sparkles,
  TrendingUp,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageLayout } from '@/components/layout/page-layout'
import { StatCard } from '@/components/teacher/widgets'
import {
  className,
  countSubmissions,
  flowIndex,
  flowSteps,
  isHandedIn,
} from './data'
import { GradingTable } from './grading-table'
import { useAssignments } from './store'
import { SubmissionTable } from './submission-table'
import { UploadPanel } from './upload-panel'

type Tab = 'collect' | 'upload' | 'grading'

export function AssignmentDetail({ assignmentId }: { assignmentId: string }) {
  const assignment = useAssignments((s) =>
    s.assignments.find((a) => a.id === assignmentId)
  )
  if (!assignment) return <NotFound />
  return <Detail assignment={assignment} />
}

function Detail({ assignment: a }: { assignment: Assignment }) {
  const store = useAssignments()
  const submissions = store.submissions[a.id]
  const photos = store.photos[a.id] ?? []
  const students = classStudents(a.classId)
  const handedIn = students.filter((s) => isHandedIn(submissions[s.id]))
  const counts = countSubmissions(submissions)
  const [tab, setTab] = useState<Tab>(
    a.status === 'collecting' ? 'collect' : 'grading'
  )

  const remind = () => {
    const names = students
      .filter((s) => !isHandedIn(submissions[s.id]))
      .map((s) => s.name)
    if (!names.length) return toast.info('全班都交齐了')
    toast.success(
      `已生成提醒：${names.slice(0, 5).join('、')}等 ${names.length} 人`
    )
  }

  const submitGrading = () => {
    store.setStatus(a.id, 'grading')
    setTab('grading')
    toast.success(`${photos.length} 份作业已提交 AI 批改`)
  }

  return (
    <PageLayout
      title={a.title}
      description={`${className(a.classId)} · 截止 ${a.dueDate}`}
      actions={
        <>
          <Button variant='ghost' asChild>
            <Link to='/assignments'>
              <ArrowLeft /> 作业管理
            </Link>
          </Button>
          <Button variant='outline' onClick={remind}>
            <BellRing /> 提醒未交
          </Button>
          <Button asChild>
            <Link to='/grading'>
              <Sparkles /> 打开批改台
            </Link>
          </Button>
        </>
      }
    >
      <FlowSteps current={flowIndex(a, photos.length)} />

      {!a.hasAnswerKey && (
        <Alert className='mt-4'>
          <FileKey />
          <AlertTitle>还没上传参考答案</AlertTitle>
          <AlertDescription>
            没有答案时 AI 会自己解题再判，主观题建议先传答案，判得更稳。
          </AlertDescription>
        </Alert>
      )}

      <div className='mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <StatCard
          title='应交人数'
          value={counts.total}
          hint={className(a.classId)}
          icon={Users}
        />
        <StatCard
          title='已交 / 已补交'
          value={counts.handedIn}
          hint={`完成率 ${Math.round((counts.handedIn / counts.total) * 100)}%`}
          icon={CheckCheck}
        />
        <StatCard
          title='未交'
          value={counts.missing}
          hint='需要提醒'
          icon={AlertTriangle}
        />
        <StatCard
          title='待补交'
          value={counts.pending}
          hint='约定补交时间'
          icon={Clock}
        />
      </div>

      <StageBanner assignment={a} onNext={(s) => store.setStatus(a.id, s)} />

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as Tab)}
        className='mt-4'
      >
        <TabsList>
          <TabsTrigger value='collect'>收缴登记</TabsTrigger>
          <TabsTrigger value='upload'>
            上传作业 {photos.length}/{handedIn.length}
          </TabsTrigger>
          <TabsTrigger value='grading'>批改进度</TabsTrigger>
        </TabsList>

        <TabsContent value='collect'>
          <Card>
            <CardHeader className='flex flex-row items-center justify-between'>
              <div className='space-y-1.5'>
                <CardTitle>逐人登记</CardTitle>
                <CardDescription>
                  点状态即保存；补交的学生选「已补交」，学情里会单独标出
                </CardDescription>
              </div>
              <Button
                variant='outline'
                onClick={() => store.markAllHandedIn(a.id)}
              >
                全部已交
              </Button>
            </CardHeader>
            <CardContent>
              <SubmissionTable
                students={students}
                submissions={submissions}
                onChange={(sid, st) => store.setSubmission(a.id, sid, st)}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value='upload'>
          <Card>
            <CardHeader>
              <CardTitle>上传作业照片</CardTitle>
              <CardDescription>
                只列已交的学生；没交的先去「收缴登记」改状态
              </CardDescription>
            </CardHeader>
            <CardContent>
              <UploadPanel
                students={handedIn}
                photos={photos}
                canSubmit={a.status === 'collecting'}
                onAddPhotos={(ids) => store.addPhotos(a.id, ids)}
                onSubmit={submitGrading}
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value='grading'>
          <Card>
            <CardHeader>
              <CardTitle>批改进度</CardTitle>
              <CardDescription>
                AI 拿不准的卷面标为待复核，点进去用画笔改判
              </CardDescription>
            </CardHeader>
            <CardContent>
              <GradingTable
                assignment={a}
                students={handedIn}
                photos={photos}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </PageLayout>
  )
}

function FlowSteps({ current }: { current: number }) {
  return (
    <ol className='flex flex-wrap items-center gap-2 text-sm'>
      {flowSteps.map((step, i) => (
        <li key={step} className='flex items-center gap-2'>
          <span
            className={cn(
              'flex size-6 items-center justify-center rounded-full border text-xs',
              i < current &&
                'border-primary bg-primary text-primary-foreground',
              i === current && 'border-primary text-primary'
            )}
          >
            {i + 1}
          </span>
          <span
            className={cn(
              i === current ? 'font-medium' : 'text-muted-foreground'
            )}
          >
            {step}
          </span>
          {i < flowSteps.length - 1 && (
            <span className='h-px w-6 bg-border' aria-hidden />
          )}
        </li>
      ))}
    </ol>
  )
}

// 每个阶段给一个推进到下一步的出口，演示时整条流程能一路点通
function StageBanner({
  assignment: a,
  onNext,
}: {
  assignment: Assignment
  onNext: (status: Assignment['status']) => void
}) {
  if (a.status === 'collecting') return null
  return (
    <Card className='mt-4'>
      <CardContent className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex items-center gap-2'>
          <Badge variant={statusMeta[a.status].variant}>
            {statusMeta[a.status].label}
          </Badge>
          <span className='text-sm text-muted-foreground'>
            {a.status === 'grading' && 'AI 正在逐份批改，完成后会通知你复核'}
            {a.status === 'reviewing' &&
              `还有 ${a.pendingReview || '若干'} 题等你确认，复核完成才会生成报告`}
            {a.status === 'done' && '已出报告，可以看学情、备讲评课'}
          </span>
        </div>
        <div className='flex gap-2'>
          {a.status === 'grading' && (
            <Button variant='outline' onClick={() => onNext('reviewing')}>
              模拟批改完成
            </Button>
          )}
          {a.status === 'reviewing' && (
            <Button onClick={() => onNext('done')}>
              <CheckCheck /> 复核完成
            </Button>
          )}
          {a.status === 'done' && (
            <>
              <Button variant='outline' asChild>
                <Link to='/insights'>
                  <TrendingUp /> 学情报告
                </Link>
              </Button>
              <Button asChild>
                <Link to='/lessons'>
                  <Sparkles /> 生成讲评课
                </Link>
              </Button>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function NotFound() {
  return (
    <PageLayout title='作业不存在' description='可能是刷新后演示数据被重置了'>
      <Button asChild>
        <Link to='/assignments'>
          <ArrowLeft /> 回到作业管理
        </Link>
      </Button>
    </PageLayout>
  )
}
