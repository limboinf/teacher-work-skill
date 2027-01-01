import { createFileRoute, redirect } from '@tanstack/react-router'
import { useAuthStore } from '@/stores/auth-store'
import { TeacherDashboard } from '@/features/grading/dashboard'

export const Route = createFileRoute('/_authenticated/')({
  beforeLoad: () => {
    const user = useAuthStore.getState().auth.user
    if (user?.role === 'platform_admin') {
      throw redirect({ to: '/admin', replace: true })
    }
  },
  component: TeacherDashboard,
})
