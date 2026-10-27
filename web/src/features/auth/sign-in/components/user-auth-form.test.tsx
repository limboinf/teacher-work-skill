import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore, type AuthUser } from '@/stores/auth-store'
import { UserAuthForm } from './user-auth-form'

const navigate = vi.fn()
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}))
const user: AuthUser = {
  id: 'u1',
  username: 'teacher1',
  display_name: '李老师',
  role: 'teacher',
  school_id: 's1',
  school_name: '第一学校',
  must_change_password: true,
}
const renderForm = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UserAuthForm />
    </QueryClientProvider>
  )

describe('Teacher login', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    useAuthStore.getState().auth.reset()
  })
  it('signs in using the server session and forces initial password change', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ user, csrf_token: 'csrf1' }))
      )
    const screen = await renderForm()
    await userEvent.fill(
      screen.getByLabelText('邮箱地址'),
      'teacher@example.com'
    )
    await userEvent.fill(
      screen.getByLabelText('密码', { exact: true }),
      'initial-password'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '登录', exact: true })
    )
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: '/change-password',
        replace: true,
      })
    )
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({
          username: 'teacher@example.com',
          password: 'initial-password',
        }),
      })
    )
    expect(useAuthStore.getState().auth.csrfToken).toBe('csrf1')
  })
  it.each([
    ['school_admin', '/grading'],
    ['platform_admin', '/admin'],
    ['teacher', '/grading'],
  ] as const)('opens the correct home after %s signs in', async (role, to) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          user: { ...user, role, must_change_password: false },
          csrf_token: 'csrf1',
        })
      )
    )
    const screen = await renderForm()
    await userEvent.fill(screen.getByLabelText('邮箱地址'), 'teacher1')
    await userEvent.fill(
      screen.getByLabelText('密码', { exact: true }),
      'password'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '登录', exact: true })
    )
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({ to, replace: true })
    )
  })
  it('allows an existing non-email username through the login form', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: '账号或密码错误' }), {
        status: 401,
      })
    )
    const screen = await renderForm()
    const username = screen.getByLabelText('邮箱地址')
    await expect.element(username).toHaveAttribute('type', 'text')
    await userEvent.fill(username, 'admin')
    await userEvent.fill(
      screen.getByLabelText('密码', { exact: true }),
      'legacy-password'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '登录', exact: true })
    )
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('账号或密码错误')
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({
        body: JSON.stringify({
          username: 'admin',
          password: 'legacy-password',
        }),
      })
    )
  })
  it('shows server error and does not set a session for invalid credentials', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ detail: '账号或密码错误' }), {
        status: 401,
      })
    )
    const screen = await renderForm()
    await userEvent.fill(screen.getByLabelText('邮箱地址'), 'teacher1')
    await userEvent.fill(
      screen.getByLabelText('密码', { exact: true }),
      'bad-password'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '登录', exact: true })
    )
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('账号或密码错误')
    expect(useAuthStore.getState().auth.user).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })
})
