import { useReducer } from 'react'
import { type Annotation, type MarkPlacement } from '../api'

// 一次可撤销的编辑快照：老师笔迹 + 改判 + 判定标记摆放（后两者键为 "题序-作答序"）
export type Snapshot = {
  items: Annotation[]
  verdicts: Record<string, boolean | null>
  marks: Record<string, MarkPlacement>
}

type State = { present: Snapshot; past: Snapshot[]; future: Snapshot[] }

type Action =
  | { type: 'commit'; update: (s: Snapshot) => Snapshot }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset'; snapshot: Snapshot }

const HISTORY_LIMIT = 200

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'commit':
      return {
        present: action.update(state.present),
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        future: [],
      }
    case 'undo': {
      const previous = state.past[state.past.length - 1]
      if (!previous) return state
      return {
        present: previous,
        past: state.past.slice(0, -1),
        future: [state.present, ...state.future],
      }
    }
    case 'redo': {
      const [next, ...rest] = state.future
      if (!next) return state
      return {
        present: next,
        past: [...state.past, state.present],
        future: rest,
      }
    }
    case 'reset':
      return { present: action.snapshot, past: [], future: [] }
  }
}

export const verdictKey = (questionIndex: number, answerIndex: number) =>
  `${questionIndex}-${answerIndex}`

export function useEditorState(initial: Snapshot) {
  const [state, dispatch] = useReducer(reducer, {
    present: initial,
    past: [],
    future: [],
  })
  // 更新函数在 reducer 内基于最新状态执行，同一事件里的多次提交不会互相覆盖
  const commit = (update: (s: Snapshot) => Snapshot) =>
    dispatch({ type: 'commit', update })

  return {
    snapshot: state.present,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    undo: () => dispatch({ type: 'undo' }),
    redo: () => dispatch({ type: 'redo' }),
    reset: (snapshot: Snapshot) => dispatch({ type: 'reset', snapshot }),
    addItem: (item: Annotation) =>
      commit((s) => ({ ...s, items: [...s.items, item] })),
    removeItems: (ids: string[]) =>
      commit((s) => ({
        ...s,
        items: s.items.filter((i) => !ids.includes(i.id)),
      })),
    replaceItem: (item: Annotation) =>
      commit((s) => ({
        ...s,
        items: s.items.map((i) => (i.id === item.id ? item : i)),
      })),
    setVerdict: (key: string, value: boolean | null) =>
      commit((s) => ({ ...s, verdicts: { ...s.verdicts, [key]: value } })),
    setMark: (key: string, mark: MarkPlacement) =>
      commit((s) => ({ ...s, marks: { ...s.marks, [key]: mark } })),
  }
}
