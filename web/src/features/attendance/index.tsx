import { useState } from 'react'
import { format } from 'date-fns'
import { classes } from '@/data/mock'
import {
  AlertTriangle,
  CalendarDays,
  CheckCheck,
  Clock,
  Download,
  Printer,
} from 'lucide-react'
import { downloadCsv } from '@/lib/csv'
import { printTable } from '@/lib/print'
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
import { toOptions } from '@/components/teacher/format'
import { Segmented } from '@/components/teacher/segmented'
import { StatCard } from '@/components/teacher/widgets'
import { className } from '@/features/assignments/data'
import { useRoster } from '@/features/students/store'
import { attendanceMeta, countDay, today } from './data'
import { dayRecord, useAttendance } from './store'

const options = toOptions(attendanceMeta)

export function Attendance() {
  const [classId, setClassId] = useState(classes[0].id)
  const [date, setDate] = useState(today)
  const roster = useRoster((s) => s.rosters[classId])
  const { overrides, setStatus, setAll } = useAttendance()

  const record = dayRecord(
    overrides,
    date,
    roster.map((s) => s.id)
  )
  const counts = countDay(record)
  const dayLabel = format(new Date(date), 'M月d日')
  const title = `${className(classId)} ${dayLabel} 考勤`

  const columns = ['学号', '姓名', '性别', '状态']
  const rows = roster.map((s) => {
    const status = record[s.id]
    return [
      s.no,
      s.name,
      s.gender,
      status ? attendanceMeta[status].label : '未登记',
    ]
  })

  return (
    <PageLayout
      title='考勤记录'
      description='默认全员出勤，只需点出迟到、请假的几个人'
      actions={
        <>
          <ClassSelect value={classId} onChange={setClassId} />
          <Input
            type='date'
            aria-label='日期'
            value={date}
            max={today()}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className='w-40'
          />
          <Button
            variant='outline'
            onClick={() => printTable(title, columns, rows)}
          >
            <Printer /> 打印
          </Button>
          <Button
            variant='outline'
            onClick={() => downloadCsv(`${title}.csv`, columns, rows)}
          >
            <Download /> 导出当日考勤
          </Button>
        </>
      }
    >
      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <StatCard
          title='出勤'
          value={counts.present}
          hint='当日到校'
          icon={CheckCheck}
        />
        <StatCard
          title='迟到 / 早退'
          value={counts.late + counts.early}
          hint='需提醒'
          icon={Clock}
        />
        <StatCard
          title='请假'
          value={counts.leave}
          hint='已请假'
          icon={CalendarDays}
        />
        <StatCard
          title='缺勤'
          value={counts.absent}
          hint='未到且未请假'
          icon={AlertTriangle}
        />
      </div>

      <Card className='mt-4'>
        <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-3'>
          <CardTitle className='flex items-center gap-2'>
            <CheckCheck className='size-5' /> 逐人记录 · {dayLabel}
          </CardTitle>
          <div className='flex items-center gap-3'>
            <span className='text-sm text-muted-foreground'>
              已记录 {counts.recorded}/{roster.length} 人
            </span>
            <Button
              variant='outline'
              onClick={() =>
                setAll(
                  date,
                  roster.filter((s) => !record[s.id]).map((s) => s.id),
                  'present'
                )
              }
              disabled={counts.recorded === roster.length}
            >
              未登记的记为出勤
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className='w-24'>学号</TableHead>
                <TableHead className='w-32'>姓名</TableHead>
                <TableHead className='w-16'>性别</TableHead>
                <TableHead>状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roster.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className='text-muted-foreground'>
                    {s.no}
                  </TableCell>
                  <TableCell className='font-medium'>{s.name}</TableCell>
                  <TableCell>{s.gender}</TableCell>
                  <TableCell>
                    <Segmented
                      label={`${s.name}的考勤`}
                      options={options}
                      value={record[s.id]}
                      onChange={(st) => setStatus(date, s.id, st)}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </PageLayout>
  )
}
