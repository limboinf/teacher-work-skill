import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Eye, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { identityKey, useAuthStore } from '@/stores/auth-store'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import {
  type ApiToken,
  EXPIRY_OPTIONS,
  type CreateTokenBody,
  SCOPE_DESCRIPTIONS,
  SCOPE_LABELS,
  TOKEN_SCOPES,
  type TokenScope,
  type TokenUsage,
  tokenApi,
} from './token-api'

const formatDate = (value: number | null | undefined) =>
  value ? new Date(value * 1000).toLocaleString('zh-CN') : '—'

const tokensKey = (idKey: string) => ['auth', 'tokens', idKey] as const

// API Token 管理面板：列表、创建、一次性明文展示、吊销、调用记录
export function ApiTokensPanel() {
  const user = useAuthStore((s) => s.auth.user)
  const queryClient = useQueryClient()
  const [createOpen, setCreateOpen] = useState(false)
  const [created, setCreated] = useState<(ApiToken & { token: string }) | null>(
    null
  )
  const [revoking, setRevoking] = useState<ApiToken | null>(null)
  const [usageOf, setUsageOf] = useState<ApiToken | null>(null)
  const tokens = useQuery({
    queryKey: tokensKey(identityKey(user)),
    queryFn: tokenApi.list,
    enabled: !!user,
  })
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: tokensKey(identityKey(user)) })

  const revoke = useMutation({
    mutationFn: (id: string) => tokenApi.revoke(id),
    onSuccess: async () => {
      toast.success('Token 已吊销')
      setRevoking(null)
      await invalidate()
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : '吊销失败'),
  })
  const usage = useQuery({
    queryKey: ['auth', 'token-usage', identityKey(user), usageOf?.id],
    queryFn: () => tokenApi.usage(usageOf!.id),
    enabled: !!usageOf,
  })

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('已复制')
    } catch {
      toast.error('复制失败，请手动选中复制')
    }
  }

  return (
    <div className='space-y-4'>
      <div className='space-y-4'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <p className='text-xs text-muted-foreground'>
            请求头：<code>Authorization: Bearer &lt;token&gt;</code>；每个 Token
            独立限频（5 分钟 600 次），所有调用都有审计记录。
          </p>
          <Button size='sm' onClick={() => setCreateOpen(true)}>
            <Plus /> 创建 Token
          </Button>
        </div>

        {tokens.error && (
          <p className='text-sm text-destructive'>{tokens.error.message}</p>
        )}

        {!tokens.isLoading && !tokens.error && tokens.data?.length === 0 && (
          <p className='rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground'>
            还没有创建过 API Token。
          </p>
        )}

        {tokens.data && tokens.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>名称</TableHead>
                <TableHead>权限</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className='text-right'>操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.data.map((token) => (
                <TableRow
                  key={token.id}
                  className={token.active ? '' : 'opacity-60'}
                >
                  <TableCell>
                    <div className='font-medium'>{token.name}</div>
                    <div className='font-mono text-xs text-muted-foreground'>
                      {token.prefix}
                      {'••••••••'}
                    </div>
                    <div className='text-xs text-muted-foreground'>
                      {token.expires_at
                        ? `到期 ${formatDate(token.expires_at)}`
                        : '长期有效'}
                      {' · 最近使用 '}
                      {formatDate(token.last_used_at)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className='flex flex-wrap gap-1'>
                      {token.scopes.map((scope) => (
                        <Badge key={scope} variant='secondary'>
                          {SCOPE_LABELS[scope as TokenScope] ?? scope}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className='text-xs'>
                    {token.revoked_at
                      ? `已吊销 ${formatDate(token.revoked_at)}`
                      : token.active
                        ? '有效'
                        : '已过期'}
                  </TableCell>
                  <TableCell className='text-right'>
                    <Button
                      size='sm'
                      variant='ghost'
                      onClick={() => setUsageOf(token)}
                    >
                      <Eye /> 调用记录
                    </Button>
                    {token.active && (
                      <Button
                        size='sm'
                        variant='ghost'
                        className='text-destructive'
                        disabled={revoke.isPending}
                        onClick={() => setRevoking(token)}
                      >
                        <Trash2 /> 吊销
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <CreateTokenDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(token) => {
          setCreated(token)
          invalidate()
        }}
      />

      <Dialog
        open={!!revoking}
        onOpenChange={(open) => !open && setRevoking(null)}
      >
        <DialogContent className='sm:max-w-sm'>
          <DialogHeader>
            <DialogTitle>吊销 Token</DialogTitle>
            <DialogDescription>
              「{revoking?.name}」将立刻失效，正在使用它的脚本会收到
              401。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant='outline' onClick={() => setRevoking(null)}>
              取消
            </Button>
            <Button
              variant='destructive'
              disabled={revoke.isPending}
              onClick={() => revoking && revoke.mutate(revoking.id)}
            >
              {revoke.isPending && <Loader2 className='animate-spin' />}
              确认吊销
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <UsageDialog
        token={usageOf}
        onClose={() => setUsageOf(null)}
        rows={usage.data}
        loading={usage.isLoading}
      />

      <Dialog
        open={!!created}
        onOpenChange={(open) => !open && setCreated(null)}
      >
        <DialogContent className='sm:max-w-lg'>
          <DialogHeader>
            <DialogTitle className='flex items-center gap-2'>
              <KeyRound className='size-4' /> Token 已创建
            </DialogTitle>
            <DialogDescription>
              这是唯一一次显示明文，关闭后无法再次查看。请立即复制保存到安全的地方。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            readOnly
            value={created?.token ?? ''}
            className='font-mono text-xs'
            rows={3}
          />
          <DialogFooter>
            <Button variant='outline' onClick={() => setCreated(null)}>
              我已保存
            </Button>
            <Button onClick={() => created && copy(created.token)}>
              <Copy /> 复制
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function CreateTokenDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (token: ApiToken & { token: string }) => void
}) {
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<TokenScope[]>(['grading:read'])
  const [expiry, setExpiry] = useState<string>('30')
  const create = useMutation({
    mutationFn: (body: CreateTokenBody) => tokenApi.create(body),
    onSuccess: (token) => {
      onCreated(token)
      onOpenChange(false)
      setName('')
      setScopes(['grading:read'])
      setExpiry('30')
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : '创建失败'),
  })
  const selected = EXPIRY_OPTIONS.find(
    (option) => String(option.days) === expiry
  )
  const toggle = (scope: TokenScope) =>
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>创建 API Token</DialogTitle>
          <DialogDescription>按最小权限只勾选需要的范围</DialogDescription>
        </DialogHeader>
        <form
          className='space-y-4'
          onSubmit={(e) => {
            e.preventDefault()
            create.mutate({
              name: name.trim(),
              scopes,
              expires_in_days: selected?.days ?? null,
            })
          }}
        >
          <div className='space-y-2'>
            <Label htmlFor='token-name'>名称</Label>
            <Input
              id='token-name'
              value={name}
              maxLength={60}
              placeholder='例如：错题同步脚本'
              required
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className='space-y-2'>
            <Label htmlFor='token-expiry'>有效期</Label>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger id='token-expiry' className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.map((option) => (
                  <SelectItem key={option.label} value={String(option.days)}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <fieldset className='space-y-2'>
            <legend className='text-sm font-medium'>权限范围</legend>
            {TOKEN_SCOPES.map((scope) => (
              <label key={scope} className='flex items-start gap-2 text-sm'>
                <input
                  type='checkbox'
                  className='mt-1'
                  checked={scopes.includes(scope)}
                  onChange={() => toggle(scope)}
                />
                <span>
                  <span className='font-medium'>{SCOPE_LABELS[scope]}</span>
                  <span className='block text-xs text-muted-foreground'>
                    {scope} · {SCOPE_DESCRIPTIONS[scope]}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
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
              disabled={!name.trim() || !scopes.length || create.isPending}
            >
              {create.isPending && <Loader2 className='animate-spin' />}
              创建
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function UsageDialog({
  token,
  onClose,
  rows,
  loading,
}: {
  token: ApiToken | null
  onClose: () => void
  rows: TokenUsage[] | undefined
  loading: boolean
}) {
  return (
    <Dialog open={!!token} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>调用记录 · {token?.name}</DialogTitle>
          <DialogDescription>
            最近 200 次 API 调用，保留 180 天
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <Loader2 className='mx-auto animate-spin' />
        ) : !rows?.length ? (
          <p className='text-sm text-muted-foreground'>还没有调用记录。</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>接口</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className='text-right'>耗时</TableHead>
                <TableHead className='text-right'>页数</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, 50).map((row, i) => (
                <TableRow key={i}>
                  <TableCell className='text-xs'>
                    {formatDate(row.created_at)}
                  </TableCell>
                  <TableCell className='font-mono text-xs'>
                    {row.method} {row.path}
                  </TableCell>
                  <TableCell className='text-xs'>{row.status}</TableCell>
                  <TableCell className='text-right text-xs'>
                    {row.duration_ms} ms
                  </TableCell>
                  <TableCell className='text-right text-xs'>
                    {row.pages || '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  )
}
