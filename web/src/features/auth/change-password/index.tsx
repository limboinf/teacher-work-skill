import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AlertCircle, LogOut, ShieldCheck } from 'lucide-react'
import { clearPrivateDrafts, homeFor, useAuthStore } from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { AuthLayout } from '../auth-layout'
import { ChangePasswordForm } from './change-password-form'

export function ChangePassword() {
  const user = useAuthStore((s) => s.auth.user)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const accountSummary = [
    user?.display_name,
    user?.school_name ?? user?.username,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <AuthLayout>
      <div className='space-y-6'>
        <div className='space-y-2'>
          <p className='inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
            <ShieldCheck className='size-3.5 text-[#C83E32] dark:text-[#E86B5E]' />
            账号安全校验
          </p>
          <h1 className='text-2xl font-semibold text-balance text-foreground'>
            修改密码
          </h1>
          <p className='text-sm leading-relaxed text-pretty text-muted-foreground'>
            {user?.must_change_password
              ? '首次登录或密码已重置，请设置仅您本人知晓的新密码。'
              : '设置一个仅你知道的新密码。'}
          </p>
        </div>

        {accountSummary && (
          <div className='flex items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/45 px-3.5 py-2.5 text-xs'>
            <span className='shrink-0 text-muted-foreground'>当前账号</span>
            <span className='truncate font-medium text-foreground'>
              {accountSummary}
            </span>
          </div>
        )}

        <ChangePasswordForm
          onSuccess={async () => {
            const current = useAuthStore.getState().auth.user
            if (current) await navigate({ to: homeFor(current), replace: true })
          }}
          footer={
            <Button
              type='button'
              variant='outline'
              size='lg'
              className='w-full text-muted-foreground hover:text-foreground'
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await authApi.logout()
                  queryClient.clear()
                  clearPrivateDrafts()
                  useAuthStore.getState().auth.reset()
                  await navigate({ to: '/login', replace: true })
                } catch (err) {
                  setError(err instanceof Error ? err.message : '退出失败')
                  setBusy(false)
                }
              }}
            >
              <LogOut />
              退出登录
            </Button>
          }
        />

        {error && (
          <div
            role='alert'
            className='flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/8 px-3.5 py-2.5 text-sm text-destructive'
          >
            <AlertCircle className='mt-0.5 size-4 shrink-0' />
            <p className='text-pretty'>{error}</p>
          </div>
        )}
      </div>
    </AuthLayout>
  )
}
