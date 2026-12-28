import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Loader2 } from 'lucide-react'
import {
  announceAuthChange,
  clearPrivateDrafts,
  useAuthStore,
} from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { PasswordInput } from '@/components/password-input'

type ChangePasswordFormProps = {
  onSuccess?: () => void
  // 独立页（首次登录强制改密）额外提供退出登录入口。
  footer?: ReactNode
}

export function ChangePasswordForm({
  onSuccess,
  footer,
}: ChangePasswordFormProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const queryClient = useQueryClient()
  return (
    <form
      className='grid gap-5'
      onSubmit={async (event) => {
        event.preventDefault()
        const form = event.currentTarget
        setError('')
        const data = new FormData(form)
        if (data.get('new_password') !== data.get('confirm_password')) {
          setError('两次新密码不一致')
          return
        }
        setBusy(true)
        try {
          const session = await authApi.changePassword(
            String(data.get('current_password')),
            String(data.get('new_password'))
          )
          // 改密会轮换会话令牌：清缓存并同步本地与新会话。
          queryClient.clear()
          clearPrivateDrafts()
          useAuthStore.getState().auth.setSession(session)
          announceAuthChange()
          form.reset()
          onSuccess?.()
        } catch (err) {
          setError(err instanceof Error ? err.message : '修改失败')
        } finally {
          setBusy(false)
        }
      }}
    >
      <div className='grid gap-2'>
        <Label htmlFor='current-password'>当前密码</Label>
        <PasswordInput
          id='current-password'
          name='current_password'
          placeholder='请输入当前密码'
          autoComplete='current-password'
          className='h-10'
          required
          disabled={busy}
        />
      </div>
      <div className='grid gap-2'>
        <Label htmlFor='new-password'>新密码（至少 8 位）</Label>
        <PasswordInput
          id='new-password'
          name='new_password'
          placeholder='至少 8 位字符，建议包含字母与数字'
          minLength={8}
          maxLength={128}
          autoComplete='new-password'
          className='h-10'
          required
          disabled={busy}
        />
      </div>
      <div className='grid gap-2'>
        <Label htmlFor='confirm-password'>再次输入新密码</Label>
        <PasswordInput
          id='confirm-password'
          name='confirm_password'
          placeholder='再次输入新密码以确认'
          minLength={8}
          maxLength={128}
          autoComplete='new-password'
          className='h-10'
          required
          disabled={busy}
        />
      </div>
      {error && (
        <div
          role='alert'
          className='flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/8 px-3.5 py-2.5 text-sm text-destructive'
        >
          <AlertCircle className='mt-0.5 size-4 shrink-0' />
          <p className='text-pretty'>{error}</p>
        </div>
      )}
      <div className='grid gap-2.5 pt-1'>
        <Button size='lg' className='w-full' disabled={busy}>
          {busy && <Loader2 className='animate-spin' />}
          {busy ? '正在保存…' : '保存新密码'}
        </Button>
        {footer}
      </div>
    </form>
  )
}
