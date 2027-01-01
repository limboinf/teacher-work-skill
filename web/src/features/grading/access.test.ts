import { beforeEach, describe, expect, it } from 'vitest'
import { useAuthStore, type AuthUser } from '@/stores/auth-store'
import { navGroupsFor } from '@/components/layout/data/sidebar-data'
import { canEditBatch } from './api'

const user: AuthUser = {
  id: 'admin1',
  username: 'admin',
  display_name: '管理员',
  role: 'school_admin',
  school_id: 'school1',
  school_name: '学校',
  must_change_password: false,
}

beforeEach(() =>
  useAuthStore.getState().auth.setSession({ user, csrf_token: 'csrf' })
)

describe('role navigation and grading access', () => {
  it('keeps teacher navigation and school account management together for school administrators', () => {
    const urls = navGroupsFor(user).flatMap((group) =>
      group.items.map((item) => item.url)
    )
    expect(urls).toContain('/')
    expect(urls).toContain('/classes')
    expect(urls).toContain('/grading')
    expect(urls).toContain('/admin')
    expect(
      navGroupsFor({ ...user, role: 'teacher' }).flatMap((group) =>
        group.items.map((item) => item.url)
      )
    ).not.toContain('/admin')
    expect(
      navGroupsFor({ ...user, role: 'platform_admin' }).flatMap((group) =>
        group.items.map((item) => item.url)
      )
    ).toEqual(['/admin'])
    expect(navGroupsFor(null)).toEqual([])
  })

  it('allows editing only when the server grants it for the current owner', () => {
    expect(canEditBatch({ owner_user_id: user.id, can_edit: true })).toBe(true)
    expect(canEditBatch({ owner_user_id: user.id, can_edit: false })).toBe(
      false
    )
    expect(canEditBatch({ owner_user_id: 'teacher2', can_edit: true })).toBe(
      false
    )
    expect(canEditBatch(undefined)).toBe(false)
    useAuthStore.getState().auth.setSession({
      user: { ...user, role: 'platform_admin' },
      csrf_token: 'csrf',
    })
    expect(canEditBatch({ owner_user_id: user.id, can_edit: true })).toBe(false)
  })
})
