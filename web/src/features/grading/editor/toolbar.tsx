import {
  Check,
  Circle,
  Eraser,
  Hand,
  Highlighter,
  HelpCircle,
  MousePointer2,
  PenLine,
  Pipette,
  Stamp,
  Type,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Separator } from '@/components/ui/separator'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { type MarkShape } from './ink'
import { type Tool, type ToolSettings } from './tools'

const tools: {
  tool: Tool
  label: string
  key: string
  icon: React.ElementType
}[] = [
  { tool: 'select', label: '选择 / 改判', key: 'V', icon: MousePointer2 },
  { tool: 'pen', label: '红笔', key: 'P', icon: PenLine },
  { tool: 'highlighter', label: '荧光笔', key: 'H', icon: Highlighter },
  { tool: 'stamp', label: '批改符号', key: 'S', icon: Stamp },
  { tool: 'text', label: '批语', key: 'T', icon: Type },
  { tool: 'eraser', label: '橡皮（整笔擦除）', key: 'E', icon: Eraser },
  { tool: 'hand', label: '抓手（或按住空格）', key: 'Space', icon: Hand },
]

const stamps: { shape: MarkShape; label: string; icon: React.ElementType }[] = [
  { shape: 'check', label: '对勾', icon: Check },
  { shape: 'half', label: '半对', icon: Check },
  { shape: 'cross', label: '叉', icon: X },
  { shape: 'circle', label: '圈', icon: Circle },
  { shape: 'question', label: '问号', icon: HelpCircle },
]

const colors = [
  { value: '#d92d20', label: '红' },
  { value: '#1d4ed8', label: '蓝' },
  { value: '#16a34a', label: '绿' },
  { value: '#111827', label: '黑' },
  { value: '#f59e0b', label: '黄（荧光）' },
]

// 粗度滑杆范围；S/M/L 为快捷档位，点击即跳到对应值
const SIZE_MIN = 1
const SIZE_MAX = 16
const sizePresets = [
  { value: 4, label: '细（S）', dot: 4 },
  { value: 6, label: '中（M）', dot: 7 },
  { value: 9, label: '粗（L）', dot: 11 },
]

type ToolbarProps = {
  settings: ToolSettings
  onChange: (settings: ToolSettings) => void
}

function ToolButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={onClick}
          aria-label={label}
          aria-pressed={active}
          className={cn(
            'flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
            active &&
              'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground'
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side='right'>{label}</TooltipContent>
    </Tooltip>
  )
}

export function Toolbar({ settings, onChange }: ToolbarProps) {
  const set = (patch: Partial<ToolSettings>) =>
    onChange({ ...settings, ...patch })

  return (
    <div className='flex w-12 shrink-0 flex-col items-center gap-1 overflow-y-auto border-e bg-background py-2'>
      {tools.map(({ tool, label, key, icon: Icon }) => (
        <ToolButton
          key={tool}
          active={settings.tool === tool}
          label={`${label}（${key}）`}
          onClick={() => set({ tool })}
        >
          <Icon className='size-4' />
        </ToolButton>
      ))}

      {settings.tool === 'stamp' && (
        <>
          <Separator className='my-1 w-8' />
          {stamps.map(({ shape, label, icon: Icon }) => (
            <ToolButton
              key={shape}
              active={settings.stamp === shape}
              label={label}
              onClick={() => set({ stamp: shape })}
            >
              <Icon
                className={cn('size-4', shape === 'half' && 'opacity-60')}
              />
            </ToolButton>
          ))}
        </>
      )}

      <Separator className='my-1 w-8' />
      {colors.map((c) => (
        <Tooltip key={c.value}>
          <TooltipTrigger asChild>
            <button
              onClick={() => set({ color: c.value })}
              aria-label={c.label}
              className={cn(
                'flex size-7 items-center justify-center rounded-full',
                settings.color === c.value &&
                  'ring-2 ring-ring ring-offset-2 ring-offset-background'
              )}
            >
              <span
                className='size-5 rounded-full'
                style={{ background: c.value }}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side='right'>{c.label}</TooltipContent>
        </Tooltip>
      ))}

      <Tooltip>
        <TooltipTrigger asChild>
          <label
            aria-label='自定义颜色'
            className={cn(
              'relative flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              !colors.some((c) => c.value === settings.color) &&
                'ring-2 ring-ring ring-offset-2 ring-offset-background'
            )}
          >
            <Pipette className='size-4' />
            <input
              type='color'
              value={settings.color}
              onChange={(e) => set({ color: e.target.value })}
              className='absolute inset-0 cursor-pointer opacity-0'
            />
          </label>
        </TooltipTrigger>
        <TooltipContent side='right'>自定义颜色</TooltipContent>
      </Tooltip>

      <Separator className='my-1 w-8' />
      {sizePresets.map(({ value, label, dot }) => (
        <Tooltip key={value}>
          <TooltipTrigger asChild>
            <button
              onClick={() => set({ size: value })}
              aria-label={label}
              className={cn(
                'flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
                settings.size === value && 'bg-accent text-foreground'
              )}
            >
              <span
                className='rounded-full bg-current'
                style={{ width: dot, height: dot }}
              />
            </button>
          </TooltipTrigger>
          <TooltipContent side='right'>{label}</TooltipContent>
        </Tooltip>
      ))}

      <Tooltip>
        <TooltipTrigger asChild>
          <div className='flex h-24 items-center justify-center'>
            <input
              type='range'
              min={SIZE_MIN}
              max={SIZE_MAX}
              step={1}
              value={settings.size}
              onChange={(e) => set({ size: Number(e.target.value) })}
              aria-label={`笔画粗细（当前 ${settings.size}）`}
              className='h-20 w-6 cursor-pointer accent-primary [writing-mode:vertical-lr] [direction:rtl]'
            />
          </div>
        </TooltipTrigger>
        <TooltipContent side='right'>粗细：{settings.size}</TooltipContent>
      </Tooltip>
    </div>
  )
}
