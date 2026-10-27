import { type Verdict } from '@/data/mock'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { verdictMeta } from './format'

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  const meta = verdictMeta[verdict]
  return (
    <Badge
      variant='outline'
      className={cn('border-transparent', meta.className)}
    >
      {meta.label}
    </Badge>
  )
}

type StatCardProps = {
  title: string
  value: React.ReactNode
  hint?: string
  icon?: React.ElementType
}

export function StatCard({ title, value, hint, icon: Icon }: StatCardProps) {
  return (
    <Card className='gap-2'>
      <CardHeader className='flex flex-row items-center justify-between space-y-0'>
        <CardTitle className='text-sm font-medium text-muted-foreground'>
          {title}
        </CardTitle>
        {Icon && <Icon className='size-4 text-muted-foreground' />}
      </CardHeader>
      <CardContent>
        <div className='text-2xl font-bold'>{value}</div>
        {hint && <p className='mt-1 text-xs text-muted-foreground'>{hint}</p>}
      </CardContent>
    </Card>
  )
}

export function ProgressBar({
  value,
  className,
  tone = 'primary',
}: {
  value: number
  className?: string
  tone?: 'primary' | 'mastery'
}) {
  const pct = Math.round(Math.min(Math.max(value, 0), 1) * 100)
  const color =
    tone === 'primary'
      ? 'bg-primary'
      : value >= 0.8
        ? 'bg-emerald-500'
        : value >= 0.65
          ? 'bg-amber-500'
          : 'bg-red-500'
  return (
    <div
      className={cn(
        'h-2 w-full overflow-hidden rounded-full bg-muted',
        className
      )}
    >
      <div
        className={cn('h-full rounded-full', color)}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}
