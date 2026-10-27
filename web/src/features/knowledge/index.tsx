import { useState } from 'react'
import { type Resource, questionBank, resources } from '@/data/mock'
import { MessageCircleQuestion, Search, Upload } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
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
import { percent } from '@/components/teacher/format'

const teachingTypes: Resource['type'][] = [
  '教案',
  '课件',
  '试卷',
  '教辅答案',
  '学案',
]
export function Knowledge() {
  const [query, setQuery] = useState('')
  const match = (r: Resource) =>
    !query || r.title.includes(query) || r.chapter.includes(query)

  return (
    <PageLayout
      title='腾讯 ima 知识库'
      description='你的教学资料中心：批改和备课的产出会自动沉淀到这里'
      actions={
        <Button>
          <Upload /> 上传资料
        </Button>
      }
    >
      <div className='grid gap-4 lg:grid-cols-3'>
        <Card className='lg:col-span-2'>
          <CardHeader>
            <CardTitle className='flex items-center gap-2'>
              <MessageCircleQuestion className='size-5' /> 问问知识库
            </CardTitle>
            <CardDescription>
              回答只引用你的资料，每条结论都附出处
            </CardDescription>
          </CardHeader>
          <CardContent className='space-y-3'>
            <div className='relative'>
              <Search className='absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground' />
              <Input
                className='ps-9'
                placeholder='例如：我去年讲等式的性质用的哪个例子？'
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className='space-y-2 rounded-lg bg-muted/50 p-3 text-sm'>
              <p>
                去年你用的是<strong>天平实验</strong>导入，例题为 x+7=26 和
                -5x=20；课后反思提到“天平动画比实物更清楚”。
              </p>
              <div className='flex flex-wrap gap-2'>
                <Badge variant='outline' className='font-normal'>
                  出处：5.2 等式的性质（2025 版）
                </Badge>
                <Badge variant='outline' className='font-normal'>
                  出处：课后反思 2025-11-05
                </Badge>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>资料概览</CardTitle>
            <CardDescription>其中 2 份为自动沉淀</CardDescription>
          </CardHeader>
          <CardContent className='grid grid-cols-2 gap-3 text-sm'>
            {[
              [
                '资料',
                `${resources.filter((r) => teachingTypes.includes(r.type)).length} 份`,
              ],
              ['题目', `${questionBank.length} 道`],
              ['被备课引用', '37 次'],
              ['已用空间', '0.4 / 1 GB'],
            ].map(([k, v]) => (
              <div key={k} className='rounded-lg border p-3'>
                <div className='text-xs text-muted-foreground'>{k}</div>
                <div className='text-lg font-semibold'>{v}</div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue='resources' className='mt-4 space-y-4'>
        <TabsList>
          <TabsTrigger value='resources'>我的资料</TabsTrigger>
          <TabsTrigger value='bank'>题库</TabsTrigger>
        </TabsList>

        <TabsContent value='resources'>
          <ResourceTable
            list={resources.filter(
              (r) => teachingTypes.includes(r.type) && match(r)
            )}
          />
        </TabsContent>

        <TabsContent value='bank'>
          <div className='grid gap-3 md:grid-cols-2'>
            {questionBank.map((q) => (
              <Card key={q.id} className='gap-3 py-4'>
                <CardContent className='space-y-3 px-4'>
                  <p className='font-medium'>{q.stem}</p>
                  <div className='flex flex-wrap items-center gap-2 text-xs'>
                    <Badge variant='secondary'>{q.knowledgePoint}</Badge>
                    <Badge variant='outline'>难度 {q.difficulty}</Badge>
                    <span className='text-muted-foreground'>
                      来源：{q.source}
                    </span>
                  </div>
                  <div className='flex items-center justify-between text-sm'>
                    <span className='text-muted-foreground'>
                      本班正确率{' '}
                      <span className='font-medium text-foreground'>
                        {percent(q.classAccuracy)}
                      </span>
                    </span>
                    <Button size='sm' variant='outline'>
                      找相似题
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </PageLayout>
  )
}

function ResourceTable({ list }: { list: Resource[] }) {
  return (
    <Card className='py-0'>
      <CardContent className='px-0'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className='ps-6'>名称</TableHead>
              <TableHead>类型</TableHead>
              <TableHead>章节</TableHead>
              <TableHead>来源</TableHead>
              <TableHead>被引用</TableHead>
              <TableHead className='pe-6'>更新</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((r) => (
              <TableRow key={r.id}>
                <TableCell className='ps-6 font-medium'>{r.title}</TableCell>
                <TableCell>
                  <Badge variant='secondary'>{r.type}</Badge>
                </TableCell>
                <TableCell>{r.chapter}</TableCell>
                <TableCell>
                  <Badge
                    variant={r.source === '自动沉淀' ? 'default' : 'outline'}
                  >
                    {r.source}
                  </Badge>
                </TableCell>
                <TableCell>{r.citedCount} 次</TableCell>
                <TableCell className='pe-6 text-muted-foreground'>
                  {r.updatedAt}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}
