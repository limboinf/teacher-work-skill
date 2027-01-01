import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { type Delivery, type Webhook, webhookApi } from './webhook-api'
import { WebhooksPanel } from './webhooks-panel'

const webhook: Webhook = {
  id: 'we_1',
  url: 'https://example.com/hook',
  events: ['batch.completed'],
  active: true,
  created_at: '2027-01-01T10:00:00',
}

const delivery: Delivery = {
  id: 'wd_1',
  endpoint_id: 'we_1',
  event: 'batch.completed',
  batch_id: 'b1',
  status: 'failed',
  attempts: 6,
  next_retry_at: null,
  last_error: 'HTTP 500',
  response_status: 500,
  created_at: '2027-01-01T10:05:00',
}

const show = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <WebhooksPanel />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
  useAuthStore.getState().auth.setSession({
    user: {
      id: 'u1',
      username: 'teacher@example.com',
      display_name: '王老师',
      role: 'teacher',
      school_id: 's1',
      school_name: '实验小学',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })
  vi.spyOn(webhookApi, 'deliveries').mockResolvedValue([delivery])
})

describe('WebhooksPanel', () => {
  it('lists endpoints and deliveries, toggles and retries', async () => {
    vi.spyOn(webhookApi, 'list').mockResolvedValue([webhook])
    const setActive = vi
      .spyOn(webhookApi, 'setActive')
      .mockResolvedValue({ ...webhook, active: false })
    const retry = vi.spyOn(webhookApi, 'retry').mockResolvedValue({ ok: true })
    const screen = await show()
    await expect
      .element(screen.getByText('https://example.com/hook'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('批次完成（含部分失败）'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('已放弃')).toBeInTheDocument()
    await expect.element(screen.getByText('HTTP 500')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '停用' }))
    await vi.waitFor(() =>
      expect(setActive).toHaveBeenCalledWith('we_1', false)
    )
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    await vi.waitFor(() => expect(retry).toHaveBeenCalledWith('wd_1'))
    await expect.element(screen.getByText('已重新排队投递')).toBeInTheDocument()
  })

  it('creates a webhook and shows the secret exactly once', async () => {
    vi.spyOn(webhookApi, 'list').mockResolvedValue([])
    vi.spyOn(webhookApi, 'deliveries').mockResolvedValue([])
    const create = vi.spyOn(webhookApi, 'create').mockResolvedValue({
      ...webhook,
      secret: 'whsec_once',
    })
    const screen = await show()
    await expect
      .element(screen.getByText(/还没有登记 Webhook/))
      .toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '登记 Webhook' }))
    await userEvent.type(
      screen.getByLabelText('回调地址'),
      'https://example.com/hook'
    )
    // 两个事件都订阅
    await userEvent.click(
      screen.getByRole('checkbox', { name: /batch.failed/ })
    )
    await userEvent.click(
      screen.getByRole('button', { name: '登记', exact: true })
    )
    await vi.waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        url: 'https://example.com/hook',
        events: ['batch.completed', 'batch.failed'],
      })
    )
    await expect.element(screen.getByText('whsec_once')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '复制密钥' }))
    await vi.waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('whsec_once')
    )
  })

  it('surfaces validation errors from the server', async () => {
    vi.spyOn(webhookApi, 'list').mockResolvedValue([])
    vi.spyOn(webhookApi, 'deliveries').mockResolvedValue([])
    vi.spyOn(webhookApi, 'create').mockRejectedValue(
      new Error('回调地址不能带账号密码')
    )
    const screen = await show()
    await userEvent.click(screen.getByRole('button', { name: '登记 Webhook' }))
    await userEvent.type(
      screen.getByLabelText('回调地址'),
      'https://u:p@example.com/hook'
    )
    await userEvent.click(
      screen.getByRole('button', { name: '登记', exact: true })
    )
    await expect
      .element(screen.getByText('回调地址不能带账号密码'))
      .toBeInTheDocument()
  })
})
