import { useState } from 'react'
import { classes } from '@/data/mock'
import { Download, Printer, Users } from 'lucide-react'
import { downloadCsv } from '@/lib/csv'
import { printTable } from '@/lib/print'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { PageLayout } from '@/components/layout/page-layout'
import { ClassSelect } from '@/components/teacher/class-select'
import { className } from '@/features/assignments/data'
import { CreateStudentDialog } from './create-dialog'
import { ProfileSheet } from './profile-sheet'
import { type Profile, useRoster } from './store'

const columns = ['学号', '姓名', '性别', '座位', '值日组', '成长备注']
const toRow = (p: Profile) => [
  p.no,
  p.name,
  p.gender,
  p.seat,
  p.dutyGroup,
  p.note,
]

export function Students() {
  const [classId, setClassId] = useState(classes[0].id)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const roster = useRoster((s) => s.rosters[classId])

  const q = query.trim()
  const rows = roster.filter(
    (p) => !q || p.name.includes(q) || p.no.includes(q)
  )
  const open = roster.find((p) => p.id === openId) ?? null
  const title = `${className(classId)} 学生名单`

  return (
    <PageLayout
      title='学生名单'
      description='座位、值日和成长备注都在这里，点「档案」看考勤和作业收缴'
      actions={
        <>
          <ClassSelect value={classId} onChange={setClassId} />
          <Button
            variant='outline'
            onClick={() => printTable(title, columns, roster.map(toRow))}
          >
            <Printer /> 打印
          </Button>
          <Button
            variant='outline'
            onClick={() =>
              downloadCsv(`${title}.csv`, columns, roster.map(toRow))
            }
          >
            <Download /> 导出 CSV
          </Button>
          <CreateStudentDialog classId={classId} />
        </>
      }
    >
      <Card>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-3'>
          <CardTitle className='flex items-center gap-2'>
            <Users className='size-5' /> 学生名单与成长备注
          </CardTitle>
          <div className='flex items-center gap-3'>
            <Input
              placeholder='搜索姓名或学号'
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className='w-48'
            />
            <span className='text-sm whitespace-nowrap text-muted-foreground'>
              共 {roster.length} 人
            </span>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>学号</TableHead>
                <TableHead>姓名</TableHead>
                <TableHead>性别</TableHead>
                <TableHead>座位</TableHead>
                <TableHead>值日组</TableHead>
                <TableHead>成长备注</TableHead>
                <TableHead className='text-end'>操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className='text-muted-foreground'>
                    {p.no}
                  </TableCell>
                  <TableCell className='font-medium'>
                    <div className='flex items-center gap-2'>
                      {p.name}
                      {p.focus && <Badge variant='secondary'>重点</Badge>}
                    </div>
                  </TableCell>
                  <TableCell>{p.gender}</TableCell>
                  <TableCell>{p.seat}</TableCell>
                  <TableCell>{p.dutyGroup}</TableCell>
                  <TableCell className='max-w-56 whitespace-normal text-muted-foreground'>
                    {p.note || '—'}
                  </TableCell>
                  <TableCell className='text-end'>
                    <Button
                      size='sm'
                      variant='link'
                      onClick={() => setOpenId(p.id)}
                    >
                      档案
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className='h-24 text-center text-muted-foreground'
                  >
                    没有找到「{q}」
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <ProfileSheet
        student={open}
        onOpenChange={(v) => !v && setOpenId(null)}
      />
    </PageLayout>
  )
}
