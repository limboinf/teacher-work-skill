import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  teachingApi,
  teachingKey,
  type Usage,
} from '@/features/grading/teaching-api'
import { ContentSection } from '../components/content-section'

const quotaText = (quota: number | null | undefined) =>
  quota === null || quota === undefined ? '不限' : `${quota} 页`

// 用量与额度：本月已用页数 / 题数，剩余额度；管理员可按学校与老师设置月限额
export function SettingsUsage() {
  const user = useAuthStore((s) => s.auth.user)
  const isAdmin =
    user?.role === 'school_admin' || user?.role === 'platform_admin'
  const usage = useQuery({
    queryKey: teachingKey('usage'),
    queryFn: () => teachingApi.usage(),
  })
  const data = usage.data

  return (
    <ContentSection
      title='用量与额度'
      desc='按月统计批改页数与题数。达到限额后只拦截新上传，进行中的批改不受影响；用到 80% 会提前提醒。'
    >
      <div className='space-y-4'>
        {usage.isLoading && (
          <p className='flex items-center gap-2 text-sm text-muted-foreground'>
            <Loader2 className='size-4 animate-spin' /> 载入中…
          </p>
        )}
        {usage.error && (
          <p className='text-sm text-destructive'>{usage.error.message}</p>
        )}
        {data && (
          <div className='space-y-6'>
            <div className='grid grid-cols-3 gap-3'>
              {[
                { label: `${data.month} 已用页数`, value: data.pages },
                { label: '批改题数', value: data.questions },
                { label: '批次数', value: data.batches },
              ].map((c) => (
                <div key={c.label} className='rounded-lg border p-3'>
                  <div className='text-xs text-muted-foreground'>{c.label}</div>
                  <div className='text-2xl font-semibold'>{c.value}</div>
                </div>
              ))}
            </div>

            <QuotaBar usage={data} />

            {isAdmin && (
              <>
                {user?.role === 'school_admin' && user.school_id && (
                  <SchoolQuota schoolId={user.school_id} usage={data} />
                )}
                <TeacherQuotaTable usage={data} />
              </>
            )}
          </div>
        )}
      </div>
    </ContentSection>
  )
}

function QuotaBar({ usage }: { usage: Usage }) {
  if (usage.quota === null) {
    return (
      <p className='text-sm text-muted-foreground'>
        当前没有设置月限额（学校限额：
        {quotaText(usage.school_quota)}）。
      </p>
    )
  }
  const ratio = Math.min(1, usage.pages / usage.quota)
  return (
    <div className='space-y-2'>
      <div className='flex items-baseline justify-between text-sm'>
        <span>
          本月已用 <strong>{usage.pages}</strong> / {usage.quota} 页
        </span>
        <span className='text-muted-foreground'>剩余 {usage.remaining} 页</span>
      </div>
      <div className='h-2 w-full overflow-hidden rounded-full bg-muted'>
        <div
          className={`h-full rounded-full ${usage.exhausted ? 'bg-destructive' : usage.warn ? 'bg-amber-500' : 'bg-primary'}`}
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
      {usage.exhausted && (
        <p className='flex items-center gap-2 text-sm text-destructive'>
          <AlertTriangle className='size-4' />{' '}
          本月额度已用完：新上传会被拦截，进行中的批改不受影响。请联系管理员调整限额。
        </p>
      )}
      {!usage.exhausted && usage.warn && (
        <p className='flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400'>
          <AlertTriangle className='size-4' /> 已用超过 80%，请留意剩余额度。
        </p>
      )}
    </div>
  )
}

function QuotaInput({
  value,
  onSave,
}: {
  value: number | null
  onSave: (pages: number | null) => Promise<unknown>
}) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const parsed = text.trim() === '' ? null : Number(text)
  const invalid = parsed !== null && (!Number.isInteger(parsed) || parsed < 0)
  const save = useMutation({
    mutationFn: () => onSave(parsed),
    onSuccess: () => toast.success('限额已更新'),
    onError: (e: { message: string }) => toast.error(e.message),
  })
  return (
    <div className='flex items-center gap-2'>
      <Input
        aria-label='月限额（页）'
        type='number'
        min={0}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder='不限'
        className='h-8 w-24'
      />
      <Button
        size='sm'
        variant='outline'
        onClick={() => save.mutate()}
        disabled={invalid || parsed === value || save.isPending}
      >
        保存
      </Button>
    </div>
  )
}

function SchoolQuota({ schoolId, usage }: { schoolId: string; usage: Usage }) {
  const queryClient = useQueryClient()
  return (
    <section className='space-y-2'>
      <h4 className='text-sm font-semibold'>学校月限额</h4>
      <p className='text-xs text-muted-foreground'>
        对校内没有单独设置限额的老师生效；留空表示不限。
      </p>
      <QuotaInput
        value={usage.school_quota}
        onSave={async (pages) => {
          await teachingApi.setQuota({
            scope: 'school',
            id: schoolId,
            monthly_pages: pages,
          })
          await queryClient.invalidateQueries({
            queryKey: teachingKey('usage'),
          })
        }}
      />
    </section>
  )
}

function TeacherQuotaTable({ usage }: { usage: Usage }) {
  const queryClient = useQueryClient()
  const teachers = usage.teachers ?? []
  return (
    <section className='space-y-2'>
      <h4 className='text-sm font-semibold'>按老师查看与设置限额</h4>
      {teachers.length === 0 && (
        <p className='text-sm text-muted-foreground'>本月还没有批改记录。</p>
      )}
      {teachers.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>老师</TableHead>
              <TableHead className='w-16'>页数</TableHead>
              <TableHead className='w-16'>题数</TableHead>
              <TableHead>月限额</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {teachers.map((t) => (
              <TableRow key={t.user_id}>
                <TableCell className='font-medium'>{t.name}</TableCell>
                <TableCell>{t.pages}</TableCell>
                <TableCell>{t.questions}</TableCell>
                <TableCell>
                  <QuotaInput
                    value={t.quota}
                    onSave={async (pages) => {
                      await teachingApi.setQuota({
                        scope: 'user',
                        id: t.user_id,
                        monthly_pages: pages,
                      })
                      await queryClient.invalidateQueries({
                        queryKey: teachingKey('usage'),
                      })
                    }}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  )
}
