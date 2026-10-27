import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Loader2, LogIn } from 'lucide-react'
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
      className={cn('grid gap-4', className)}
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
          placeholder='name@example.com'
          autoComplete='username'
          required
          disabled={busy}
        />
        <p className='text-xs text-muted-foreground'>
          存量账号仍可使用原登录账号。
        </p>
      </div>
      <div className='grid gap-2'>
        <Label htmlFor='password'>密码</Label>
        <PasswordInput
          id='password'
          name='password'
          autoComplete='current-password'
          required
          disabled={busy}
        />
      </div>
      {error && (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      )}
      <Button disabled={busy}>
        {busy ? <Loader2 className='animate-spin' /> : <LogIn />}
        {busy ? '正在登录…' : '登录'}
      </Button>
      <p className='text-sm text-muted-foreground'>
        账号由管理员开通；忘记密码请联系管理员重置。
      </p>
    </form>
  )
}
