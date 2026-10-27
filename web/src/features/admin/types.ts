import { type AuthUser } from '@/stores/auth-store'

export type School = { id: string; name: string; status: 'active' | 'disabled' }
export type ManagedUser = AuthUser & { status: 'active' | 'disabled' }
export type Secret = { username: string; password: string }
export type RunAction = (action: () => Promise<unknown>) => Promise<void>
export const roleName = {
  platform_admin: '平台管理员',
  school_admin: '学校管理员',
  teacher: '老师',
}
export function canManageUser(actor: AuthUser, target: ManagedUser) {
  if (actor.id === target.id || target.role === 'platform_admin') return false
  return (
    actor.role === 'platform_admin' ||
    (actor.role === 'school_admin' &&
      target.role === 'teacher' &&
      actor.school_id === target.school_id)
  )
}
