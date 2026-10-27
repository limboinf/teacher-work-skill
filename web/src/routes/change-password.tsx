import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { authApi, ApiError } from '@/lib/api'
import { ChangePassword } from '@/features/auth/change-password'

export const Route = createFileRoute('/change-password')({
  beforeLoad: async () => {
    try {
      useAuthStore.getState().auth.setSession(await authApi.me())
    } catch (error) {
      if (error instanceof ApiError && error.status === 401)
        throw redirect({ to: '/login' })
      throw error
    }
  },
  component: ChangePassword,
})
