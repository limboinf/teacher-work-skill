import { eachDayOfInterval, format, isWeekend, startOfMonth } from 'date-fns'

export type AttendanceStatus = 'present' | 'late' | 'early' | 'leave' | 'absent'

export const attendanceMeta: Record<
  AttendanceStatus,
  { label: string; activeClass: string }
> = {
  present: { label: '出勤', activeClass: 'bg-emerald-600 text-white' },
  late: { label: '迟到', activeClass: 'bg-amber-500 text-white' },
  early: { label: '早退', activeClass: 'bg-orange-500 text-white' },
  leave: { label: '请假', activeClass: 'bg-sky-600 text-white' },
  absent: { label: '缺勤', activeClass: 'bg-red-600 text-white' },
}

export type DayRecord = Record<string, AttendanceStatus | undefined>

export const today = () => format(new Date(), 'yyyy-MM-dd')

// 固定种子的伪随机：同一天同一个人每次刷新结果一致
function seeded(text: string) {
  let h = 0
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0
  const x = Math.sin(h) * 10000
  return x - Math.floor(x)
}

// 今天及以前的上学日有示例记录，大部分出勤；周末和未来日期留空，等老师登记
export function seedStatus(
  date: string,
  studentId: string
): AttendanceStatus | undefined {
  if (date > today() || isWeekend(new Date(date))) return undefined
  const r = seeded(`${date}|${studentId}`)
  if (r < 0.03) return 'late'
  if (r < 0.05) return 'leave'
  if (r < 0.06) return 'early'
  if (r < 0.065) return 'absent'
  return 'present'
}

export function countDay(record: DayRecord) {
  const values = Object.values(record)
  const count = (s: AttendanceStatus) => values.filter((v) => v === s).length
  return {
    recorded: values.filter(Boolean).length,
    present: count('present'),
    late: count('late'),
    early: count('early'),
    leave: count('leave'),
    absent: count('absent'),
  }
}

// 本月截至今天的上学日，档案里的考勤汇总用
export function schoolDaysThisMonth() {
  const now = new Date()
  return eachDayOfInterval({ start: startOfMonth(now), end: now })
    .filter((d) => !isWeekend(d))
    .map((d) => format(d, 'yyyy-MM-dd'))
}
