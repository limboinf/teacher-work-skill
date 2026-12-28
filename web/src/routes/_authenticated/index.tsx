import { createFileRoute, redirect } from '@tanstack/react-router'
import { homeFor, useAuthStore } from '@/stores/auth-store'

export const Route = createFileRoute('/_authenticated/')({
  beforeLoad: () => {
    const user = useAuthStore.getState().auth.user
    throw redirect({
      to: user ? homeFor(user) : '/grading',
      replace: true,
    })
  },
})
