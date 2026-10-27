import {
  Check,
  Circle,
  Eraser,
  Hand,
  Highlighter,
  HelpCircle,
  MousePointer2,
  PenLine,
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

      <Separator className='my-1 w-8' />
      {(['S', 'M', 'L'] as const).map((size) => (
        <ToolButton
          key={size}
          active={settings.size === size}
          label={{ S: '细', M: '中', L: '粗' }[size]}
          onClick={() => set({ size })}
        >
          <span
            className='rounded-full bg-current'
            style={{
              width: { S: 4, M: 7, L: 11 }[size],
              height: { S: 4, M: 7, L: 11 }[size],
            }}
          />
        </ToolButton>
      ))}
    </div>
  )
}
