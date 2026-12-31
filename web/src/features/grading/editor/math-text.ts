import katex from 'katex'

// 与后端 math_markdown 保持一致：统一云端公式分隔符，再交给 KaTeX 正式渲染。
// 字面 \n 是云端写法的换行，但不能误伤 \neq、\nu 这类命令。

const CODE_SPLIT = /(```[\s\S]*?```|`[^`\n]*`)/
const MATH_SPLIT = /(\$\$[\s\S]*?\$\$|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+\$)/

export function normalizeMath(text: string): string {
  const parts = String(text ?? '').split(CODE_SPLIT)
  for (let i = 0; i < parts.length; i += 2) {
    let value = parts[i]
    value = value.replace(
      /\\\[([\s\S]*?)\\\]/g,
      (_, body: string) => `\n\n$$\n${body.trim()}\n$$\n\n`
    )
    value = value.replace(
      /\\\(([\s\S]*?)\\\)/g,
      (_, body: string) => `$${body.trim()}$`
    )
    value = value.replace(/(?<!\\)\\n(?![a-z])/g, '  \n')
    parts[i] = value
  }
  return parts.join('')
}

export type RichSegment = { math: boolean; display: boolean; text: string }

export function richSegments(text: string): RichSegment[] {
  return normalizeMath(text)
    .split(MATH_SPLIT)
    .filter((part) => part !== '')
    .map((part) => {
      if (part.startsWith('$$') && part.endsWith('$$'))
        return { math: true, display: true, text: part.slice(2, -2).trim() }
      if (part.startsWith('$') && part.endsWith('$') && part.length > 1)
        return { math: true, display: false, text: part.slice(1, -1) }
      return { math: false, display: false, text: part }
    })
}

export function renderMath(tex: string, display: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      trust: false,
      strict: 'ignore',
    })
  } catch {
    // KaTeX 自己兜底大部分错误；这里只防极端输入把整块面板带崩
    return `<span class="whitespace-pre-wrap">${tex
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')}</span>`
  }
}

const LATEX_SYMBOLS: Record<string, string> = {
  angle: '∠',
  triangle: '△',
  circ: '°',
  degree: '°',
  times: '×',
  div: '÷',
  cdot: '·',
  pm: '±',
  perp: '⊥',
  parallel: '∥',
  cong: '≅',
  sim: '∽',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  pi: 'π',
  because: '∵',
  therefore: '∴',
  left: '',
  right: '',
}

// 无公式渲染环境（文件名、无障碍文本、匹配比较）用的降级文本
export function plainText(text: string): string {
  return richSegments(text)
    .map((segment) =>
      segment.math
        ? segment.text
            .replace(/\\[dt]?frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
            .replace(/\\sqrt\{([^}]*)\}/g, '√($1)')
            .replace(/\^\{?\\circ\}?/g, '°')
            .replace(
              /\\([a-zA-Z]+)/g,
              (m, name: string) => LATEX_SYMBOLS[name] ?? m
            )
            .replace(/\^\{?2\}?/g, '²')
            .replace(/\^\{?3\}?/g, '³')
            .replace(/[$\\{}]/g, '')
        : segment.text
    )
    .join('')
}
