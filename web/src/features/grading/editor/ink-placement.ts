import { type Question } from '../api'
import { boxOf } from './ink'

// 批注避让：勾叉只落在空白处。与后端 homework_marker.ink_obstacles / HTML 报告里的 placeCheck、placeGlyph
// 保持同一套规则，导出的 HTML/PNG 与编辑器里看到的位置一致。

export type Box = { x: number; y: number; width: number; height: number }

// 障碍 = 本页全部题目框与作答框（外扩 max(w,h)*4%）
export function obstaclesOf(questions: Question[]): Box[] {
  const out: Box[] = []
  for (const q of questions) {
    for (const box of [q.box, ...q.answers.map((a) => a.box)]) {
      if (!box || box.length < 4) continue
      const r = boxOf(box)
      if (r.width < 1 || r.height < 1) continue
      const pad = Math.max(r.width, r.height) * 0.04
      out.push({
        x: r.x - pad,
        y: r.y - pad,
        width: r.width + 2 * pad,
        height: r.height + 2 * pad,
      })
    }
  }
  return out
}

export function overlaps(a: Box, b: Box, pad = 0) {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  )
}

function inside(b: Box, W: number, H: number) {
  return b.x >= 0 && b.y >= 0 && b.x + b.width <= W && b.y + b.height <= H
}

function sameRect(a: Box, b: Box) {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  )
}

// 对勾底点候选：答案右下角内 → 右侧 → 右上 → 下方 → 左上
export function placeCheck(
  r: Box,
  s: number,
  W: number,
  H: number,
  blocks: Box[]
): [number, number] {
  const candidates: [number, number][] = [
    [r.x + r.width * 0.62, r.y + r.height * 0.92],
    [r.x + r.width + s * 0.75, r.y + r.height * 0.9],
    [r.x + r.width + s * 0.2, r.y - s * 0.35],
    [r.x + r.width * 0.62, r.y + r.height + s * 0.95],
    [r.x - s * 0.1, r.y - s * 0.4],
  ]
  for (const [vx, vy] of candidates) {
    const box = {
      x: vx - s * 0.5,
      y: vy - s * 1.05,
      width: s * 1.3,
      height: s * 1.1,
    }
    if (inside(box, W, H) && !blocks.some((o) => overlaps(box, o, s * 0.08)))
      return [vx, vy]
  }
  return candidates[0]
}

// 叉 / 问号中心候选：答案右侧同行 → 右上 → 右下 → 左侧 → 上方 → 下方
export function placeGlyph(
  r: Box,
  s: number,
  W: number,
  H: number,
  blocks: Box[]
): [number, number] {
  const cy = r.y + r.height / 2
  const candidates: [number, number][] = [
    [r.x + r.width + s * 0.75, cy],
    [r.x + r.width + s * 0.75, r.y - s * 0.55],
    [r.x + r.width + s * 0.75, r.y + r.height + s * 0.55],
    [r.x - s * 0.75, cy],
    [r.x + r.width / 2, r.y - s * 0.65],
    [r.x + r.width / 2, r.y + r.height + s * 0.65],
  ]
  for (const [cx, cyy] of candidates) {
    const box = {
      x: cx - s * 0.6,
      y: cyy - s * 0.6,
      width: s * 1.2,
      height: s * 1.2,
    }
    if (inside(box, W, H) && !blocks.some((o) => overlaps(box, o, s * 0.1)))
      return [cx, cyy]
  }
  return candidates[0]
}

// 排除自己这个框：对勾本来就压在答案上，只避让其它题/作答框
export const othersOf = (obstacles: Box[], own: Box) =>
  obstacles.filter((o) => !sameRect(o, own))
