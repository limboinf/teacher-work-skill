import { useState } from 'react'
import { BookText, Cable, Lock, Sparkles, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageLayout } from '@/components/layout/page-layout'
import { CodeBlock } from './code-block'
import {
  MCP_URL,
  type Permission,
  callLogs,
  connections,
  mcpTools,
  permissionMeta,
  skills,
} from './data'
import { SetupWizard } from './setup-wizard'

const permissionRank: Record<Permission, number> = {
  read: 0,
  draft: 1,
  write: 2,
}

export function Integrations() {
  const [permission, setPermission] = useState<Permission>('draft')

  return (
    <PageLayout
      title='Agent 接入'
      description='在 Codex、WorkBuddy 等 Agent 里直接查学情、出讲评，用的是和这里同一份班级数据'
    >
      <Concepts />

      <div className='mt-4 grid gap-4 lg:grid-cols-3'>
        <div className='lg:col-span-2'>
          <SetupWizard
            permission={permission}
            onPermissionChange={setPermission}
          />
        </div>
        <div className='space-y-4'>
          <ToolsCard permission={permission} />
          <SkillsCard />
        </div>
      </div>

      <Activity />
    </PageLayout>
  )
}

// 用老师能懂的比喻讲清 MCP 和 Skill 的分工
function Concepts() {
  return (
    <div className='grid gap-4 md:grid-cols-3'>
      <Card className='gap-3'>
        <CardHeader>
          <CardTitle className='flex items-center gap-2 text-base'>
            <Cable className='size-4' /> MCP：数据插座
          </CardTitle>
          <CardDescription>
            让 Agent 能读到你的班级、批改结果和知识库。不装它，Agent
            只能凭空猜。
          </CardDescription>
        </CardHeader>
      </Card>
      <Card className='gap-3'>
        <CardHeader>
          <CardTitle className='flex items-center gap-2 text-base'>
            <BookText className='size-4' /> Skill：工作说明书
          </CardTitle>
          <CardDescription>
            告诉 Agent
            一件事该怎么做，比如讲评课按什么结构写。装了它，一句话就能出成品。
          </CardDescription>
        </CardHeader>
      </Card>
      <Card className='gap-3'>
        <CardHeader>
          <CardTitle className='text-base'>服务地址</CardTitle>
          <CardDescription>大多数 Agent 只需要这一行</CardDescription>
        </CardHeader>
        <CardContent>
          <CodeBlock lang='MCP · Streamable HTTP' text={MCP_URL} />
        </CardContent>
      </Card>
    </div>
  )
}

function ToolsCard({ permission }: { permission: Permission }) {
  const enabled = mcpTools.filter(
    (t) => permissionRank[t.level] <= permissionRank[permission]
  ).length

  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex items-center gap-2'>
          <Wrench className='size-4' /> Agent 能用的工具
        </CardTitle>
        <CardDescription>
          当前权限「{permissionMeta[permission].label}」开放 {enabled} /{' '}
          {mcpTools.length} 个
        </CardDescription>
      </CardHeader>
      <CardContent className='space-y-2'>
        {mcpTools.map((t) => {
          const on = permissionRank[t.level] <= permissionRank[permission]
          return (
            <div
              key={t.name}
              className={cn(
                'rounded-md border p-2.5',
                !on && 'bg-muted/40 opacity-60'
              )}
            >
              <div className='flex items-center gap-2 text-sm font-medium'>
                {t.title}
                {!on && <Lock className='size-3 text-muted-foreground' />}
                <code className='ms-auto text-[11px] font-normal text-muted-foreground'>
                  {t.name}
                </code>
              </div>
              <p className='text-xs text-muted-foreground'>{t.description}</p>
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}

function SkillsCard() {
  const copyExample = async (text: string) => {
    await navigator.clipboard.writeText(text)
    toast.success('已复制，粘贴到 Agent 里试试')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className='flex items-center gap-2'>
          <Sparkles className='size-4' /> 官方 Skill
        </CardTitle>
        <CardDescription>装好后，对 Agent 说这些话就能触发</CardDescription>
      </CardHeader>
      <CardContent className='space-y-3'>
        {skills.map((s) => (
          <div key={s.id} className='space-y-1.5 rounded-md border p-2.5'>
            <div className='text-sm font-medium'>{s.name}</div>
            <p className='text-xs text-muted-foreground'>{s.description}</p>
            <button
              type='button'
              onClick={() => copyExample(s.example)}
              className='w-full rounded bg-muted/60 px-2 py-1.5 text-start text-xs hover:bg-muted'
              title='点击复制'
            >
              “{s.example}”
            </button>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function Activity() {
  return (
    <Tabs defaultValue='connections' className='mt-4 space-y-4'>
      <TabsList>
        <TabsTrigger value='connections'>
          已连接的 Agent ({connections.length})
        </TabsTrigger>
        <TabsTrigger value='logs'>调用记录</TabsTrigger>
      </TabsList>

      <TabsContent value='connections'>
        <Card className='py-0'>
          <CardContent className='px-0'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='ps-6'>Agent</TableHead>
                  <TableHead>凭证</TableHead>
                  <TableHead>班级</TableHead>
                  <TableHead>权限</TableHead>
                  <TableHead>最近使用</TableHead>
                  <TableHead>累计调用</TableHead>
                  <TableHead className='pe-6 text-end'>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {connections.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className='ps-6 font-medium'>
                      {c.client}
                    </TableCell>
                    <TableCell className='font-mono text-xs'>
                      {c.credential}
                    </TableCell>
                    <TableCell>{c.scope}</TableCell>
                    <TableCell>
                      <Badge variant='secondary'>
                        {permissionMeta[c.permission].label}
                      </Badge>
                    </TableCell>
                    <TableCell className='text-muted-foreground'>
                      {c.lastUsed}
                    </TableCell>
                    <TableCell>{c.calls} 次</TableCell>
                    <TableCell className='pe-6 text-end'>
                      <Button
                        size='sm'
                        variant='ghost'
                        className='text-destructive'
                        onClick={() =>
                          toast.success(`已撤销 ${c.client} 的访问`)
                        }
                      >
                        撤销
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value='logs'>
        <Card className='py-0'>
          <CardContent className='px-0'>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='ps-6'>时间</TableHead>
                  <TableHead>Agent</TableHead>
                  <TableHead>调用工具</TableHead>
                  <TableHead>内容</TableHead>
                  <TableHead className='pe-6'>结果</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {callLogs.map((l) => (
                  <TableRow key={l.time + l.tool}>
                    <TableCell className='ps-6 text-muted-foreground'>
                      {l.time}
                    </TableCell>
                    <TableCell>{l.client}</TableCell>
                    <TableCell className='font-mono text-xs'>
                      {l.tool}
                    </TableCell>
                    <TableCell>{l.summary}</TableCell>
                    <TableCell className='pe-6'>
                      <Badge variant={l.ok ? 'outline' : 'destructive'}>
                        {l.ok ? '成功' : '已拒绝'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  )
}
