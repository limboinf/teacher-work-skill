import { createFileRoute, redirect } from '@tanstack/react-router'
import {
  canAccessPath,
  clearPrivateDrafts,
  homeFor,
  identityKey,
  useAuthStore,
} from '@/stores/auth-store'
import { authApi, ApiError } from '@/lib/api'
import { AuthenticatedLayout } from '@/components/layout/authenticated-layout'

export const Route = createFileRoute('/_authenticated')({
  beforeLoad: async ({ context, location }) => {
    try {
      const session = await authApi.me()
      const previousUser = useAuthStore.getState().auth.user
      if (identityKey(previousUser) !== identityKey(session.user)) {
        context.queryClient.clear()
        if (previousUser) clearPrivateDrafts()
      }
      useAuthStore.getState().auth.setSession(session)
      if (session.user.must_change_password)
        throw redirect({ to: '/change-password' })
      if (!canAccessPath(session.user, location.pathname)) {
        throw redirect({ to: homeFor(session.user) })
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401)
        throw redirect({ to: '/login' })
      throw err
    }
  },
  component: AuthenticatedLayout,
})
