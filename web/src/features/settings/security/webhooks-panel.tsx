import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BellRing,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { copyText } from '@/features/grading/teaching-api'
import {
  type Delivery,
  type Webhook,
  type WebhookEvent,
  webhookApi,
  webhookKey,
  WEBHOOK_EVENTS,
} from './webhook-api'

const STATUS_LABEL: Record<Delivery['status'], string> = {
  pending: '待投递 / 重试中',
  success: '成功',
  failed: '已放弃',
}

const SIGNATURE_SNIPPET = `# 消费端校验签名（Python）
import hmac, hashlib, time

def verify(secret, header, body, tolerance=300):
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    timestamp = int(parts["t"])
    if abs(time.time() - timestamp) > tolerance:
        return False  # 过期请求，防重放
    expected = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts["v1"])`

// Webhook 管理面板：登记回调地址、查看投递记录、重试；secret 只在创建时显示一次
export function WebhooksPanel() {
  const queryClient = useQueryClient()
  const [createOpen, setCreateOpen] = useState(false)
  const [created, setCreated] = useState<Webhook | null>(null)
  const webhooks = useQuery({
    queryKey: webhookKey('list'),
    queryFn: webhookApi.list,
  })
  const deliveries = useQuery({
    queryKey: webhookKey('deliveries'),
    queryFn: () => webhookApi.deliveries(),
    refetchInterval: 5000,
  })
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: webhookKey('list') })
    queryClient.invalidateQueries({ queryKey: webhookKey('deliveries') })
  }
  const toggle = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      webhookApi.setActive(id, active),
    onSuccess: invalidate,
    onError: (e: { message: string }) => toast.error(e.message),
  })
  const retry = useMutation({
    mutationFn: (id: string) => webhookApi.retry(id),
    onSuccess: () => {
      toast.success('已重新排队投递')
      invalidate()
    },
    onError: (e: { message: string }) => toast.error(e.message),
  })

  return (
    <div className='space-y-4'>
      <div className='flex items-center justify-between gap-2'>
        <p className='text-sm text-muted-foreground'>
          批次完成或失败时 POST 到你的地址（JSON，带 HMAC 签名）。非 2xx 按 1m /
          5m / 30m / 2h / 12h 重试，最多 6 次。
        </p>
        <Button size='sm' onClick={() => setCreateOpen(true)}>
          <Plus /> 登记 Webhook
        </Button>
      </div>
      <div className='flex flex-wrap gap-4 text-sm'>
        <a
          href='/api/docs'
          target='_blank'
          rel='noreferrer'
          className='inline-flex items-center gap-1 text-primary underline'
        >
          <ExternalLink className='size-4' /> 开放 API 文档（/api/v1）
        </a>
        <span className='inline-flex items-center gap-1 text-muted-foreground'>
          MCP 入口：
          <code className='rounded bg-muted px-1 font-mono text-xs'>/mcp</code>
          （Streamable HTTP，同一个 Token；接入示例见 docs/MCP接入.md）
        </span>
      </div>

      {created && (
        <div className='space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/30'>
          <p className='font-medium'>
            <BellRing className='me-1 inline size-4' /> 已登记 {created.url}
          </p>
          <p className='text-muted-foreground'>
            签名密钥只显示这一次，请立即保存：
          </p>
          <code className='block rounded bg-muted p-2 font-mono text-xs break-all'>
            {created.secret}
          </code>
          <Button
            size='sm'
            variant='outline'
            onClick={async () => {
              const ok = await copyText(created.secret ?? '')
              toast[ok ? 'success' : 'error'](
                ok ? '密钥已复制' : '复制失败，请手动复制'
              )
            }}
          >
            <Copy /> 复制密钥
          </Button>
        </div>
      )}

      {webhooks.isLoading && (
        <p className='flex items-center gap-2 text-sm text-muted-foreground'>
          <Loader2 className='size-4 animate-spin' /> 载入中…
        </p>
      )}
      {webhooks.error && (
        <p className='text-sm text-destructive'>{webhooks.error.message}</p>
      )}
      {webhooks.data && webhooks.data.length === 0 && (
        <p className='text-sm text-muted-foreground'>还没有登记 Webhook。</p>
      )}
      <ul className='space-y-2'>
        {webhooks.data?.map((w) => (
          <li
            key={w.id}
            className='flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm'
          >
            <code className='min-w-0 flex-1 truncate'>{w.url}</code>
            {w.events.map((e) => (
              <Badge key={e} variant='secondary'>
                {WEBHOOK_EVENTS.find((x) => x.id === e)?.label ?? e}
              </Badge>
            ))}
            <Badge variant={w.active ? 'default' : 'outline'}>
              {w.active ? '启用' : '停用'}
            </Badge>
            <Button
              size='sm'
              variant='ghost'
              onClick={() => toggle.mutate({ id: w.id, active: !w.active })}
              disabled={toggle.isPending}
            >
              {w.active ? '停用' : '启用'}
            </Button>
            <Button
              size='sm'
              variant='ghost'
              className='text-destructive'
              onClick={() =>
                webhookApi
                  .remove(w.id)
                  .then(() => {
                    toast.success('已删除')
                    invalidate()
                  })
                  .catch((e: Error) => toast.error(e.message))
              }
            >
              <Trash2 /> 删除
            </Button>
          </li>
        ))}
      </ul>

      <div className='space-y-2'>
        <h4 className='text-sm font-semibold'>投递记录</h4>
        {deliveries.data && deliveries.data.length === 0 && (
          <p className='text-sm text-muted-foreground'>还没有投递记录。</p>
        )}
        {deliveries.data && deliveries.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>事件</TableHead>
                <TableHead>批次</TableHead>
                <TableHead className='w-32'>状态</TableHead>
                <TableHead className='w-16'>尝试</TableHead>
                <TableHead>说明</TableHead>
                <TableHead className='w-16' />
              </TableRow>
            </TableHeader>
            <TableBody>
              {deliveries.data.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className='text-xs'>{d.event}</TableCell>
                  <TableCell className='font-mono text-xs'>
                    {d.batch_id}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        d.status === 'success'
                          ? 'default'
                          : d.status === 'failed'
                            ? 'destructive'
                            : 'secondary'
                      }
                    >
                      {STATUS_LABEL[d.status]}
                    </Badge>
                  </TableCell>
                  <TableCell>{d.attempts}</TableCell>
                  <TableCell
                    className='max-w-64 truncate text-xs text-muted-foreground'
                    title={d.last_error ?? ''}
                  >
                    {d.last_error ??
                      (d.response_status ? `HTTP ${d.response_status}` : '')}
                    {d.status === 'pending' && d.next_retry_at
                      ? ` · 下次 ${d.next_retry_at.replace('T', ' ')}`
                      : ''}
                  </TableCell>
                  <TableCell>
                    {d.status !== 'success' && (
                      <Button
                        size='sm'
                        variant='ghost'
                        onClick={() => retry.mutate(d.id)}
                        disabled={retry.isPending}
                      >
                        <RefreshCw /> 重试
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <details className='text-sm'>
        <summary className='cursor-pointer text-muted-foreground'>
          如何校验签名（防止伪造回调）
        </summary>
        <p className='mt-2 text-muted-foreground'>
          请求头 <code>X-TeacherWork-Signature: t=时间戳,v1=十六进制 HMAC</code>
          ，签名内容是 <code>{'{t}.{原始正文}'}</code>，密钥是登记时返回的
          secret。 校验时用常量时间比较，并拒绝时间戳偏差超过 5 分钟的请求。
        </p>
        <pre className='mt-2 overflow-auto rounded bg-muted p-3 font-mono text-xs'>
          {SIGNATURE_SNIPPET}
        </pre>
      </details>

      <CreateWebhookDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(w) => {
          setCreated(w)
          invalidate()
        }}
      />
    </div>
  )
}

function CreateWebhookDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (w: Webhook) => void
}) {
  const [url, setUrl] = useState('')
  const [events, setEvents] = useState<Set<WebhookEvent>>(
    () => new Set(['batch.completed'])
  )
  const create = useMutation({
    mutationFn: () =>
      webhookApi.create({ url: url.trim(), events: [...events] }),
    onSuccess: (w) => {
      toast.success('已登记，请保存密钥')
      onCreated(w)
      onOpenChange(false)
      setUrl('')
    },
    onError: (e: { message: string }) => toast.error(e.message),
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>登记 Webhook</DialogTitle>
          <DialogDescription>
            公网可达的 http(s) 地址。创建后返回签名密钥，只显示一次。
          </DialogDescription>
        </DialogHeader>
        <form
          className='space-y-4'
          onSubmit={(e) => {
            e.preventDefault()
            if (url.trim() && events.size) create.mutate()
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='webhook-url'>回调地址</Label>
            <Input
              id='webhook-url'
              type='url'
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder='https://example.com/hooks/teacher-work'
              required
            />
          </div>
          <div className='space-y-2'>
            <Label>订阅事件</Label>
            {WEBHOOK_EVENTS.map((ev) => (
              <label key={ev.id} className='flex items-center gap-2 text-sm'>
                <Checkbox
                  checked={events.has(ev.id)}
                  onCheckedChange={(v) =>
                    setEvents((prev) => {
                      const next = new Set(prev)
                      if (v) next.add(ev.id)
                      else next.delete(ev.id)
                      return next
                    })
                  }
                />
                <code className='me-1 text-xs'>{ev.id}</code> {ev.label}
              </label>
            ))}
          </div>
          <DialogFooter>
            <Button
              type='button'
              variant='outline'
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type='submit'
              disabled={!url.trim() || !events.size || create.isPending}
            >
              {create.isPending && <Loader2 className='animate-spin' />}
              登记
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
