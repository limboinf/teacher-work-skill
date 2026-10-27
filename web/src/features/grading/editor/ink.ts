// 笔迹几何：所有坐标都在原图像素空间，输出闭合的填充路径（与 annotations.py 的 path 结构一致）。
import { getStroke, type StrokeOptions } from 'perfect-freehand'
import { type Point } from '../api'

export type InputPoint = [number, number, number]

const avg = (a: number, b: number) => (a + b) / 2
const fmt = (n: number) => n.toFixed(2)

// perfect-freehand 官方推荐的轮廓转路径写法：绝对坐标、x,y 成对
export function outlineToPath(outline: number[][]): string {
  if (outline.length < 4) return ''
  let [a, b] = outline
  const c = outline[2]
  let d = `M${fmt(a[0])},${fmt(a[1])} Q${fmt(b[0])},${fmt(b[1])} ${fmt(avg(b[0], c[0]))},${fmt(avg(b[1], c[1]))} T`
  for (let i = 2; i < outline.length - 1; i++) {
    a = outline[i]
    b = outline[i + 1]
    d += `${fmt(avg(a[0], b[0]))},${fmt(avg(a[1], b[1]))} `
  }
  return d + 'Z'
}

export type PenKind = 'pen' | 'highlighter'

export function penOptions(
  kind: PenKind,
  size: number,
  simulatePressure: boolean
): StrokeOptions {
  if (kind === 'highlighter') {
    return {
      size: size * 4,
      thinning: 0,
      smoothing: 0.6,
      streamline: 0.6,
      simulatePressure: false,
    }
  }
  // 中性笔：起笔略钝、行笔有粗细变化、收笔带锋
  return {
    size,
    thinning: 0.55,
    smoothing: 0.5,
    streamline: 0.45,
    simulatePressure,
    start: { taper: size * 1.5, cap: true },
    end: { taper: size * 3, cap: true },
  }
}

export function strokePath(points: InputPoint[], options: StrokeOptions) {
  return outlineToPath(getStroke(points, options))
}

// ---------- 程序化的“老师手写”符号 ----------

// 固定种子：同一位置每次重绘的笔形完全一致
function random(seed: number) {
  let s = Math.abs(Math.floor(seed)) % 2147483647 || 1
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

// 沿折线插值出带速度变化的采样点，喂给 perfect-freehand 产生自然笔锋
function sample(
  path: Point[],
  rand: () => number,
  jitter: number
): InputPoint[] {
  const out: InputPoint[] = []
  for (let i = 0; i < path.length - 1; i++) {
    const [x1, y1] = path[i]
    const [x2, y2] = path[i + 1]
    const steps = 10
    for (let t = 0; t < steps; t++) {
      const k = t / steps
      out.push([
        x1 + (x2 - x1) * k + (rand() - 0.5) * jitter,
        y1 + (y2 - y1) * k + (rand() - 0.5) * jitter,
        0.5,
      ])
    }
  }
  const last = path[path.length - 1]
  out.push([last[0], last[1], 0.5])
  return out
}

const markOptions = (size: number): StrokeOptions => ({
  size: Math.max(size * 0.09, 3),
  thinning: 0.6,
  smoothing: 0.6,
  streamline: 0.3,
  simulatePressure: true,
  start: { taper: size * 0.08 },
  end: { taper: size * 0.35 },
})

export type MarkShape = 'check' | 'cross' | 'half' | 'circle' | 'question'

// (cx, cy) 为符号中心，size 为符号高度；返回一组填充路径
export function markPaths(
  shape: MarkShape,
  cx: number,
  cy: number,
  size: number,
  seed: number
) {
  const rand = random(seed)
  const j = size * 0.03
  const tilt = (rand() - 0.5) * 0.15
  const p = (dx: number, dy: number): Point => {
    // 轻微随机倾斜，避免所有勾长得一模一样
    const x = dx * Math.cos(tilt) - dy * Math.sin(tilt)
    const y = dx * Math.sin(tilt) + dy * Math.cos(tilt)
    return [cx + x * size, cy + y * size]
  }
  const draw = (pts: Point[], scale = 1) =>
    strokePath(sample(pts, rand, j), markOptions(size * scale))

  switch (shape) {
    case 'check':
      return [draw([p(-0.45, -0.02), p(-0.15, 0.32), p(0.55, -0.5)])]
    case 'half':
      return [
        draw([p(-0.45, -0.02), p(-0.15, 0.32), p(0.55, -0.5)]),
        draw([p(0.05, -0.05), p(0.35, 0.25)], 0.8),
      ]
    case 'cross':
      return [
        draw([p(-0.38, -0.4), p(0.4, 0.38)]),
        draw([p(0.38, -0.42), p(-0.36, 0.4)]),
      ]
    case 'circle': {
      const pts: Point[] = []
      for (let i = 0; i <= 26; i++) {
        const a = -Math.PI / 2 + (i / 24) * Math.PI * 2
        const r = 0.5 + (i > 24 ? 0.04 : 0)
        pts.push(p(Math.cos(a) * r * 1.3, Math.sin(a) * r * 0.85))
      }
      return [draw(pts, 0.8)]
    }
    case 'question':
      return [
        draw(
          [
            p(-0.22, -0.28),
            p(-0.05, -0.45),
            p(0.2, -0.38),
            p(0.2, -0.15),
            p(0, 0.02),
            p(0, 0.18),
          ],
          0.8
        ),
        draw([p(0, 0.38), p(0.02, 0.42)], 0.9),
      ]
  }
}

// ---------- 路径变换（仅处理绝对坐标 x,y 对） ----------

// 本编辑器与旧版画布的路径都只用 M/L/Q/T/C/Z 绝对命令，参数全是坐标对，
// 所以按出现顺序交替平移 x、y 即可（兼容逗号和空格两种分隔）
const NUMBER = /-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi

export function translatePath(d: string, dx: number, dy: number) {
  let index = 0
  return d.replace(NUMBER, (n) =>
    fmt(Number(n) + (index++ % 2 === 0 ? dx : dy))
  )
}

export function boxOf(points: Point[]) {
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const x1 = Math.min(...xs)
  const y1 = Math.min(...ys)
  return {
    x: x1,
    y: y1,
    width: Math.max(...xs) - x1,
    height: Math.max(...ys) - y1,
  }
}
