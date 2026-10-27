import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { type AuthUser, useAuthStore } from '@/stores/auth-store'
import { ChangePassword } from './index'

const navigate = vi.fn()
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}))
const user: AuthUser = {
  id: 'u1',
  username: 'teacher',
  display_name: '李老师',
  role: 'teacher',
  school_id: 's1',
  school_name: '学校',
  must_change_password: true,
}
const renderForm = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChangePassword />
    </QueryClientProvider>
  )
describe('Initial password change', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    useAuthStore.getState().auth.setSession({ user, csrf_token: 'old-csrf' })
  })
  it('rejects a mismatched password without sending a mutation', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
    const screen = await renderForm()
    await userEvent.fill(screen.getByLabelText('当前密码'), 'initial-password')
    await userEvent.fill(
      screen.getByLabelText('新密码（至少 12 位）'),
      'my-new-password1'
    )
    await userEvent.fill(
      screen.getByLabelText('再次输入新密码'),
      'my-new-password2'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存新密码' }))
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('两次新密码不一致')
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('uses CSRF and replaces the session before entering the teacher workspace', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            user: { ...user, must_change_password: false },
            csrf_token: 'new-csrf',
          })
        )
      )
    const screen = await renderForm()
    await userEvent.fill(screen.getByLabelText('当前密码'), 'initial-password')
    await userEvent.fill(
      screen.getByLabelText('新密码（至少 12 位）'),
      'my-new-password1'
    )
    await userEvent.fill(
      screen.getByLabelText('再次输入新密码'),
      'my-new-password1'
    )
    await userEvent.click(screen.getByRole('button', { name: '保存新密码' }))
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({ to: '/grading', replace: true })
    )
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/change-password',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
    )
    expect(
      (fetcher.mock.calls[0][1]?.headers as Headers).get('X-CSRF-Token')
    ).toBe('old-csrf')
    expect(useAuthStore.getState().auth.csrfToken).toBe('new-csrf')
    expect(useAuthStore.getState().auth.user?.must_change_password).toBe(false)
  })
})
