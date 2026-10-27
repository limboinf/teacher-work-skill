import { type Verdict } from '@/data/mock'
import { type Option } from './segmented'

export const verdictMeta: Record<
  Verdict,
  { label: string; className: string }
> = {
  correct: {
    label: '正确',
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  },
  wrong: {
    label: '错误',
    className: 'bg-red-500/15 text-red-700 dark:text-red-400',
  },
  review: {
    label: '待复核',
    className: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  },
  unanswered: { label: '未作答', className: 'bg-muted text-muted-foreground' },
}

export function percent(value: number | null) {
  return value === null ? '—' : `${Math.round(value * 100)}%`
}

// 把 LaTeX 片段转成可读的纯文本，原型阶段够用
export function plainMath(text: string) {
  return text
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\^2/g, '²')
    .replace(/\\neq/g, '≠')
    .replace(/[$\\]/g, '')
}

// 把 { key: { label, activeClass } } 形式的元数据转成选项列表
export function toOptions<T extends string>(
  meta: Record<T, { label: string; activeClass: string }>
): Option<T>[] {
  return (Object.keys(meta) as T[]).map((value) => ({ value, ...meta[value] }))
}
