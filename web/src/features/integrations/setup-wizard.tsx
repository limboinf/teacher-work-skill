import { useState } from 'react'
import { classes } from '@/data/mock'
import {
  CheckCircle2,
  Download,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CodeBlock } from './code-block'
import {
  type AgentClient,
  type ClientId,
  type Permission,
  agentClients,
  permissionMeta,
  skills,
} from './data'

type SetupWizardProps = {
  permission: Permission
  onPermissionChange: (p: Permission) => void
}

export function SetupWizard({
  permission,
  onPermissionChange,
}: SetupWizardProps) {
  const [clientId, setClientId] = useState<ClientId>('codex')
  const [classIds, setClassIds] = useState(classes.map((c) => c.id))
  const [token, setToken] = useState<string | null>(null)

  const clients = agentClients(token)
  const client = clients.find((c) => c.id === clientId)!

  const toggleClass = (id: string, on: boolean) =>
    setClassIds((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)))

  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex items-center gap-2'>
          <PlugZap className='size-5' /> 四步接入你的 Agent
        </CardTitle>
      </CardHeader>
      <CardContent className='space-y-8'>
        <Step n={1} title='选择你在用的 Agent'>
          <div className='grid gap-2 sm:grid-cols-2 xl:grid-cols-4'>
            {clients.map((c) => (
              <button
                key={c.id}
                type='button'
                onClick={() => setClientId(c.id)}
                className={cn(
                  'rounded-lg border p-3 text-start transition-colors hover:bg-accent',
                  c.id === clientId && 'border-primary ring-1 ring-primary'
                )}
              >
                <div className='font-medium'>{c.name}</div>
                <div className='text-xs text-muted-foreground'>{c.vendor}</div>
              </button>
            ))}
          </div>
        </Step>

        <Step n={2} title='决定 Agent 能看什么、能做什么'>
          <div className='grid gap-4 md:grid-cols-2'>
            <div className='space-y-2'>
              <div className='text-sm font-medium'>可访问的班级</div>
              {classes.map((c) => (
                <Label
                  key={c.id}
                  className='flex items-center gap-2 rounded-md border p-2.5 font-normal'
                >
                  <Checkbox
                    checked={classIds.includes(c.id)}
                    onCheckedChange={(v) => toggleClass(c.id, v === true)}
                  />
                  {c.name}
                  <span className='ms-auto text-xs text-muted-foreground'>
                    {c.studentCount} 人
                  </span>
                </Label>
              ))}
              <p className='text-xs text-muted-foreground'>
                学生姓名默认以学号代替，Agent 拿不到真实姓名。
              </p>
            </div>
            <div className='space-y-2'>
              <div className='text-sm font-medium'>权限</div>
              <RadioGroup
                value={permission}
                onValueChange={(v) => onPermissionChange(v as Permission)}
              >
                {(Object.keys(permissionMeta) as Permission[]).map((p) => (
                  <Label
                    key={p}
                    className='flex items-start gap-2 rounded-md border p-2.5 font-normal'
                  >
                    <RadioGroupItem value={p} className='mt-0.5' />
                    <span>
                      <span className='font-medium'>
                        {permissionMeta[p].label}
                      </span>
                      {p === 'draft' && (
                        <Badge variant='secondary' className='ms-2'>
                          推荐
                        </Badge>
                      )}
                      <span className='block text-xs text-muted-foreground'>
                        {permissionMeta[p].hint}
                      </span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            </div>
          </div>
        </Step>

        <Step n={3} title='获取连接凭证'>
          <Credential client={client} token={token} onGenerate={setToken} />
        </Step>

        <Step n={4} title={`在 ${client.name} 里完成配置`}>
          <InstallGuide client={client} />
        </Step>
      </CardContent>
    </Card>
  )
}

function Step({
  n,
  title,
  children,
}: {
  n: number
  title: string
  children: React.ReactNode
}) {
  return (
    <section className='flex gap-4'>
      <div className='flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground'>
        {n}
      </div>
      <div className='min-w-0 flex-1 space-y-3'>
        <h3 className='pt-0.5 font-semibold'>{title}</h3>
        {children}
      </div>
    </section>
  )
}

function Credential({
  client,
  token,
  onGenerate,
}: {
  client: AgentClient
  token: string | null
  onGenerate: (t: string) => void
}) {
  if (client.auth === 'oauth') {
    return (
      <Alert>
        <ShieldCheck />
        <AlertTitle>{client.name} 支持一键授权，无需令牌</AlertTitle>
        <AlertDescription>
          首次连接时会跳转到批改台的授权页，确认上面的班级和权限即可。
        </AlertDescription>
      </Alert>
    )
  }

  if (!token) {
    return (
      <div className='flex flex-wrap items-center gap-3'>
        <Button onClick={() => onGenerate(randomToken())}>
          <KeyRound /> 生成访问令牌
        </Button>
        <span className='text-sm text-muted-foreground'>
          令牌相当于你的“钥匙”，只在生成时完整显示一次。
        </span>
      </div>
    )
  }

  return (
    <div className='space-y-2'>
      <CodeBlock lang='访问令牌' text={token} />
      <Alert variant='destructive'>
        <TriangleAlert />
        <AlertTitle>请立即复制保存</AlertTitle>
        <AlertDescription>
          离开本页后无法再次查看；不要发到群里或截图分享，泄露后可在下方“已连接的
          Agent”中撤销。
        </AlertDescription>
      </Alert>
    </div>
  )
}

function InstallGuide({ client }: { client: AgentClient }) {
  return (
    <Tabs defaultValue='mcp'>
      <TabsList>
        <TabsTrigger value='mcp'>MCP 服务（必装）</TabsTrigger>
        <TabsTrigger value='skill'>Skill 包（可选）</TabsTrigger>
      </TabsList>
      <TabsContent value='mcp' className='space-y-3'>
        <StepList steps={client.mcp.steps} />
        {client.mcp.code && <CodeBlock {...client.mcp.code} />}
        <TestConnection />
      </TabsContent>
      <TabsContent value='skill' className='space-y-3'>
        <StepList steps={client.skill.steps} />
        <Button variant='outline'>
          <Download /> 下载 Skill 包（{skills.length} 个技能 · 18 KB）
        </Button>
        {client.skill.code && <CodeBlock {...client.skill.code} />}
      </TabsContent>
    </Tabs>
  )
}

function StepList({ steps }: { steps: string[] }) {
  return (
    <ol className='list-decimal space-y-1 ps-5 text-sm'>
      {steps.map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  )
}

// 演示用：模拟一次连接测试，不发真实请求
function TestConnection() {
  const [state, setState] = useState<'idle' | 'testing' | 'ok'>('idle')

  const run = () => {
    setState('testing')
    setTimeout(() => setState('ok'), 1200)
  }

  return (
    <div className='flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3'>
      <Button size='sm' onClick={run} disabled={state === 'testing'}>
        {state === 'testing' && <Loader2 className='animate-spin' />}
        测试连接
      </Button>
      {state === 'idle' && (
        <span className='text-sm text-muted-foreground'>
          配置完成后点这里，确认 Agent 已经连上批改台
        </span>
      )}
      {state === 'testing' && (
        <span className='text-sm text-muted-foreground'>
          正在等待 Agent 发起首次握手…
        </span>
      )}
      {state === 'ok' && (
        <span className='flex items-center gap-1.5 text-sm text-emerald-600'>
          <CheckCircle2 className='size-4' />
          已连接，Agent 发现了可用的工具
        </span>
      )}
    </div>
  )
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return (
    'pgt_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  )
}
