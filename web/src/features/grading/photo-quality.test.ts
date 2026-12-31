import { describe, expect, it } from 'vitest'
import { isUploadAccepted } from './api'
import {
  describeIssues,
  inspectImageData,
  INTERRUPTING_ISSUES,
  type QualityIssue,
} from './photo-quality'

type Paint = (x: number, y: number) => number

// 合成一张 320 边长的灰度照片：纸面白底带稀疏「字迹」，背景是暗色桌面
function frame(width: number, height: number, paint: Paint): ImageData {
  const image = new ImageData(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = Math.max(0, Math.min(255, Math.round(paint(x, y))))
      const i = (y * width + x) * 4
      image.data[i] = image.data[i + 1] = image.data[i + 2] = value
      image.data[i + 3] = 255
    }
  }
  return image
}

// 字迹占约 12%，保证「纸上最暗的 5%」一定落在笔迹上
const paper =
  (ink: number, white: number): Paint =>
  (x, y) =>
    y % 10 < 3 && x % 5 < 2 ? ink : white

const onDesk =
  (page: Paint, inside: (x: number, y: number) => boolean): Paint =>
  (x, y) =>
    inside(x, y) ? page(x, y) : 22

const rectangle = (
  cx: number,
  cy: number,
  w: number,
  h: number,
  angleDeg = 0
) => {
  const cos = Math.cos((angleDeg * Math.PI) / 180)
  const sin = Math.sin((angleDeg * Math.PI) / 180)
  return (x: number, y: number) => {
    const dx = x - cx
    const dy = y - cy
    return (
      Math.abs(dx * cos + dy * sin) <= w / 2 &&
      Math.abs(dy * cos - dx * sin) <= h / 2
    )
  }
}

const SHARP = { laplacian: 5000 }

describe('inspectImageData', () => {
  it('passes a sharp, well-lit page that fills the frame', () => {
    const report = inspectImageData(frame(240, 320, paper(40, 235)), SHARP)
    expect(report.issues).toEqual([])
    expect(report.metrics.paper).toBe(1)
  })

  it('flags flat, edge-less frames as blurry and accepts an explicit sharpness', () => {
    const gradient = frame(120, 160, (x) => x)
    expect(inspectImageData(gradient).issues).toContain('blur')
    expect(inspectImageData(gradient, SHARP).issues).not.toContain('blur')
  })

  it('flags dark pages and washed-out pages separately', () => {
    const dark = inspectImageData(frame(240, 320, paper(20, 60)), SHARP)
    expect(dark.issues).toContain('dark')
    // 暗光下倾角不可信：纸面铺满画面，不该连带报倾斜或缺角
    expect(dark.issues).toEqual(['dark'])

    const washed = inspectImageData(frame(240, 320, paper(190, 250)), SHARP)
    expect(washed.issues).toEqual(['overexposed'])

    // 很亮但笔迹仍然清楚的照片不算过曝
    const bright = inspectImageData(frame(240, 320, paper(80, 250)), SHARP)
    expect(bright.issues).toEqual([])
  })

  it('measures the tilt of a rotated page on a desk', () => {
    const inside = rectangle(120, 160, 150, 210, 12)
    const report = inspectImageData(
      frame(240, 320, onDesk(paper(40, 235), inside)),
      SHARP
    )
    expect(report.metrics.tilt).toBeGreaterThan(9)
    expect(report.metrics.tilt).toBeLessThan(15)
    expect(report.issues).toEqual(['tilted'])
  })

  it('flags pages that are too far away or clipped on opposing sides', () => {
    const small = rectangle(120, 160, 60, 80)
    expect(
      inspectImageData(frame(240, 320, onDesk(paper(40, 235), small)), SHARP)
        .issues
    ).toEqual(['too_small'])

    // 纸张左右两边都出了画面，只剩中间一截
    const clipped = rectangle(120, 160, 300, 180)
    expect(
      inspectImageData(frame(240, 320, onDesk(paper(40, 235), clipped)), SHARP)
        .issues
    ).toEqual(['cropped'])
  })

  it('does not call a page clipped when only a corner runs out of frame', () => {
    const corner = rectangle(70, 110, 200, 260)
    const report = inspectImageData(
      frame(240, 320, onDesk(paper(40, 235), corner)),
      SHARP
    )
    expect(report.issues).toEqual([])
  })
})

describe('upload helpers', () => {
  it('labels issues in a stable order', () => {
    const issues: QualityIssue[] = ['too_small', 'blur']
    expect(describeIssues(issues)).toBe('离得太远、模糊')
    expect(describeIssues([])).toBe('')
  })

  it('only interrupts burst capture for problems a retake can fix', () => {
    expect(INTERRUPTING_ISSUES).toEqual(['blur', 'dark', 'tilted', 'too_small'])
  })

  it('accepts images and PDFs, falling back to the extension for PDFs', () => {
    expect(
      isUploadAccepted(new File(['x'], 'a.png', { type: 'image/png' }))
    ).toBe(true)
    expect(
      isUploadAccepted(new File(['x'], 'b.pdf', { type: 'application/pdf' }))
    ).toBe(true)
    expect(isUploadAccepted(new File(['x'], 'c.pdf', { type: '' }))).toBe(true)
    expect(
      isUploadAccepted(new File(['x'], 'd.txt', { type: 'text/plain' }))
    ).toBe(false)
    expect(
      isUploadAccepted(new File(['x'], 'e.webp', { type: 'image/webp' }))
    ).toBe(false)
  })
})
