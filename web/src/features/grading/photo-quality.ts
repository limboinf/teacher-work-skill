// 作业照片质量检查：在缩小的灰度图上判断模糊、过暗/过曝、倾斜、缺角与纸张过小。
// 纯计算、无依赖，手机连拍、桌面拖拽上传共用；有问题只提醒，不拦着上传。

export type QualityIssue =
  | 'blur'
  | 'dark'
  | 'overexposed'
  | 'tilted'
  | 'cropped'
  | 'too_small'

export const ISSUE_LABELS: Record<QualityIssue, string> = {
  blur: '模糊',
  dark: '太暗',
  overexposed: '过曝',
  tilted: '倾斜',
  cropped: '可能缺角',
  too_small: '离得太远',
}

export type QualityReport = {
  issues: QualityIssue[]
  metrics: {
    laplacian: number
    luma: number
    tilt: number
    paper: number
    paperLuma: number
    saturated: number
    ink: number
  }
}

// 清晰度要在接近原图的分辨率上量（缩小会把抖动糊掉的边缘抹平），其余在 320 边长上量
const SHARP_SIDE = 1024
const INSPECT_SIDE = 320
const BLUR_THRESHOLD = 60
const DARK_PAPER_MEAN = 90
// 过曝：纸面很亮，而且纸上最暗的 5% 也不够黑（笔迹被冲掉，OCR 很难读）
const BRIGHT_PAPER_MEAN = 215
const WASHED_INK_P05 = 165
// 以下只用于调试指标：纸面里顶到接近纯白的像素比例
const SATURATED = 245
const TILT_LIMIT = 8
const MIN_PAPER_RATIO = 0.35
const FILLS_FRAME_RATIO = 0.92
// 纸面轮廓要像个矩形，二阶矩估出来的倾角才可信
const MIN_BOX_FILL = 0.55
const DILATE_RADIUS = 3
const EDGE_MARGIN = DILATE_RADIUS + 2

type Luma = {
  width: number
  height: number
  values: Float32Array
  hist: Float64Array
}

function toLuma(image: ImageData): Luma {
  const { width, height, data } = image
  const values = new Float32Array(width * height)
  const hist = new Float64Array(256)
  for (let i = 0, p = 0; i < values.length; i++, p += 4) {
    const value = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]
    values[i] = value
    hist[Math.min(255, Math.max(0, value | 0))]++
  }
  return { width, height, values, hist }
}

// 拉普拉斯响应的方差越小越糊
function laplacianVariance({ width, height, values }: Luma): number {
  let sum = 0
  let sq = 0
  let count = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const lap =
        4 * values[i] -
        values[i - 1] -
        values[i + 1] -
        values[i - width] -
        values[i + width]
      sum += lap
      sq += lap * lap
      count++
    }
  }
  return count ? sq / count - (sum / count) ** 2 : 0
}

export function inspectImageData(
  image: ImageData,
  sharpness: { laplacian?: number } = {}
): QualityReport {
  const luma = toLuma(image)
  const size = luma.values.length
  const laplacian = sharpness.laplacian ?? laplacianVariance(luma)
  const issues: QualityIssue[] = []
  if (laplacian < BLUR_THRESHOLD) issues.push('blur')

  // 纸张：Otsu 阈值把亮纸和暗背景分开，取最大连通块估计纸面
  const paper = paperShape(luma)
  if (paper) {
    if (paper.mean < DARK_PAPER_MEAN) issues.push('dark')
    if (paper.mean > BRIGHT_PAPER_MEAN && paper.inkP05 > WASHED_INK_P05)
      issues.push('overexposed')
    // 暗光下纸面轮廓本身就不干净，倾角不可信，只报太暗
    if (paper.mean >= DARK_PAPER_MEAN && Math.abs(paper.tilt) > TILT_LIMIT)
      issues.push('tilted')
    if (paper.cutOff) issues.push('cropped')
    if (paper.ratio < MIN_PAPER_RATIO) issues.push('too_small')
  }
  const overall = size
    ? luma.hist.reduce((acc, bin, t) => acc + bin * t, 0) / size
    : 0
  return {
    issues,
    metrics: {
      laplacian: Math.round(laplacian),
      luma: Math.round(overall),
      tilt: paper ? Math.round(paper.tilt * 10) / 10 : 0,
      paper: paper ? Math.round(paper.ratio * 100) / 100 : 1,
      paperLuma: paper ? Math.round(paper.mean) : 0,
      saturated: paper ? Math.round(paper.saturated * 100) / 100 : 0,
      ink: paper ? paper.inkP05 : 0,
    },
  }
}

