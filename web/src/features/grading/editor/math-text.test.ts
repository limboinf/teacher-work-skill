import { describe, expect, it } from 'vitest'
import { normalizeMath, plainText, renderMath, richSegments } from './math-text'

describe('math text helpers', () => {
  it('normalizes cloud delimiters and literal newlines without breaking commands', () => {
    expect(normalizeMath('\\(x+1\\) 和 \\neq')).toBe('$x+1$ 和 \\neq')
    expect(normalizeMath('第一行\\n第二行 \\nu')).toBe('第一行  \n第二行 \\nu')
    expect(normalizeMath('```\\(a\\)```')).toBe('```\\(a\\)```')
    expect(normalizeMath('a \\[b\\] c')).toBe('a \n\n$$\nb\n$$\n\n c')
  })

  it('splits segments and marks display math', () => {
    expect(richSegments('计算 $\\frac{1}{2}$ 然后 $$x^2$$ 完成')).toEqual([
      { math: false, display: false, text: '计算 ' },
      { math: true, display: false, text: '\\frac{1}{2}' },
      { math: false, display: false, text: ' 然后 ' },
      { math: true, display: true, text: 'x^2' },
      { math: false, display: false, text: ' 完成' },
    ])
  })

  it('renders formulas with KaTeX and never trusts raw HTML', () => {
    const html = renderMath('\\frac{1}{2}', false)
    expect(html).toContain('katex')
    expect(renderMath('<script>', false)).not.toContain('<script>')
  })

  it('falls back to readable plain text', () => {
    expect(plainText('$\\frac{1}{2}$ + $\\sqrt{4}$ = $1^2$')).toBe(
      '1/2 + √(4) = 1²'
    )
    expect(plainText('$\\angle ABC \\le 90^\\circ$')).toBe('∠ ABC ≤ 90°')
    expect(plainText('无公式')).toBe('无公式')
  })
})
