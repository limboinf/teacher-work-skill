import { describe, expect, it } from 'vitest'
import { type Point, type Question } from '../api'
import {
  obstaclesOf,
  othersOf,
  overlaps,
  placeCheck,
  placeGlyph,
  type Box,
} from './ink-placement'

const box = (points: Point[] | undefined): Box | null => {
  if (!points || points.length < 4) return null
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  }
}

// 一页 1000×1400 的口算：四个填空横排一行，每个答案框很窄
const answer = (x: number, y: number) => ({
  handwriting: '7',
  is_correct: true,
  right_answer: '7',
  analysis: '',
  box: [
    [x, y],
    [x + 40, y],
    [x + 40, y + 40],
    [x, y + 40],
  ] as Point[],
})
const questions: Question[] = [
  {
    index: '1',
    type: '填空',
    title: '3+4=   5+2=   6+1=   2+2=',
    knowledge_points: [],
    answers: [
      answer(200, 300),
      answer(400, 300),
      answer(600, 300),
      answer(800, 300),
    ],
  },
]

describe('ink placement avoids handwriting', () => {
  it('collects padded question and answer boxes as obstacles', () => {
    const obstacles = obstaclesOf([
      {
        ...questions[0],
        box: [
          [100, 250],
          [900, 250],
          [900, 350],
          [100, 350],
        ],
      },
    ])
    // 题框 + 4 个作答框
    expect(obstacles).toHaveLength(5)
    // 作答框外扩 max(w,h)*4% = 1.6
    expect(obstacles[1]).toEqual({
      x: 198.4,
      y: 298.4,
      width: 43.2,
      height: 43.2,
    })
    expect(
      overlaps(obstacles[1], { x: 250, y: 310, width: 10, height: 10 })
    ).toBe(false)
    expect(
      overlaps(obstacles[1], { x: 230, y: 310, width: 10, height: 10 })
    ).toBe(true)
  })

  it('puts a cross beside a narrow answer without covering the neighbour', () => {
    const obstacles = obstaclesOf(questions)
    const target = box(questions[0].answers[1].box)!
    const [cx, cy] = placeGlyph(
      target,
      40,
      1000,
      1400,
      othersOf(obstacles, target)
    )
    // 第二个候选（右侧同行）会撞到第三个作答框，所以应落到别的空白处，而不是压在相邻作答上
    const glyph = { x: cx - 24, y: cy - 24, width: 48, height: 48 }
    for (const o of othersOf(obstacles, target))
      expect(overlaps(glyph, o, 4)).toBe(false)
    expect(cx).toBeGreaterThan(0)
  })

  it('keeps a check inside a wide answer but moves it out of a cramped one', () => {
    const wide: Box = { x: 100, y: 100, width: 300, height: 80 }
    const tight: Box = { x: 400, y: 100, width: 40, height: 40 }
    const [vx] = placeCheck(wide, 60, 1000, 1400, [tight])
    // 宽答案：默认落在答案右下（老师习惯压着答案打勾），没有避让需求时第一个候选即胜出
    expect(vx).toBeCloseTo(100 + 300 * 0.62)
    // 窄答案且右侧紧贴另一作答：会往后面的候选挪，不再压在邻居上
    const [tx, ty] = placeCheck(tight, 60, 1000, 1400, [wide])
    const mark = { x: tx - 30, y: ty - 63, width: 78, height: 66 }
    expect(overlaps(mark, wide, 5)).toBe(false)
  })

  it('falls back to the first candidate when the page is full', () => {
    const everywhere = [{ x: 0, y: 0, width: 1000, height: 1400 }]
    const r = placeGlyph(
      { x: 100, y: 100, width: 40, height: 40 },
      40,
      1000,
      1400,
      everywhere
    )
    expect(r).toEqual([100 + 40 + 40 * 0.75, 120])
  })
})