type PaperStats = { mean: number; saturated: number; inkP05: number }

type PaperShape = PaperStats & {
  tilt: number
  ratio: number
  // 对边或三边以上贴着画面，说明纸面被截掉了
  cutOff: boolean
}

function percentile(hist: Float64Array, fraction: number): number {
  const target = fraction * hist.reduce((total, bin) => total + bin, 0)
  let cumulative = 0
  for (let t = 0; t < 256; t++) {
    cumulative += hist[t]
    if (cumulative >= target) return t
  }
  return 255
}

function otsu(hist: Float64Array): number {
  const total = hist.reduce((acc, bin) => acc + bin, 0)
  let sumAll = 0
  for (let t = 0; t < 256; t++) sumAll += t * hist[t]
  let sumB = 0
  let weightB = 0
  let best = 0
  let threshold = 127
  for (let t = 0; t < 256; t++) {
    weightB += hist[t]
    if (!weightB) continue
    const weightF = total - weightB
    if (!weightF) break
    sumB += t * hist[t]
    const meanB = sumB / weightB
    const meanF = (sumAll - sumB) / weightF
    const between = weightB * weightF * (meanB - meanF) ** 2
    if (between > best) {
      best = between
      threshold = t
    }
  }
  return threshold
}

function paperShape({ width, height, values, hist }: Luma): PaperShape | null {
  if (width < 16 || height < 16) return null
  const threshold = otsu(hist)
  const bright = new Uint8Array(values.length)
  let brightCount = 0
  for (let i = 0; i < values.length; i++) {
    if (values[i] > threshold) {
      bright[i] = 1
      brightCount++
    }
  }
  if (brightCount < 64) return null

  // 先膨胀几个像素把字迹空洞和横线填上，让纸面连成一整块实心矩形，再量倾角
  const solid = dilate(bright, width, height, DILATE_RADIUS)
  // 最大连通块（4 邻域），顺手记外接框和贴了哪几条边；每个块打上标签，之后好只统计纸面内部的像素
  const visited = new Uint8Array(values.length)
  const labels = new Int32Array(values.length)
  let best: {
    area: number
    sx: number
    sy: number
    sxx: number
    syy: number
    sxy: number
    sides: number
    box: number
    label: number
  } | null = null
  const stack: number[] = []
  let label = 0
  for (let start = 0; start < solid.length; start++) {
    if (!solid[start] || visited[start]) continue
    label++
    let area = 0
    let sx = 0
    let sy = 0
    let sxx = 0
    let syy = 0
    let sxy = 0
    let sides = 0
    let minX = width
    let minY = height
    let maxX = 0
    let maxY = 0
    stack.push(start)
    visited[start] = 1
    while (stack.length) {
      const i = stack.pop()!
      const x = i % width
      const y = (i - x) / width
      area++
      labels[i] = label
      sx += x
      sy += y
      sxx += x * x
      syy += y * y
      sxy += x * y
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      // 外圈几像素内算贴边（膨胀会把边缘往外推 DILATE_RADIUS 像素）
      if (x < EDGE_MARGIN) sides |= 1
      if (x >= width - EDGE_MARGIN) sides |= 2
      if (y < EDGE_MARGIN) sides |= 4
      if (y >= height - EDGE_MARGIN) sides |= 8
      if (x > 0 && solid[i - 1] && !visited[i - 1]) {
        visited[i - 1] = 1
        stack.push(i - 1)
      }
      if (x < width - 1 && solid[i + 1] && !visited[i + 1]) {
        visited[i + 1] = 1
        stack.push(i + 1)
      }
      if (y > 0 && solid[i - width] && !visited[i - width]) {
        visited[i - width] = 1
        stack.push(i - width)
      }
      if (y < height - 1 && solid[i + width] && !visited[i + width]) {
        visited[i + width] = 1
        stack.push(i + width)
      }
    }
    if (!best || area > best.area)
      best = {
        area,
        sx,
        sy,
        sxx,
        syy,
        sxy,
        sides,
        box: (maxX - minX + 1) * (maxY - minY + 1),
        label,
      }
  }
  if (!best) return null
  const n = best.area
  // 纸面铺满整张照片时看不到边缘，无法判断倾斜或缺角
  if (n / values.length > FILLS_FRAME_RATIO)
    return {
      tilt: 0,
      ratio: 1,
      ...paperStats(values, width, height, labels, best.label),
      cutOff: false,
    }
  const cx = best.sx / n
  const cy = best.sy / n
  const mxx = best.sxx / n - cx * cx
  const myy = best.syy / n - cy * cy
  const mxy = best.sxy / n - cx * cy
  // 主轴方向；纸是长方形，主轴就是长边。轮廓不像矩形（外接框填充率低）或被画面截断时角度不可信
  const trustworthy = n / best.box >= MIN_BOX_FILL && best.sides === 0
  let tilt = trustworthy
    ? (0.5 * Math.atan2(2 * mxy, mxx - myy) * 180) / Math.PI
    : 0
  tilt = ((((tilt + 45) % 90) + 90) % 90) - 45
  const opposing = (best.sides & 3) === 3 || (best.sides & 12) === 12
  const cutOff = opposing || bitCount(best.sides) >= 3
  return {
    tilt,
    ratio: n / values.length,
    ...paperStats(values, width, height, labels, best.label),
    cutOff,
  }
}

