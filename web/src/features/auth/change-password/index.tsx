import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  announceAuthChange,
  clearPrivateDrafts,
  homeFor,
  useAuthStore,
} from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { PasswordInput } from '@/components/password-input'
import { AuthLayout } from '../auth-layout'

export function ChangePassword() {
  const user = useAuthStore((s) => s.auth.user)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return (
    <AuthLayout>
      <Card className='w-full max-w-sm'>
        <CardHeader>
          <CardTitle>修改密码</CardTitle>
          <CardDescription>
            {user?.must_change_password
              ? '首次登录或密码已重置，请设置自己的新密码。'
              : '设置一个仅你知道的新密码。'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className='grid gap-4'
            onSubmit={async (event) => {
              event.preventDefault()
              setError('')
              const data = new FormData(event.currentTarget)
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
                queryClient.clear()
                clearPrivateDrafts()
                useAuthStore.getState().auth.setSession(session)
                announceAuthChange()
                await navigate({ to: homeFor(session.user), replace: true })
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
            <Button
              type='button'
              variant='ghost'
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await authApi.logout()
                  queryClient.clear()
                  clearPrivateDrafts()
                  useAuthStore.getState().auth.reset()
                  announceAuthChange()
                  await navigate({ to: '/login', replace: true })
                } catch (err) {
                  setError(err instanceof Error ? err.message : '退出失败')
                  setBusy(false)
                }
              }}
            >
              退出登录
            </Button>
          </form>
        </CardContent>
      </Card>
    </AuthLayout>
  )
}
