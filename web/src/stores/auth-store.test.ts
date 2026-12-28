import { beforeEach, describe, expect, it } from 'vitest'
import {
  canAccessPath,
  clearPrivateDrafts,
  homeFor,
  identityKey,
  type AuthUser,
  useAuthStore,
} from './auth-store'

const user: AuthUser = {
  id: 'u1',
  username: 'teacher1',
  display_name: '李老师',
  role: 'teacher',
  school_id: 's1',
  school_name: '第一学校',
  must_change_password: false,
}
describe('Cookie session identity', () => {
  beforeEach(() => {
    useAuthStore.getState().auth.reset()
    localStorage.clear()
  })
  it('stores only the server identity and CSRF value in memory', () => {
    useAuthStore.getState().auth.setSession({ user, csrf_token: 'csrf-value' })
    expect(useAuthStore.getState().auth.user).toEqual(user)
    expect(useAuthStore.getState().auth.csrfToken).toBe('csrf-value')
    expect(localStorage.length).toBe(0)
    expect(document.cookie).not.toContain('csrf-value')
    useAuthStore.getState().auth.reset()
    expect(useAuthStore.getState().auth.user).toBeNull()
    expect(useAuthStore.getState().auth.csrfToken).toBe('')
  })
  it('selects the mandatory password step before role home', () => {
    expect(homeFor({ ...user, must_change_password: true })).toBe(
      '/change-password'
    )
    expect(homeFor(user)).toBe('/grading')
    expect(homeFor({ ...user, role: 'school_admin' })).toBe('/grading')
    expect(homeFor({ ...user, role: 'platform_admin' })).toBe('/admin')
  })
  it('allows the school administrator to teach and manage, while separating other roles', () => {
    const schoolAdmin = { ...user, role: 'school_admin' as const }
    const platformAdmin = { ...user, role: 'platform_admin' as const }
    for (const path of ['/', '/grading', '/grading/b1', '/settings']) {
      expect(canAccessPath(schoolAdmin, path)).toBe(true)
      expect(canAccessPath(user, path)).toBe(true)
      expect(canAccessPath(platformAdmin, path)).toBe(false)
    }
    for (const path of ['/admin', '/admin/']) {
      expect(canAccessPath(schoolAdmin, path)).toBe(true)
      expect(canAccessPath(user, path)).toBe(false)
      expect(canAccessPath(platformAdmin, path)).toBe(true)
    }
  })
  it('isolates account and school namespaces and clears private drafts', () => {
    expect(identityKey(user)).not.toBe(identityKey({ ...user, id: 'u2' }))
    expect(identityKey(user)).not.toBe(
      identityKey({ ...user, school_id: 's2' })
    )
    localStorage.setItem('grading-draft:s1:u1:page:1', 'private')
    localStorage.setItem('grading-draft:legacy-page:1', 'legacy')
    localStorage.setItem('grading-profile-pref:s1:u1', '{"subject":"math"}')
    localStorage.setItem('appearance', 'dark')
    clearPrivateDrafts()
    expect(localStorage.getItem('grading-draft:s1:u1:page:1')).toBeNull()
    expect(localStorage.getItem('grading-draft:legacy-page:1')).toBeNull()
    expect(localStorage.getItem('grading-profile-pref:s1:u1')).toBeNull()
    expect(localStorage.getItem('appearance')).toBe('dark')
  })
})