// 纸面亮度、过曝比例和笔迹深浅：只统计纸面内部的像素（去掉膨胀时带进来的背景边）
function paperStats(
  values: Float32Array,
  width: number,
  height: number,
  labels: Int32Array,
  label: number
) {
  const inside = new Uint8Array(values.length)
  for (let i = 0; i < values.length; i++)
    inside[i] = labels[i] === label ? 1 : 0
  const core = erode(inside, width, height, DILATE_RADIUS)
  const hist = new Float64Array(256)
  let count = 0
  for (let i = 0; i < values.length; i++) {
    if (!core[i]) continue
    hist[values[i] | 0]++
    count++
  }
  if (!count) return { mean: 0, saturated: 0, inkP05: 255 }
  let sum = 0
  let saturated = 0
  for (let t = 0; t < 256; t++) {
    sum += t * hist[t]
    if (t >= SATURATED) saturated += hist[t]
  }
  return {
    mean: sum / count,
    saturated: saturated / count,
    inkP05: percentile(hist, 0.05),
  }
}

function erode(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue
      const from = Math.max(0, x - radius)
      const to = Math.min(width - 1, x + radius)
      let all = true
      for (let xx = from; xx <= to; xx++)
        if (!mask[row + xx]) {
          all = false
          break
        }
      if (all) out[row + x] = 1
    }
  }
  const result = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (!out[i]) continue
      const from = Math.max(0, y - radius)
      const to = Math.min(height - 1, y + radius)
      let all = true
      for (let yy = from; yy <= to; yy++)
        if (!out[yy * width + x]) {
          all = false
          break
        }
      if (all) result[i] = 1
    }
  }
  return result
}

function bitCount(value: number): number {
  let count = 0
  for (let v = value; v; v >>= 1) count += v & 1
  return count
}

function dilate(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  // 可分离的方形膨胀：先横向再纵向各扫一遍
  const out = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue
      const from = Math.max(0, x - radius)
      const to = Math.min(width - 1, x + radius)
      out.fill(1, row + from, row + to + 1)
    }
  }
  const result = new Uint8Array(mask.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!out[y * width + x]) continue
      const from = Math.max(0, y - radius)
      const to = Math.min(height - 1, y + radius)
      for (let yy = from; yy <= to; yy++) result[yy * width + x] = 1
    }
  }
  return result
}

function scaledCanvas(
  bitmap: ImageBitmap,
  maxSide: number
): CanvasRenderingContext2D | null {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(16, Math.round(bitmap.width * scale))
  canvas.height = Math.max(16, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return context
}

export async function inspectImageFile(
  file: Blob
): Promise<QualityReport | null> {
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) return null
  try {
    const detail = scaledCanvas(bitmap, SHARP_SIDE)
    const overview = scaledCanvas(bitmap, INSPECT_SIDE)
    if (!overview) return null
    const laplacian = detail
      ? laplacianVariance(
          toLuma(
            detail.getImageData(0, 0, detail.canvas.width, detail.canvas.height)
          )
        )
      : undefined
    return inspectImageData(
      overview.getImageData(
        0,
        0,
        overview.canvas.width,
        overview.canvas.height
      ),
      { laplacian }
    )
  } finally {
    bitmap.close()
  }
}

// 连拍时这些问题值得停下来看一眼；缺角/过曝只在缩略图上标出，不打断拍摄
export const INTERRUPTING_ISSUES: readonly QualityIssue[] = [
  'blur',
  'dark',
  'tilted',
  'too_small',
]

export const describeIssues = (issues: QualityIssue[]) =>
  issues.map((issue) => ISSUE_LABELS[issue]).join('、')
