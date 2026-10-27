import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { isHandedIn, submissionMeta } from '@/features/assignments/data'
import { useAssignments } from '@/features/assignments/store'
import {
  type AttendanceStatus,
  attendanceMeta,
  schoolDaysThisMonth,
} from '@/features/attendance/data'
import { dayRecord, useAttendance } from '@/features/attendance/store'
import { type Profile, useRoster } from './store'

type Props = {
  student: Profile | null
  onOpenChange: (open: boolean) => void
}

export function ProfileSheet({ student, onOpenChange }: Props) {
  return (
    <Sheet open={!!student} onOpenChange={onOpenChange}>
      <SheetContent className='w-full overflow-y-auto sm:max-w-md'>
        {/* key 让切换学生时备注草稿重置 */}
        {student && <ProfileBody key={student.id} student={student} />}
      </SheetContent>
    </Sheet>
  )
}

function ProfileBody({ student: s }: { student: Profile }) {
  const updateProfile = useRoster((st) => st.updateProfile)
  const [note, setNote] = useState(s.note)

  return (
    <>
      <SheetHeader>
        <SheetTitle className='flex items-center gap-2'>
          {s.name}
          {s.focus && <Badge variant='secondary'>重点</Badge>}
        </SheetTitle>
        <SheetDescription>
          学号 {s.no} · {s.gender} · {s.seat} · 值日{s.dutyGroup}
        </SheetDescription>
      </SheetHeader>

      <div className='space-y-6 px-4 pb-6'>
        <div className='flex items-center justify-between'>
          <Label htmlFor='profile-focus'>重点关注</Label>
          <Switch
            id='profile-focus'
            checked={s.focus}
            onCheckedChange={(focus) =>
              updateProfile(s.classId, s.id, { focus })
            }
          />
        </div>

        <div className='space-y-2'>
          <Label htmlFor='profile-note'>成长备注</Label>
          <Textarea
            id='profile-note'
            rows={4}
            placeholder='只有你能看到，如：最近状态、家长沟通要点'
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button
            size='sm'
            disabled={note === s.note}
            onClick={() => {
              updateProfile(s.classId, s.id, { note: note.trim() })
              toast.success('备注已保存')
            }}
          >
            保存备注
          </Button>
        </div>

        <AttendanceSummary studentId={s.id} />
        <SubmissionSummary student={s} />
      </div>
    </>
  )
}

function AttendanceSummary({ studentId }: { studentId: string }) {
  const overrides = useAttendance((st) => st.overrides)
  const days = schoolDaysThisMonth()
  const counts: Partial<Record<AttendanceStatus, number>> = {}
  for (const date of days) {
    const status = dayRecord(overrides, date, [studentId])[studentId]
    if (status) counts[status] = (counts[status] ?? 0) + 1
  }

  return (
    <section className='space-y-2'>
      <div className='flex items-center justify-between'>
        <h3 className='text-sm font-medium'>
          本月考勤 · {days.length} 个上学日
        </h3>
        <Button size='sm' variant='link' className='h-auto p-0' asChild>
          <Link to='/attendance'>去登记</Link>
        </Button>
      </div>
      <div className='grid grid-cols-5 gap-2 text-center'>
        {(Object.keys(attendanceMeta) as AttendanceStatus[]).map((k) => (
          <div key={k} className='rounded-md border py-2'>
            <div className='text-lg font-semibold'>{counts[k] ?? 0}</div>
            <div className='text-xs text-muted-foreground'>
              {attendanceMeta[k].label}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function SubmissionSummary({ student: s }: { student: Profile }) {
  const { assignments, submissions } = useAssignments()
  // 新增的学生不在旧作业的收缴表里，自然不会列出
  const rows = assignments
    .filter((a) => a.classId === s.classId && submissions[a.id]?.[s.id])
    .map((a) => ({ a, status: submissions[a.id][s.id] }))

  return (
    <section className='space-y-2'>
      <h3 className='text-sm font-medium'>作业收缴</h3>
      {rows.length === 0 && (
        <p className='text-sm text-muted-foreground'>暂无作业记录</p>
      )}
      <ul className='space-y-1'>
        {rows.map(({ a, status }) => (
          <li key={a.id}>
            <Link
              to='/assignments/$assignmentId'
              params={{ assignmentId: a.id }}
              className='flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent'
            >
              <span className='truncate'>{a.title}</span>
              <Badge variant={isHandedIn(status) ? 'outline' : 'destructive'}>
                {submissionMeta[status].label}
              </Badge>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
