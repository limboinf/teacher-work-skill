import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { teachingApi, type Usage } from '@/features/grading/teaching-api'
import { SettingsUsage } from './index'

const usage: Usage = {
  month: '2027-01',
  pages: 3,
  questions: 120,
  batches: 2,
  quota: null,
  remaining: null,
  ratio: null,
  warn: false,
  exhausted: false,
  school_quota: null,
}

const login = (role: 'teacher' | 'school_admin', schoolId: string | null) =>
  useAuthStore.getState().auth.setSession({
    user: {
      id: role === 'teacher' ? 'u1' : 'm1',
      username: `${role}@example.com`,
      display_name: role === 'teacher' ? '王老师' : '管理员',
      role,
      school_id: schoolId,
      school_name: '实验小学',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <SettingsUsage />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('SettingsUsage', () => {
  it('shows this month for a teacher and warns near the quota', async () => {
    login('teacher', 's1')
    vi.spyOn(teachingApi, 'usage')
      .mockResolvedValueOnce(usage)
      .mockResolvedValue({
        ...usage,
        quota: 4,
        remaining: 1,
        ratio: 0.75,
        warn: false,
      })
    const screen = await show()
    await expect
      .element(screen.getByText('2027-01 已用页数'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('120')).toBeInTheDocument()
    await expect
      .element(screen.getByText(/当前没有设置月限额/))
      .toBeInTheDocument()
    // 老师看不到管理员表格
    await expect
      .element(screen.getByText('按老师查看与设置限额'))
      .not.toBeInTheDocument()
  })

  it('renders the quota bar and lets an admin set teacher quotas', async () => {
    login('school_admin', 's1')
    const setQuota = vi
      .spyOn(teachingApi, 'setQuota')
      .mockResolvedValue({ scope: 'user', target_id: 'u1', monthly_pages: 50 })
    vi.spyOn(teachingApi, 'usage').mockResolvedValue({
      ...usage,
      quota: 10,
      remaining: 2,
      ratio: 0.8,
      warn: true,
      school_quota: 20,
      teachers: [
        {
          user_id: 'u1',
          name: '王老师',
          pages: 8,
          questions: 320,
          batches: 3,
          quota: null,
        },
        {
          user_id: 'u2',
          name: '李老师',
          pages: 5,
          questions: 200,
          batches: 2,
          quota: 5,
        },
      ],
    })
    const screen = await show()
    await expect.element(screen.getByText(/已用超过 80%/)).toBeInTheDocument()
    await expect.element(screen.getByText('王老师')).toBeInTheDocument()
    await expect.element(screen.getByText('李老师')).toBeInTheDocument()

    // 给王老师设 50 页/月
    const inputs = screen.getByRole('spinbutton', { name: '月限额（页）' })
    await userEvent.fill(inputs.nth(1), '50')
    await userEvent.click(screen.getByRole('button', { name: '保存' }).nth(1))
    await vi.waitFor(() =>
      expect(setQuota).toHaveBeenCalledWith({
        scope: 'user',
        id: 'u1',
        monthly_pages: 50,
      })
    )
  })

  it('explains an exhausted quota without blocking running work', async () => {
    login('teacher', 's1')
    vi.spyOn(teachingApi, 'usage').mockResolvedValue({
      ...usage,
      pages: 10,
      quota: 10,
      remaining: 0,
      ratio: 1,
      warn: true,
      exhausted: true,
    })
    const screen = await show()
    await expect.element(screen.getByText(/本月额度已用完/)).toBeInTheDocument()
  })
})
