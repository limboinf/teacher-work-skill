import { json, request } from '@/lib/api'

// Webhook 管理（/api/v1/webhooks*）：批次完成 / 失败时回调老师登记的地址。
export type WebhookEvent = 'batch.completed' | 'batch.failed'

export const WEBHOOK_EVENTS: { id: WebhookEvent; label: string }[] = [
  { id: 'batch.completed', label: '批次完成（含部分失败）' },
  { id: 'batch.failed', label: '批次全部失败' },
]

export type Webhook = {
  id: string
  url: string
  events: WebhookEvent[]
  active: boolean
  created_at: string
  // 只在创建响应里出现一次
  secret?: string
}

export type Delivery = {
  id: string
  endpoint_id: string
  event: WebhookEvent
  batch_id: string
  status: 'pending' | 'success' | 'failed'
  attempts: number
  next_retry_at: string | null
  last_error: string | null
  response_status: number | null
  created_at: string
  url?: string
}

export const webhookKey = (...parts: string[]) =>
  ['v1', 'webhooks', ...parts] as const

export const webhookApi = {
  list: () => request<Webhook[]>('/api/v1/webhooks'),
  create: (body: { url: string; events?: WebhookEvent[] }) =>
    request<Webhook>('/api/v1/webhooks', json('POST', body)),
  setActive: (id: string, active: boolean) =>
    request<Webhook>(`/api/v1/webhooks/${id}/active`, json('POST', { active })),
  remove: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/webhooks/${id}`, { method: 'DELETE' }),
  deliveries: (endpointId?: string) =>
    request<Delivery[]>(
      `/api/v1/webhooks/deliveries${endpointId ? `?endpoint_id=${endpointId}` : ''}`
    ),
  retry: (deliveryId: string) =>
    request<{ ok: boolean }>(`/api/v1/deliveries/${deliveryId}/retry`, {
      method: 'POST',
    }),
}
