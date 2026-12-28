import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AlertCircle, Loader2, LogIn } from 'lucide-react'
import {
  announceAuthChange,
  clearPrivateDrafts,
  homeFor,
  useAuthStore,
} from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PasswordInput } from '@/components/password-input'

export function UserAuthForm({
  className,
  redirectTo: _redirectTo,
  ...props
}: React.HTMLAttributes<HTMLFormElement> & { redirectTo?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return (
    <form
      {...props}
      className={cn('grid gap-5', className)}
      onSubmit={async (event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        setBusy(true)
        setError('')
        try {
          const session = await authApi.login(
            String(data.get('username')),
            String(data.get('password'))
          )
          queryClient.clear()
          clearPrivateDrafts()
          useAuthStore.getState().auth.setSession(session)
          announceAuthChange()
          await navigate({ to: homeFor(session.user), replace: true })
        } catch (err) {
          setError(err instanceof Error ? err.message : '登录失败，请重试')
        } finally {
          setBusy(false)
        }
      }}
    >
      <div className='grid gap-2'>
        <Label htmlFor='username'>邮箱地址</Label>
        <Input
          id='username'
          name='username'
          type='text'
          placeholder='name@school.edu.cn'
          autoComplete='username'
          className='h-10'
          required
          disabled={busy}
        />
      </div>
      <div className='grid gap-2'>
        <Label htmlFor='password'>密码</Label>
        <PasswordInput
          id='password'
          name='password'
          placeholder='请输入登录密码'
          autoComplete='current-password'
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
      <Button size='lg' className='mt-1 w-full' disabled={busy}>
        {busy ? <Loader2 className='animate-spin' /> : <LogIn />}
        {busy ? '正在登录…' : '登录'}
      </Button>
      <p className='border-t border-border/70 pt-4 text-xs leading-relaxed text-pretty text-muted-foreground'>
        账号由管理员统一开通；忘记密码请联系学校或平台管理员重置。
      </p>
    </form>
  )
}
