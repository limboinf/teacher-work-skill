import { accuracyTrend, errorTypeShare, knowledgePoints } from '@/data/mock'
import { Download } from 'lucide-react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { PageLayout } from '@/components/layout/page-layout'
import { percent } from '@/components/teacher/format'
import { ProgressBar, StatCard } from '@/components/teacher/widgets'

export function Insights() {
  const chapters = [...new Set(knowledgePoints.map((k) => k.chapter))]
  const weakest = [...knowledgePoints]
    .sort((a, b) => a.mastery - b.mastery)
    .slice(0, 3)
  const totalErrors = errorTypeShare.reduce((sum, e) => sum + e.value, 0)

  return (
    <PageLayout
      title='学情分析'
      description='初二(3)班 · 数学 · 基于近 3 周 7 次作业'
      actions={
        <Button variant='outline'>
          <Download /> 导出班级周报
        </Button>
      }
    >
      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <StatCard title='近 7 次平均正确率' value='80%' hint='较上周 +3%' />
        <StatCard
          title='薄弱知识点'
          value={`${weakest.length} 个`}
          hint={weakest.map((k) => k.name).join('、')}
        />
        <StatCard
          title='需关注学生'
          value='6 人'
          hint='连续 2 次正确率低于 70%'
        />
        <StatCard title='订正完成率' value='—' hint='订正批改将在 V2 上线' />
      </div>

      <div className='mt-4 grid gap-4 lg:grid-cols-5'>
        <Card className='lg:col-span-3'>
          <CardHeader>
            <CardTitle>正确率趋势</CardTitle>
            <CardDescription>两个班的作业正确率对比</CardDescription>
          </CardHeader>
          <CardContent className='ps-0'>
            <ResponsiveContainer width='100%' height={280}>
              <LineChart data={accuracyTrend} margin={{ left: 8, right: 16 }}>
                <CartesianGrid
                  vertical={false}
                  strokeDasharray='3 3'
                  className='stroke-muted'
                />
                <XAxis
                  dataKey='name'
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  domain={[0.6, 1]}
                  tickFormatter={(v: number) => `${Math.round(v * 100)}%`}
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <Tooltip formatter={(v) => `${Math.round(Number(v) * 100)}%`} />
                <Legend />
                <Line
                  type='monotone'
                  dataKey='三班'
                  stroke='#2563eb'
                  strokeWidth={2}
                  isAnimationActive={false}
                />
                <Line
                  type='monotone'
                  dataKey='五班'
                  stroke='#94a3b8'
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className='lg:col-span-2'>
          <CardHeader>
            <CardTitle>错因分布</CardTitle>
            <CardDescription>AI 分类，老师可改</CardDescription>
          </CardHeader>
          <CardContent className='space-y-4'>
            {errorTypeShare.map((e) => (
              <div key={e.type} className='space-y-1.5'>
                <div className='flex justify-between text-sm'>
                  <span>{e.type}</span>
                  <span className='text-muted-foreground'>
                    {Math.round((e.value / totalErrors) * 100)}%
                  </span>
                </div>
                <ProgressBar value={e.value / totalErrors} />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className='mt-4'>
        <CardHeader>
          <CardTitle>知识点地图</CardTitle>
          <CardDescription>
            掌握度基于多次作业；尝试次数少于 3 次的只显示“本次表现”
          </CardDescription>
        </CardHeader>
        <CardContent className='space-y-6'>
          {chapters.map((chapter) => (
            <div key={chapter} className='space-y-2'>
              <h3 className='text-sm font-medium text-muted-foreground'>
                {chapter}
              </h3>
              <div className='grid gap-2 sm:grid-cols-2 lg:grid-cols-3'>
                {knowledgePoints
                  .filter((k) => k.chapter === chapter)
                  .map((k) => (
                    <div key={k.id} className='space-y-2 rounded-lg border p-3'>
                      <div className='flex items-center justify-between text-sm'>
                        <span className='font-medium'>{k.name}</span>
                        <span>{percent(k.mastery)}</span>
                      </div>
                      <ProgressBar value={k.mastery} tone='mastery' />
                      <p className='text-xs text-muted-foreground'>
                        来自 {k.attempts} 次作业
                      </p>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </PageLayout>
  )
}
