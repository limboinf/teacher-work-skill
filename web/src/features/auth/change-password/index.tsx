import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { clearPrivateDrafts, homeFor, useAuthStore } from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/ui/card'
import { AuthLayout } from '../auth-layout'
import { ChangePasswordForm } from './change-password-form'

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
          <ChangePasswordForm
            onSuccess={async () => {
              const current = useAuthStore.getState().auth.user
              if (current)
                await navigate({ to: homeFor(current), replace: true })
            }}
            footer={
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
                    await navigate({ to: '/login', replace: true })
                  } catch (err) {
                    setError(err instanceof Error ? err.message : '退出失败')
                    setBusy(false)
                  }
                }}
              >
                退出登录
              </Button>
            }
          />
          {error && (
            <p role='alert' className='mt-4 text-sm text-destructive'>
              {error}
            </p>
          )}
        </CardContent>
      </Card>
    </AuthLayout>
  )
}
