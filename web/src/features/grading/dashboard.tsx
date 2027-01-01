import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  AlertCircle,
  Camera,
  ClipboardCheck,
  LayoutGrid,
  Loader2,
  Plus,
  Upload,
  Users,
} from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { PageLayout } from '@/components/layout/page-layout'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  type BatchSummary,
  gradingApi,
  gradingKey,
} from './api'
import { rosterApi, rosterKey } from './roster-api'

const gradeLabel = (id: string | null | undefined) =>
  FALLBACK_GRADES.find((g) => g.id === id)?.label ?? id ?? null

const subjectLabel = (id: string | null | undefined) =>
  FALLBACK_SUBJECTS.find((s) => s.id === id)?.label ?? id ?? null

// 教师工作台首屏：以“我带的班”和“待处理作业”为中心，一屏掌控收齐与复核进度
export function TeacherDashboard() {
  const user = useAuthStore((s) => s.auth.user)
  const classesQuery = useQuery({
    queryKey: rosterKey('classes'),
    queryFn: rosterApi.listClasses,
  })
  const batchesQuery = useQuery({
    queryKey: gradingKey('batches', 'dashboard'),
    queryFn: () => gradingApi.listBatches(),
  })

  const myClasses = useMemo(
    () => (classesQuery.data ?? []).filter((c) => c.can_edit !== false),
    [classesQuery.data]
  )
  const batches = useMemo(() => batchesQuery.data ?? [], [batchesQuery.data])

  // 每个班最近一次作业
  const latestByClass = useMemo(() => {
    const map = new Map<string, BatchSummary>()
    for (const batch of batches) {
      if (batch.class_id && !map.has(batch.class_id)) {
        map.set(batch.class_id, batch)
      }
    }
    return map
  }, [batches])

  // 待处理提醒：待复核 / 进行中 / 有失败 / 有缺交的近期自己作业
  const actionItems = useMemo(
    () =>
      batches
        .filter(
          (b) =>
            b.can_edit &&
            ((b.unreviewed_count ?? 0) > 0 ||
              b.pending > 0 ||
              b.failed > 0 ||
              (b.missing_count ?? 0) > 0)
        )
        .slice(0, 6),
    [batches]
  )

  const loading = classesQuery.isLoading || batchesQuery.isLoading
  const error = classesQuery.error ?? batchesQuery.error

  return (
    <PageLayout
      title={user?.display_name ? `${user.display_name}的工作台` : '今日工作台'}
      description='按班级查看作业收齐与复核进度，直接发起今天的新作业或打开班级台账。'
      actions={
        <>
          <Button variant='outline' asChild>
            <Link to='/grading/capture'>
              <Camera /> 手机连拍
            </Link>
          </Button>
          <Button asChild>
            <Link to='/grading'>
              <Upload /> 上传作业
            </Link>
          </Button>
        </>
      }
    >
      {error && (
        <p className='text-sm text-destructive'>
          载入工作台数据失败：{error.message}
        </p>
      )}

      {loading && (
        <p className='flex items-center gap-2 text-sm text-muted-foreground'>
          <Loader2 className='size-4 animate-spin' /> 载入班级与作业进度…
        </p>
      )}

      {!loading && myClasses.length === 0 && (
        <Card className='border-dashed'>
          <CardHeader>
            <CardTitle className='text-base'>
              先建好你带的班级，日常收发作业更省心
            </CardTitle>
            <CardDescription>
              建一次班级并导入学生名单后，手机连拍就能边拍边绑人，自动生成缺交名单、班级作业台账和讲评错题名单。
            </CardDescription>
          </CardHeader>
          <CardFooter className='flex flex-wrap gap-2'>
            <Button asChild>
              <Link to='/classes'>
                <Plus /> 去新建第一个班级
              </Link>
            </Button>
            <Button variant='outline' asChild>
              <Link to='/grading'>先临时试批一份作业</Link>
            </Button>
          </CardFooter>
        </Card>
      )}

      {myClasses.length > 0 && (
        <section className='space-y-3'>
          <div className='flex items-center justify-between gap-2'>
            <h2 className='flex items-center gap-2 text-base font-semibold'>
              <Users className='size-4 text-primary' /> 我带的班（
              {myClasses.length}）
            </h2>
            <Button variant='ghost' size='sm' asChild>
              <Link to='/classes'>管理全部班级</Link>
            </Button>
          </div>
          <div className='grid gap-3 md:grid-cols-2 lg:grid-cols-3'>
            {myClasses.map((cls) => {
              const latest = latestByClass.get(cls.id)
              const profile = [gradeLabel(cls.grade), subjectLabel(cls.subject)]
                .filter(Boolean)
                .join(' · ')
              const totalStudents = cls.student_count ?? 0
              const missing = latest?.missing_count ?? 0
              const unreviewed = latest?.unreviewed_count ?? 0
              return (
                <Card key={cls.id} className='flex flex-col justify-between'>
                  <CardHeader className='pb-3'>
                    <div className='flex items-start justify-between gap-2'>
                      <CardTitle className='truncate text-base'>
                        <Link
                          to='/classes/$classId'
                          params={{ classId: cls.id }}
                          className='hover:underline'
                        >
                          {cls.name}
                        </Link>
                      </CardTitle>
                      <Badge variant='secondary' className='shrink-0'>
                        {totalStudents} 人
                      </Badge>
                    </div>
                    <CardDescription>
                      {profile || '未设置年级学科'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className='pb-3 text-xs'>
                    {latest ? (
                      <div className='space-y-2 rounded-md bg-muted/50 p-2.5'>
                        <div className='flex items-center justify-between gap-2'>
                          <Link
                            to='/grading/$batchId'
                            params={{ batchId: latest.id }}
                            className='truncate font-medium hover:underline'
                          >
                            最近：{latest.title}
                          </Link>
                          <span className='shrink-0 text-muted-foreground'>
                            {latest.created_at.slice(5, 10)}
                          </span>
                        </div>
                        <div className='flex flex-wrap gap-1.5'>
                          {totalStudents > 0 && (
                            <Badge variant='outline'>
                              实交 {latest.submitted_count ?? 0}/{totalStudents}
                            </Badge>
                          )}
                          {missing > 0 && (
                            <Badge variant='destructive'>缺交 {missing}</Badge>
                          )}
                          {unreviewed > 0 && (
                            <Badge variant='secondary'>
                              待复核 {unreviewed}
                            </Badge>
                          )}
                          {latest.pending > 0 && (
                            <Badge>批改中 {latest.pending}</Badge>
                          )}
                          {missing === 0 &&
                            unreviewed === 0 &&
                            latest.pending === 0 &&
                            latest.done > 0 && (
                              <Badge variant='outline'>已收齐复核</Badge>
                            )}
                        </div>
                      </div>
                    ) : (
                      <p className='rounded-md border border-dashed px-2.5 py-2 text-muted-foreground'>
                        还没有发起过作业，点下方即可开始收今天的作业。
                      </p>
                    )}
                  </CardContent>
                  <CardFooter className='flex flex-wrap gap-2 pt-0'>
                    <Button size='sm' asChild>
                      <Link to='/grading' search={{ classId: cls.id }}>
                        <Upload /> 收今天作业
                      </Link>
                    </Button>
                    <Button size='sm' variant='outline' asChild>
                      <Link to='/grading/capture' search={{ classId: cls.id }}>
                        <Camera /> 连拍
                      </Link>
                    </Button>
                    <Button
                      size='sm'
                      variant='ghost'
                      className='ms-auto'
                      asChild
                    >
                      <Link to='/classes/$classId' params={{ classId: cls.id }}>
                        <LayoutGrid /> 看台账
                      </Link>
                    </Button>
                  </CardFooter>
                </Card>
              )
            })}
          </div>
        </section>
      )}

      <section className='mt-6 space-y-3'>
        <div className='flex items-center justify-between gap-2'>
          <h2 className='flex items-center gap-2 text-base font-semibold'>
            <ClipboardCheck className='size-4 text-primary' /> 待处理作业
          </h2>
          <Button variant='ghost' size='sm' asChild>
            <Link to='/grading'>查看全部作业</Link>
          </Button>
        </div>
        {actionItems.length === 0 ? (
          <p className='rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
            目前没有待复核、批改中或有缺交的作业，今天很清爽。
          </p>
        ) : (
          <div className='grid gap-2 sm:grid-cols-2'>
            {actionItems.map((batch) => (
              <Link
                key={batch.id}
                to='/grading/$batchId'
                params={{ batchId: batch.id }}
                className='flex items-center justify-between gap-3 rounded-lg border p-3.5 transition-colors hover:bg-accent/40'
              >
                <div className='min-w-0 space-y-1'>
                  <div className='flex flex-wrap items-center gap-2'>
                    {batch.class_name && (
                      <Badge variant='secondary'>{batch.class_name}</Badge>
                    )}
                    <span className='truncate font-medium'>{batch.title}</span>
                  </div>
                  <div className='text-xs text-muted-foreground'>
                    {new Date(batch.created_at).toLocaleString('zh-CN')} · 共{' '}
                    {batch.total} 页
                  </div>
                </div>
                <div className='flex shrink-0 flex-wrap justify-end gap-1.5 text-xs'>
                  {(batch.missing_count ?? 0) > 0 && (
                    <Badge variant='destructive'>
                      缺交 {batch.missing_count}
                    </Badge>
                  )}
                  {(batch.unreviewed_count ?? 0) > 0 && (
                    <Badge variant='secondary'>
                      待复核 {batch.unreviewed_count}
                    </Badge>
                  )}
                  {batch.pending > 0 && <Badge>进行中 {batch.pending}</Badge>}
                  {batch.failed > 0 && (
                    <Badge variant='destructive'>
                      <AlertCircle className='me-1 size-3' />
                      失败 {batch.failed}
                    </Badge>
                  )}
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </PageLayout>
  )
}
