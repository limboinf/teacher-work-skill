import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore, type AuthUser } from '@/stores/auth-store'
import { SignOutDialog } from './sign-out-dialog'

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
  must_change_password: false,
}
describe('Server logout', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    useAuthStore.getState().auth.setSession({ user, csrf_token: 'csrf1' })
  })
  it('revokes session with CSRF before clearing cached results and drafts', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204 }))
    const queryClient = new QueryClient()
    queryClient.setQueryData(['grading'], { private: true })
    localStorage.setItem('grading-draft:s1:u1:page:1', 'private')
    const screen = await render(
      <QueryClientProvider client={queryClient}>
        <SignOutDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>
    )
    await userEvent.click(
      screen.getByRole('button', { name: '退出登录', exact: true })
    )
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({ to: '/login', replace: true })
    )
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' })
    )
    const headers = fetcher.mock.calls[0][1]?.headers as Headers
    expect(headers.get('X-CSRF-Token')).toBe('csrf1')
    expect(useAuthStore.getState().auth.user).toBeNull()
    expect(queryClient.getQueryData(['grading'])).toBeUndefined()
    expect(localStorage.getItem('grading-draft:s1:u1:page:1')).toBeNull()
  })
  it('retains login state if the server could not revoke the session', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('网络中断'))
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <SignOutDialog open onOpenChange={vi.fn()} />
      </QueryClientProvider>
    )
    await userEvent.click(
      screen.getByRole('button', { name: '退出登录', exact: true })
    )
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce())
    expect(useAuthStore.getState().auth.user).toEqual(user)
    expect(navigate).not.toHaveBeenCalled()
  })
})
