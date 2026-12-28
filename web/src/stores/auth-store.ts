import { create } from 'zustand'

export type AuthUser = {
  id: string
  username: string
  display_name: string
  role: 'platform_admin' | 'school_admin' | 'teacher'
  school_id: string | null
  school_name: string | null
  must_change_password: boolean
}

export type AuthSession = { user: AuthUser; csrf_token: string }

// Cookie 由服务端维护；浏览器内存只保存当前身份与 CSRF 值。
export const useAuthStore = create<{
  auth: {
    user: AuthUser | null
    csrfToken: string
    setSession: (session: AuthSession) => void
    reset: () => void
  }
}>()((set) => ({
  auth: {
    user: null,
    csrfToken: '',
    setSession: ({ user, csrf_token }) =>
      set((state) => ({
        auth: { ...state.auth, user, csrfToken: csrf_token },
      })),
    reset: () =>
      set((state) => ({ auth: { ...state.auth, user: null, csrfToken: '' } })),
  },
}))

export const homeFor = (user: AuthUser) =>
  user.must_change_password
    ? '/change-password'
    : user.role === 'platform_admin'
      ? '/admin'
      : '/grading'

export function clearPrivateDrafts() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith('grading-draft:') ||
        key.startsWith('grading-profile-pref:')
      )
        localStorage.removeItem(key)
    }
  } catch {
    /* 禁用存储时没有可读取的本地草稿。 */
  }
  // 清除旧演示登录值，不将其作为登录依据。
  document.cookie = 'thisisjustarandomstring=; Max-Age=0; Path=/'
}

export const identityKey = (user: AuthUser | null) =>
  user ? `${user.school_id ?? 'platform'}:${user.id}` : 'anonymous'

// 只广播身份变更事件；不在跨标签页通道中传送身份、密码或会话。
export function announceAuthChange() {
  try {
    localStorage.setItem('teacher-auth-event', crypto.randomUUID())
  } catch {
    /* 禁用存储不影响当前页面登录。 */
  }
}

// 页面入口与默认落点共用角色规则；服务端仍独立验证每个 API 权限。
export function canAccessPath(user: AuthUser, pathname: string) {
  const admin = pathname === '/admin' || pathname.startsWith('/admin/')
  return user.role === 'platform_admin'
    ? admin
    : user.role === 'school_admin' || !admin
}
