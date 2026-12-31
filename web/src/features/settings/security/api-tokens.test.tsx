import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { ApiTokensPanel } from './api-tokens'
import { type ApiToken, tokenApi } from './token-api'

const token: ApiToken = {
  id: 't1',
  user_id: 'u1',
  name: '错题同步脚本',
  prefix: 'twt_1a2b3c4d',
  scopes: ['grading:read', 'report:read'],
  created_at: 1_700_000_000,
  expires_at: 1_700_000_000 + 30 * 86400,
  revoked_at: null,
  last_used_at: null,
  active: true,
}

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ApiTokensPanel />
      <Toaster />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  useAuthStore.getState().auth.setSession({
    user: {
      id: 'u1',
      username: 'a@example.com',
      display_name: '甲老师',
      role: 'teacher',
      school_id: 's1',
      school_name: '学校',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })
})

describe('API token settings panel', () => {
  it('lists tokens with scopes and lets the teacher revoke one', async () => {
    let current = token
    vi.spyOn(tokenApi, 'list').mockImplementation(async () => [current])
    const revoke = vi.spyOn(tokenApi, 'revoke').mockImplementation(async () => {
      current = { ...token, revoked_at: 1_700_000_100, active: false }
      return current
    })
    const screen = await show()
    await expect.element(screen.getByText('错题同步脚本')).toBeInTheDocument()
    await expect
      .element(screen.getByText('twt_1a2b3c4d••••••••'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('读取批改')).toBeInTheDocument()
    await expect.element(screen.getByText('学情报告与导出')).toBeInTheDocument()
    await expect
      .element(screen.getByText('有效', { exact: true }))
      .toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '吊销' }))
    await userEvent.click(screen.getByRole('button', { name: '确认吊销' }))
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith('t1'))
    await expect
      .element(screen.getByRole('button', { name: '吊销' }))
      .not.toBeInTheDocument()
    await expect.element(screen.getByText(/已吊销/)).toBeInTheDocument()
  })

  it('creates a token with chosen scopes and shows the plaintext exactly once', async () => {
    vi.spyOn(tokenApi, 'list').mockResolvedValue([])
    const create = vi
      .spyOn(tokenApi, 'create')
      .mockResolvedValue({ ...token, token: 'twt_1a2b3c4d_secret' })
    const screen = await show()
    await expect
      .element(screen.getByText('还没有创建过 API Token。'))
      .toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /创建 Token/ }))
    await userEvent.fill(screen.getByLabelText('名称'), '家庭作业机器人')
    await userEvent.click(screen.getByRole('checkbox', { name: /提交与复核/ }))
    await userEvent.click(screen.getByRole('combobox', { name: '有效期' }))
    await userEvent.click(screen.getByRole('option', { name: '90 天' }))
    await userEvent.click(
      screen.getByRole('button', { name: '创建', exact: true })
    )
    await vi.waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: '家庭作业机器人',
        scopes: ['grading:read', 'grading:write'],
        expires_in_days: 90,
      })
    )
    const secret = screen.getByRole('textbox', { name: '' }).last()
    await expect.element(secret).toHaveValue('twt_1a2b3c4d_secret')
    await userEvent.click(screen.getByRole('button', { name: '我已保存' }))
    await expect
      .element(screen.getByText('Token 已创建'))
      .not.toBeInTheDocument()
  })

  it('refuses to create without a scope and shows recent calls', async () => {
    vi.spyOn(tokenApi, 'list').mockResolvedValue([token])
    const usage = vi.spyOn(tokenApi, 'usage').mockResolvedValue([
      {
        created_at: 1_700_000_050,
        token_id: 't1',
        method: 'POST',
        path: '/api/batches',
        status: 200,
        duration_ms: 12,
        pages: 3,
      },
    ])
    const create = vi.spyOn(tokenApi, 'create')
    const screen = await show()
    await userEvent.click(screen.getByRole('button', { name: /创建 Token/ }))
    await userEvent.fill(screen.getByLabelText('名称'), 'x')
    await userEvent.click(screen.getByRole('checkbox', { name: /读取批改/ }))
    await expect
      .element(screen.getByRole('button', { name: '创建', exact: true }))
      .toBeDisabled()
    expect(create).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '取消' }))

    await userEvent.click(screen.getByRole('button', { name: '调用记录' }))
    await vi.waitFor(() => expect(usage).toHaveBeenCalledWith('t1'))
    await expect
      .element(screen.getByText('POST /api/batches'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('12 ms')).toBeInTheDocument()
    await expect
      .element(screen.getByText('3', { exact: true }))
      .toBeInTheDocument()
  })
})
