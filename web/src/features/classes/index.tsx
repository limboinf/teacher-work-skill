import { useState } from 'react'
import { classes, studentAnswers, students } from '@/data/mock'
import { ClipboardPaste, ShieldCheck, UserPlus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { PageLayout } from '@/components/layout/page-layout'
import { percent } from '@/components/teacher/format'
import { ProgressBar } from '@/components/teacher/widgets'

function accuracyOf(studentId: string) {
  const list = studentAnswers.filter(
    (a) =>
      a.studentId === studentId &&
      (a.verdict === 'correct' || a.verdict === 'wrong')
  )
  return list.length
    ? list.filter((a) => a.verdict === 'correct').length / list.length
    : null
}

export function Classes() {
  const [pseudonym, setPseudonym] = useState(false)

  return (
    <PageLayout
      title='班级与学生'
      description='学生名单是按人归档、学情和导出的前提'
      actions={
        <>
          <Button variant='outline'>
            <ClipboardPaste /> 粘贴名单导入
          </Button>
          <Button>
            <UserPlus /> 新建班级
          </Button>
        </>
      }
    >
      <div className='grid gap-4 md:grid-cols-3'>
        {classes.map((c) => (
          <Card key={c.id}>
            <CardHeader>
              <CardTitle>{c.name}</CardTitle>
              <CardDescription>
                {c.grade} · {c.subject} · {c.studentCount} 人
              </CardDescription>
            </CardHeader>
            <CardContent className='flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400'>
              <ShieldCheck className='size-4' /> 已确认学生信息处理授权
            </CardContent>
          </Card>
        ))}
        <Card className='border-dashed'>
          <CardHeader>
            <CardTitle className='text-base'>隐私设置</CardTitle>
            <CardDescription>化名模式下系统只显示学号</CardDescription>
          </CardHeader>
          <CardContent className='flex items-center gap-3'>
            <Switch
              id='pseudonym'
              checked={pseudonym}
              onCheckedChange={setPseudonym}
            />
            <Label htmlFor='pseudonym'>化名模式</Label>
          </CardContent>
        </Card>
      </div>

      <Card className='mt-4 py-0'>
        <CardContent className='px-0'>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className='ps-6'>学号</TableHead>
                <TableHead>姓名</TableHead>
                <TableHead>班级</TableHead>
                <TableHead className='w-56'>最近作业正确率</TableHead>
                <TableHead className='pe-6'>关注</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {students.slice(0, 15).map((s) => {
                const acc = accuracyOf(s.id)
                return (
                  <TableRow key={s.id}>
                    <TableCell className='ps-6 font-mono text-xs'>
                      {s.no}
                    </TableCell>
                    <TableCell>
                      {pseudonym ? `学生 ${s.no.slice(-2)}` : s.name}
                    </TableCell>
                    <TableCell>初二(3)班</TableCell>
                    <TableCell>
                      <div className='flex items-center gap-2'>
                        <ProgressBar
                          value={acc ?? 0}
                          tone='mastery'
                          className='h-1.5'
                        />
                        <span className='w-10 text-xs'>{percent(acc)}</span>
                      </div>
                    </TableCell>
                    <TableCell className='pe-6'>
                      {acc !== null && acc < 0.75 && (
                        <Badge variant='destructive'>需关注</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          <p className='px-6 py-3 text-xs text-muted-foreground'>
            仅展示前 15 名学生
          </p>
        </CardContent>
      </Card>
    </PageLayout>
  )
}
