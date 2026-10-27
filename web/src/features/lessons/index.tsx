import { useState } from 'react'
import {
  type Source,
  lessonPlan,
  lessonStatusMeta,
  lessons,
  questionBank,
} from '@/data/mock'
import {
  BookMarked,
  FileText,
  History,
  Lightbulb,
  Presentation,
  RefreshCw,
  Save,
  Sparkles,
  TrendingDown,
} from 'lucide-react'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { PageLayout } from '@/components/layout/page-layout'

const sourceIcon: Record<Source['kind'], React.ElementType> = {
  textbook: BookMarked,
  standard: BookMarked,
  plan: FileText,
  insight: TrendingDown,
  reflection: History,
}

const contextInputs = [
  '课标要求',
  '人教版教材',
  '去年教案',
  '本班学情',
  '课后反思',
]

export function Lessons() {
  const [lessonId, setLessonId] = useState('l4')
  const lesson = lessons.find((l) => l.id === lessonId)!

  return (
    <PageLayout
      fluid
      title='备课'
      description='基于本班学情和你自己的资料生成教案，定稿后自动沉淀到知识库'
      actions={
        <Button variant='outline'>
          <RefreshCw /> 调整教学进度
        </Button>
      }
    >
      <div className='grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]'>
        <Card className='h-fit gap-3 py-4'>
          <CardHeader className='px-4'>
            <CardTitle className='text-sm'>第五章 一元一次方程</CardTitle>
            <CardDescription>本周课时</CardDescription>
          </CardHeader>
          <CardContent className='space-y-1 px-2'>
            {lessons.map((l) => (
              <button
                key={l.id}
                onClick={() => setLessonId(l.id)}
                className={cn(
                  'w-full rounded-md px-3 py-2 text-start hover:bg-accent',
                  l.id === lessonId && 'bg-accent'
                )}
              >
                <div className='flex items-center justify-between gap-2'>
                  <span className='text-sm font-medium'>{l.title}</span>
                  <span
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      l.status === 'done'
                        ? 'bg-emerald-500'
                        : l.status === 'draft'
                          ? 'bg-amber-500'
                          : 'bg-muted-foreground/30'
                    )}
                  />
                </div>
                <div className='text-xs text-muted-foreground'>
                  {l.date} · {lessonStatusMeta[l.status]}
                </div>
              </button>
            ))}
          </CardContent>
        </Card>

        <div className='space-y-4'>
          <Card className='gap-3'>
            <CardHeader className='flex flex-row flex-wrap items-start justify-between gap-2'>
              <div className='space-y-1.5'>
                <CardTitle className='text-xl'>{lesson.title}</CardTitle>
                <CardDescription>
                  {lesson.date} · {lesson.classes} ·{' '}
                  {lessonStatusMeta[lesson.status]}
                </CardDescription>
              </div>
              <div className='flex flex-wrap gap-2'>
                <Button
                  variant='outline'
                  onClick={() => toast.info('PPT 导出仅供演示，暂不生成文件')}
                >
                  <Presentation /> 导出 PPT
                </Button>
                <Button variant='outline'>
                  <Sparkles /> 重新生成
                </Button>
                <Button
                  onClick={() => toast.success('已定稿，教案已存入知识库')}
                >
                  <Save /> 定稿
                </Button>
              </div>
            </CardHeader>
            <CardContent className='flex flex-wrap items-center gap-2 text-sm'>
              <span className='text-muted-foreground'>本次生成依据：</span>
              {contextInputs.map((c) => (
                <Badge key={c} variant='secondary'>
                  {c}
                </Badge>
              ))}
            </CardContent>
          </Card>

          <Tabs defaultValue='plan' className='space-y-4'>
            <TabsList>
              <TabsTrigger value='plan'>教学设计</TabsTrigger>
              <TabsTrigger value='practice'>课堂练习</TabsTrigger>
              <TabsTrigger value='handout'>学案</TabsTrigger>
              <TabsTrigger value='reflection'>课后反思</TabsTrigger>
            </TabsList>

            <TabsContent value='plan' className='space-y-4'>
              {lessonPlan.map((section) => (
                <Card key={section.id} className='gap-3'>
                  <CardHeader className='flex flex-row items-center justify-between'>
                    <CardTitle className='flex items-center gap-2 text-base'>
                      {section.title}
                      {section.edited && (
                        <Badge variant='outline'>已手动修改</Badge>
                      )}
                    </CardTitle>
                    <Button variant='ghost' size='sm' disabled={section.edited}>
                      <RefreshCw /> 重写此段
                    </Button>
                  </CardHeader>
                  <CardContent className='space-y-3'>
                    {section.insight && (
                      <div className='flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm'>
                        <Lightbulb className='mt-0.5 size-4 shrink-0 text-amber-600' />
                        <span>{section.insight}</span>
                      </div>
                    )}
                    <Textarea
                      defaultValue={section.body}
                      className='min-h-24 leading-relaxed'
                    />
                    <div className='flex flex-wrap gap-2'>
                      {section.sources.map((s) => {
                        const Icon = sourceIcon[s.kind]
                        return (
                          <Badge
                            key={s.label}
                            variant='outline'
                            className='cursor-pointer gap-1 font-normal'
                          >
                            <Icon className='size-3' />
                            {s.label}
                          </Badge>
                        )
                      })}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </TabsContent>

            <TabsContent value='practice'>
              <Card>
                <CardHeader>
                  <CardTitle className='text-base'>分层课堂练习</CardTitle>
                  <CardDescription>
                    答案已经过计算校验；可一键布置为课后作业
                  </CardDescription>
                </CardHeader>
                <CardContent className='space-y-3'>
                  {[
                    {
                      level: 'A 组 · 基础',
                      items: [
                        '利用等式的性质解方程：x+7=26',
                        '利用等式的性质解方程：-5x=20',
                      ],
                    },
                    {
                      level: 'B 组 · 提高',
                      items: [
                        '若 2x-3=5，则 4x-6 的值是多少？',
                        '若 x=1 是方程 3x+a=7 的解，求 a',
                      ],
                    },
                  ].map((group) => (
                    <div
                      key={group.level}
                      className='space-y-2 rounded-lg border p-3'
                    >
                      <div className='text-sm font-medium'>{group.level}</div>
                      <ol className='list-decimal space-y-1 ps-5 text-sm'>
                        {group.items.map((i) => (
                          <li key={i}>{i}</li>
                        ))}
                      </ol>
                    </div>
                  ))}
                  <p className='text-xs text-muted-foreground'>
                    B 组第 2 题是「{questionBank[0].stem.slice(0, 18)}
                    …」的变式题，该题本班正确率{' '}
                    {Math.round((questionBank[0].classAccuracy ?? 0) * 100)}%
                  </p>
                  <Button variant='outline'>布置为课后作业</Button>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value='handout'>
              <Card>
                <CardHeader>
                  <CardTitle className='text-base'>学生学案</CardTitle>
                  <CardDescription>
                    由教学设计生成，可导出 Word 打印
                  </CardDescription>
                </CardHeader>
                <CardContent className='space-y-2 text-sm'>
                  <p>【学习目标】能说出等式的两条性质，并会用它们变形等式。</p>
                  <p>【课前回顾】若 x=1 是方程 2x+a=6 的解，a = ____。</p>
                  <p>
                    【探究】观察天平：左右两边同时加上 2 个砝码，天平还平衡吗？
                  </p>
                  <p>
                    【归纳】性质
                    1：等式两边加（或减）同一个数（或式子），结果仍相等。
                  </p>
                  <Button variant='outline' className='mt-2'>
                    <FileText /> 导出 Word
                  </Button>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value='reflection'>
              <Card>
                <CardHeader>
                  <CardTitle className='text-base'>课后反思</CardTitle>
                  <CardDescription>
                    一句话就够，明年同一课时会自动带出
                  </CardDescription>
                </CardHeader>
                <CardContent className='space-y-3'>
                  <Textarea placeholder='例如：例 2 太难，下次换成 3x=12' />
                  <div className='rounded-lg bg-muted/50 p-3 text-sm'>
                    <div className='text-xs text-muted-foreground'>
                      去年（2025-11-05）的反思
                    </div>
                    天平动画比实物更清楚；性质 2 的“除数不能为 0”学生容易忽略。
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </PageLayout>
  )
}
