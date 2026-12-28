import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type AuthUser, useAuthStore } from '@/stores/auth-store'
import { ApiError, json, request } from './api'

const user: AuthUser = {
  id: 'u1',
  username: 'teacher',
  display_name: '老师',
  role: 'teacher',
  school_id: 's1',
  school_name: '学校',
  must_change_password: false,
}
describe('Same-origin API transport', () => {
  beforeEach(() => {
    useAuthStore
      .getState()
      .auth.setSession({ user, csrf_token: 'csrf-session' })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })
  it('sends CSRF on multipart uploads without overriding their content type', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ id: 'batch' })))
    const form = new FormData()
    form.append('title', '作业')
    await request('/api/batches', { method: 'POST', body: form })
    const init = fetcher.mock.calls[0][1]!
    expect(init.credentials).toBe('same-origin')
    expect(init.cache).toBe('no-store')
    expect((init.headers as Headers).get('X-CSRF-Token')).toBe('csrf-session')
    expect((init.headers as Headers).has('Content-Type')).toBe(false)
  })
  it('sends JSON and CSRF for canvas updates', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ revision: 2 })))
    await request('/api/pages/p1/canvas', json('PUT', { expected_revision: 1 }))
    expect(
      (fetcher.mock.calls[0][1]!.headers as Headers).get('X-CSRF-Token')
    ).toBe('csrf-session')
    expect(
      (fetcher.mock.calls[0][1]!.headers as Headers).get('Content-Type')
    ).toBe('application/json')
  })
  it('discards an invalid session and notifies the application', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: '会话已失效' }), { status: 401 })
    )
    const expired = vi.fn()
    window.addEventListener('auth-expired', expired)
    try {
      await expect(request('/api/batches')).rejects.toEqual(
        new ApiError('会话已失效', 401)
      )
      expect(useAuthStore.getState().auth.user).toBeNull()
      expect(expired).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener('auth-expired', expired)
    }
  })
  it('surfaces the first FastAPI validation message when detail is a list', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          detail: [{ msg: 'String should have at least 8 characters' }],
        }),
        { status: 422 }
      )
    )
    await expect(
      request('/api/auth/change-password', json('POST', {}))
    ).rejects.toEqual(
      new ApiError('String should have at least 8 characters', 422)
    )
  })
})
