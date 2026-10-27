import { cn } from '@/lib/utils'

export type Option<T extends string> = {
  value: T
  label: string
  // 选中时的底色，用来区分状态的轻重
  activeClass: string
}

type Props<T extends string> = {
  label: string
  options: Option<T>[]
  value: T | undefined
  onChange: (value: T) => void
}

// 逐人登记用的分段按钮：收缴、考勤这类「一人一个状态」的表格共用
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: Props<T>) {
  return (
    <div
      role='radiogroup'
      aria-label={label}
      className='inline-flex overflow-hidden rounded-md border'
    >
      {options.map((o) => {
        const active = value === o.value
        return (
          <button
            key={o.value}
            type='button'
            role='radio'
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={cn(
              'border-s px-3 py-1 text-sm whitespace-nowrap transition-colors first:border-s-0',
              active ? o.activeClass : 'hover:bg-accent'
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
