import { type Student, classStudents, classes } from '@/data/mock'
import { create } from 'zustand'

export type Gender = '男' | '女'

// 名单在 mock 学生基础上补充的班务信息
export type Profile = Student & {
  gender: Gender
  seat: string
  dutyGroup: string
  note: string
  focus: boolean
}

// 每排 6 个座位，值日组按列分
const SEATS_PER_ROW = 6

function seatOf(index: number) {
  const row = Math.floor(index / SEATS_PER_ROW) + 1
  const col = (index % SEATS_PER_ROW) + 1
  return { seat: `第 ${row} 排 · 第 ${col} 组`, dutyGroup: `第 ${col} 组` }
}

// 少量示例备注，演示「成长备注」和「重点关注」
const seedNotes: Record<number, { note: string; focus?: boolean }> = {
  3: { note: '负责黑板报版面，需周五前确认', focus: true },
  11: { note: '体育课需注意膝盖旧伤，避免长跑' },
  17: { note: '最近作业字迹潦草，已和家长沟通', focus: true },
  26: { note: '数学课代表' },
}

function seedRoster(classId: string): Profile[] {
  return classStudents(classId).map((s, i) => ({
    ...s,
    gender: i % 2 === 0 ? '女' : '男',
    ...seatOf(i),
    note: seedNotes[i]?.note ?? '',
    focus: seedNotes[i]?.focus ?? false,
  }))
}

type RosterState = {
  rosters: Record<string, Profile[]>
  addStudent: (classId: string, input: { name: string; gender: Gender }) => void
  updateProfile: (
    classId: string,
    studentId: string,
    patch: Partial<Pick<Profile, 'note' | 'focus'>>
  ) => void
}

// 演示版名单只活在本次浏览会话里；作业收缴仍用 mock 原始名单，新增学生不会出现在旧作业里
export const useRoster = create<RosterState>()((set) => ({
  rosters: Object.fromEntries(classes.map((c) => [c.id, seedRoster(c.id)])),
  addStudent: (classId, { name, gender }) =>
    set((s) => {
      const list = s.rosters[classId]
      // 新学号接在最后一个学号后面，班级前缀沿用
      const last = list[list.length - 1]
      const no = String(Number(last.no) + 1).padStart(last.no.length, '0')
      const student: Profile = {
        id: `${classId}-new-${Date.now()}`,
        no,
        name,
        classId,
        gender,
        ...seatOf(list.length),
        note: '',
        focus: false,
      }
      return { rosters: { ...s.rosters, [classId]: [...list, student] } }
    }),
  updateProfile: (classId, studentId, patch) =>
    set((s) => ({
      rosters: {
        ...s.rosters,
        [classId]: s.rosters[classId].map((p) =>
          p.id === studentId ? { ...p, ...patch } : p
        ),
      },
    })),
}))
