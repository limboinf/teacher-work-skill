import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { type AssignmentStatus, statusMeta } from '@/data/mock'
import { AlertTriangle, CheckCheck, ClipboardList, Inbox } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageLayout } from '@/components/layout/page-layout'
import { ClassSelect } from '@/components/teacher/class-select'
import { percent } from '@/components/teacher/format'
import { ProgressBar, StatCard } from '@/components/teacher/widgets'
import { CreateAssignmentDialog } from './create-dialog'
import { className, countSubmissions } from './data'
import { useAssignments } from './store'

type StatusFilter = AssignmentStatus | 'all'

export function Assignments() {
  const { assignments, submissions } = useAssignments()
  const [status, setStatus] = useState<StatusFilter>('all')
  const [classId, setClassId] = useState('all')

  const rows = assignments
    .map((a) => ({ a, counts: countSubmissions(submissions[a.id]) }))
    .filter(
      ({ a }) =>
        (status === 'all' || a.status === status) &&
        (classId === 'all' || a.classId === classId)
    )
  const all = assignments.map((a) => ({
    a,
    counts: countSubmissions(submissions[a.id]),
  }))
  const active = all.filter(({ a }) => a.status !== 'done')
  const missing = active.reduce(
    (sum, { counts }) => sum + counts.missing + counts.pending,
    0
  )
  const pendingReview = assignments.reduce((sum, a) => sum + a.pendingReview, 0)

  return (
    <PageLayout
      title='作业管理'
      description='布置 → 收缴 → 上传 → AI 批改 → 复核，一份作业的全流程都从这里进'
      actions={<CreateAssignmentDialog />}
    >
      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <StatCard
          title='进行中'
          value={`${active.length} 份`}
          hint='未完成复核的作业'
          icon={ClipboardList}
        />
        <StatCard
          title='还没交齐'
          value={`${missing} 人次`}
          hint='未交 + 待补交'
          icon={Inbox}
        />
        <StatCard
          title='待复核'
          value={`${pendingReview} 题`}
          hint='AI 拿不准的题等你确认'
          icon={AlertTriangle}
        />
        <StatCard
          title='已完成'
          value={`${all.length - active.length} 份`}
          hint='可查看报告、生成讲评'
          icon={CheckCheck}
        />
      </div>

      <Card className='mt-4'>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-3'>
          <div className='space-y-1.5'>
            <CardTitle>作业列表</CardTitle>
            <CardDescription>点击一行进入收缴登记、上传和批改</CardDescription>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <Tabs
              value={status}
              onValueChange={(v) => setStatus(v as StatusFilter)}
            >
              <TabsList>
                <TabsTrigger value='all'>全部</TabsTrigger>
                {(Object.keys(statusMeta) as AssignmentStatus[]).map((s) => (
                  <TabsTrigger key={s} value={s}>
                    {statusMeta[s].label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <ClassSelect value={classId} onChange={setClassId} allowAll />
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>作业</TableHead>
                <TableHead>班级</TableHead>
                <TableHead>截止</TableHead>
                <TableHead className='w-48'>收缴</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className='text-end'>正确率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ a, counts }) => (
                <TableRow key={a.id} className='relative cursor-pointer'>
                  <TableCell className='font-medium'>
                    {/* 整行可点：链接用伪元素铺满整行 */}
                    <Link
                      to='/assignments/$assignmentId'
                      params={{ assignmentId: a.id }}
                      className='after:absolute after:inset-0'
                    >
                      {a.title}
                    </Link>
                  </TableCell>
                  <TableCell>{className(a.classId)}</TableCell>
                  <TableCell>{a.dueDate}</TableCell>
                  <TableCell>
                    <div className='space-y-1'>
                      <div className='flex justify-between text-xs text-muted-foreground'>
                        <span>
                          {counts.handedIn}/{counts.total}
                        </span>
                        {counts.missing + counts.pending > 0 && (
                          <span className='text-red-600'>
                            差 {counts.missing + counts.pending} 人
                          </span>
                        )}
                      </div>
                      <ProgressBar
                        value={counts.handedIn / counts.total}
                        className='h-1.5'
                      />
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={statusMeta[a.status].variant}>
                      {statusMeta[a.status].label}
                    </Badge>
                  </TableCell>
                  <TableCell className='text-end'>
                    {percent(a.accuracy)}
                  </TableCell>
                </TableRow>
              ))}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className='h-24 text-center text-muted-foreground'
                  >
                    没有符合条件的作业
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </PageLayout>
  )
}
