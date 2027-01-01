import {
  Check,
  CircleDashed,
  Eye,
  EyeOff,
  HelpCircle,
  Undo2,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Separator } from '@/components/ui/separator'
import { type MarkPlacement, type Verdict } from '../api'

type MarkActionsProps = {
  left: number
  top: number
  below: boolean
  verdict: Verdict
  mark: MarkPlacement
  onVerdict: (value: Verdict) => void
  onMark: (mark: MarkPlacement) => void
}

const verdicts: {
  value: Verdict
  label: string
  icon: typeof Check
  on: string
}[] = [
  { value: true, label: '对', icon: Check, on: 'bg-emerald-600 text-white' },
  { value: false, label: '错', icon: X, on: 'bg-red-600 text-white' },
  {
    value: 'partial',
    label: '半对',
    icon: CircleDashed,
    on: 'bg-orange-500 text-white',
  },
  {
    value: null,
    label: '待定',
    icon: HelpCircle,
    on: 'bg-amber-500 text-white',
  },
]

// 选中某处作答后浮在答案上方：改判与“卷面标记怎么摆”放在一起，所见即所改
export function MarkActions({
  left,
  top,
  below,
  verdict,
  mark,
  onVerdict,
  onMark,
}: MarkActionsProps) {
  const moved = mark.dx !== 0 || mark.dy !== 0
  const button =
    'flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors'

  return (
    <div
      className={cn(
        'absolute z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border bg-background p-1 whitespace-nowrap shadow-md',
        !below && '-translate-y-full'
      )}
      style={{ left, top: below ? top + 10 : top - 10 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {verdicts.map(({ value, label, icon: Icon, on }) => (
        <button
          key={label}
          className={cn(button, verdict === value ? on : 'hover:bg-accent')}
          onClick={() => onVerdict(value)}
          aria-pressed={verdict === value}
        >
          <Icon className='size-3.5' />
          {label}
        </button>
      ))}
      <Separator orientation='vertical' className='mx-0.5 h-5' />
      <button
        className={cn(button, 'hover:bg-accent')}
        onClick={() => onMark({ ...mark, hidden: !mark.hidden })}
        title={
          mark.hidden
            ? '在卷面上重新显示这个勾叉'
            : '只从卷面上去掉勾叉，判定不变（Delete）'
        }
      >
        {mark.hidden ? (
          <Eye className='size-3.5' />
        ) : (
          <EyeOff className='size-3.5' />
        )}
        {mark.hidden ? '显示标记' : '隐藏标记'}
      </button>
      {moved && (
        <button
          className={cn(button, 'hover:bg-accent')}
          onClick={() => onMark({ ...mark, dx: 0, dy: 0 })}
          title='勾叉回到默认位置'
        >
          <Undo2 className='size-3.5' />
          复位
        </button>
      )}
    </div>
  )
}
