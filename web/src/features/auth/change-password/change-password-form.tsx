import { useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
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
      className='grid gap-4'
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
          autoComplete='current-password'
          required
          disabled={busy}
        />
      </div>
      <div className='grid gap-2'>
        <Label htmlFor='new-password'>新密码（至少 12 位）</Label>
        <PasswordInput
          id='new-password'
          name='new_password'
          minLength={12}
          maxLength={128}
          autoComplete='new-password'
          required
          disabled={busy}
        />
      </div>
      <div className='grid gap-2'>
        <Label htmlFor='confirm-password'>再次输入新密码</Label>
        <PasswordInput
          id='confirm-password'
          name='confirm_password'
          minLength={12}
          maxLength={128}
          autoComplete='new-password'
          required
          disabled={busy}
        />
      </div>
      {error && (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      )}
      <Button disabled={busy}>{busy ? '正在保存…' : '保存新密码'}</Button>
      {footer}
    </form>
  )
}
