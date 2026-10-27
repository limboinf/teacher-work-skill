import { create } from 'zustand'
import { type AttendanceStatus, type DayRecord, seedStatus } from './data'

// 只存老师改过的记录；没改过的回落到示例种子，所以任意日期都不用预先生成
type AttendanceState = {
  overrides: Record<string, DayRecord>
  setStatus: (date: string, studentId: string, status: AttendanceStatus) => void
  setAll: (date: string, studentIds: string[], status: AttendanceStatus) => void
}

export const useAttendance = create<AttendanceState>()((set) => ({
  overrides: {},
  setStatus: (date, studentId, status) =>
    set((s) => ({
      overrides: {
        ...s.overrides,
        [date]: { ...s.overrides[date], [studentId]: status },
      },
    })),
  setAll: (date, studentIds, status) =>
    set((s) => ({
      overrides: {
        ...s.overrides,
        [date]: {
          ...s.overrides[date],
          ...Object.fromEntries(studentIds.map((id) => [id, status])),
        },
      },
    })),
}))

// 某天若干学生的实际状态：老师改过的优先，否则用种子
export function dayRecord(
  overrides: Record<string, DayRecord>,
  date: string,
  studentIds: string[]
): DayRecord {
  return Object.fromEntries(
    studentIds.map((id) => [id, overrides[date]?.[id] ?? seedStatus(date, id)])
  )
}
