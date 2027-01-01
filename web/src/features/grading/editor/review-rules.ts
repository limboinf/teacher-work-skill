import { type Answer, type Point, type Verdict } from '../api'

// 复核台的共享判定规则：哪些作答需要人看、哪些可以直接批量确认。

export const verdictText = (v: Verdict) =>
  v === true ? '对' : v === false ? '错' : v === 'partial' ? '半对' : '待定'

// 得分系数：对 1、半对 0.5、错/待定 0
export const scoreOf = (v: Verdict) =>
  v === true ? 1 : v === 'partial' ? 0.5 : 0

export const fmtScore = (v: number) =>
  Number.isInteger(v) ? String(v) : v.toFixed(1)

export const needsReview = (answer: Answer, value: Verdict) =>
  Boolean(answer.needs_review) ||
  value === null ||
  answer.llm_review?.agree === false ||
  (answer.review_flags?.length ?? 0) > 0

// 高置信度：判定明确、没有任何系统标记，LLM 若复核过则置信度须为 high
export const isHighConfidence = (answer: Answer, value: Verdict) =>
  value !== null &&
  !needsReview(answer, value) &&
  answer.llm_review?.confidence !== 'low' &&
  answer.llm_review?.confidence !== 'medium'

export const QUICK_COMMENTS = [
  '认真！',
  '字迹工整',
  '有进步',
  '注意审题',
  '计算再细心些',
  '步骤要写完整',
  '再检查一遍',
  '请订正后重交',
]

const RECENT_KEY = 'grading-recent-comments'
const RECENT_LIMIT = 6

export function readRecentComments(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list)
      ? list
          .filter((item): item is string => typeof item === 'string')
          .slice(0, RECENT_LIMIT)
      : []
  } catch {
    return []
  }
}

export function rememberComments(comments: string[]) {
  const fresh = comments.map((c) => c.trim()).filter(Boolean)
  if (!fresh.length) return
  const merged = [
    ...fresh.reverse(),
    ...readRecentComments().filter((c) => !fresh.includes(c)),
  ].slice(0, RECENT_LIMIT)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(merged))
  } catch {
    // 存储不可用时只是没有“最近使用”
  }
}

export type CropRect = { x: number; y: number; w: number; h: number }

function rectOf(
  points: Point[] | undefined
): [number, number, number, number] | null {
  if (!points || points.length < 3) return null
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const x0 = Math.min(...xs)
  const x1 = Math.max(...xs)
  const y0 = Math.min(...ys)
  const y1 = Math.max(...ys)
  return x1 - x0 < 1 || y1 - y0 < 1 ? null : [x0, y0, x1 - x0, y1 - y0]
}

// 与后端 learning_report.crop_box 一致：作答框向外扩一点上下文，不出页
export function cropBox(
  points: Point[] | undefined,
  width: number,
  height: number,
  { scale = 2.2, minW = 160, minH = 120 } = {}
): CropRect | null {
  const rect = rectOf(points)
  if (!rect || !(width > 0) || !(height > 0)) return null
  const [x, y, w, h] = rect
  let boxW = Math.min(Math.max(w * scale, minW), width)
  let boxH = Math.min(Math.max(h * scale, minH), height)
  const cx = x + w / 2
  const cy = y + h / 2
  const left = Math.min(Math.max(cx - boxW / 2, 0), Math.max(width - boxW, 0))
  const top = Math.min(Math.max(cy - boxH / 2, 0), Math.max(height - boxH, 0))
  boxW = Math.min(boxW, width)
  boxH = Math.min(boxH, height)
  return {
    x: Math.round(left),
    y: Math.round(top),
    w: Math.round(boxW),
    h: Math.round(boxH),
  }
}
