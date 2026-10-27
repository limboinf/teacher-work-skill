import {
  type Assignment,
  type AssignmentStatus,
  assignments as seedAssignments,
  classStudents,
} from '@/data/mock'
import { create } from 'zustand'
import {
  type SubmissionStatus,
  type Submissions,
  isHandedIn,
  seedSubmissions,
} from './data'

// 演示版作业数据只活在本次浏览会话里：收缴登记、上传照片、新建作业都不落库
type AssignmentsState = {
  assignments: Assignment[]
  submissions: Record<string, Submissions>
  // 已上传照片的学生 id，按作业存
  photos: Record<string, string[]>
  addAssignment: (
    input: Pick<Assignment, 'title' | 'classId' | 'dueDate'>
  ) => string
  setSubmission: (
    id: string,
    studentId: string,
    status: SubmissionStatus
  ) => void
  markAllHandedIn: (id: string) => void
  addPhotos: (id: string, studentIds: string[]) => void
  setStatus: (id: string, status: AssignmentStatus) => void
}

// 已交的人默认已经有照片；收集中的作业还没开始上传
function seedPhotos(a: Assignment, subs: Submissions) {
  if (a.status === 'collecting') return []
  return Object.keys(subs).filter((id) => isHandedIn(subs[id]))
}

const initialSubmissions = Object.fromEntries(
  seedAssignments.map((a) => [a.id, seedSubmissions(a)])
)

export const useAssignments = create<AssignmentsState>()((set) => ({
  assignments: seedAssignments,
  submissions: initialSubmissions,
  photos: Object.fromEntries(
    seedAssignments.map((a) => [a.id, seedPhotos(a, initialSubmissions[a.id])])
  ),
  addAssignment: (input) => {
    const id = `a${Date.now()}`
    const list = classStudents(input.classId)
    set((s) => ({
      assignments: [
        {
          ...input,
          id,
          status: 'collecting',
          submitted: 0,
          total: list.length,
          pendingReview: 0,
          accuracy: null,
          hasAnswerKey: false,
        },
        ...s.assignments,
      ],
      submissions: {
        ...s.submissions,
        [id]: Object.fromEntries(list.map((st) => [st.id, 'missing' as const])),
      },
      photos: { ...s.photos, [id]: [] },
    }))
    return id
  },
  setSubmission: (id, studentId, status) =>
    set((s) => ({
      submissions: {
        ...s.submissions,
        [id]: { ...s.submissions[id], [studentId]: status },
      },
    })),
  markAllHandedIn: (id) =>
    set((s) => ({
      submissions: {
        ...s.submissions,
        [id]: Object.fromEntries(
          Object.entries(s.submissions[id]).map(([sid, st]) => [
            sid,
            isHandedIn(st) ? st : st === 'pending' ? 'late' : 'submitted',
          ])
        ),
      },
    })),
  addPhotos: (id, studentIds) =>
    set((s) => ({
      photos: {
        ...s.photos,
        [id]: [...new Set([...(s.photos[id] ?? []), ...studentIds])],
      },
    })),
  setStatus: (id, status) =>
    set((s) => ({
      assignments: s.assignments.map((a) =>
        a.id === id ? { ...a, status } : a
      ),
    })),
}))
