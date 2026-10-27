import { describe, expect, it } from 'vitest'
import { type AuthUser } from '@/stores/auth-store'
import { canManageUser, type ManagedUser } from './types'

const actor: AuthUser = {
  id: 'admin1',
  username: 'admin',
  display_name: '校管',
  role: 'school_admin',
  school_id: 's1',
  school_name: '第一学校',
  must_change_password: false,
}
const teacher: ManagedUser = {
  ...actor,
  id: 'teacher1',
  role: 'teacher',
  status: 'active',
}
describe('management actions visibility', () => {
  it('allows school administrator to manage only existing teachers in their school', () => {
    expect(canManageUser(actor, teacher)).toBe(true)
    expect(canManageUser(actor, { ...teacher, school_id: 's2' })).toBe(false)
    expect(canManageUser(actor, { ...teacher, role: 'school_admin' })).toBe(
      false
    )
    expect(canManageUser(actor, { ...teacher, id: actor.id })).toBe(false)
    expect(canManageUser(actor, { ...teacher, role: 'platform_admin' })).toBe(
      false
    )
  })
  it('allows platform administrator to manage school accounts', () => {
    const platform: AuthUser = {
      ...actor,
      role: 'platform_admin',
      school_id: null,
    }
    expect(
      canManageUser(platform, {
        ...teacher,
        school_id: 's2',
        role: 'school_admin',
      })
    ).toBe(true)
    expect(
      canManageUser(platform, { ...teacher, role: 'platform_admin' })
    ).toBe(false)
  })
})
