import { z } from 'zod'
import { Outlet, createFileRoute, useMatchRoute } from '@tanstack/react-router'
import { GradingBatch } from '@/features/grading/batch'

export const Route = createFileRoute('/_authenticated/grading/$batchId')({
  validateSearch: z.object({ page: z.string().optional() }),
  component: RouteComponent,
})

function RouteComponent() {
  const { batchId } = Route.useParams()
  const { page } = Route.useSearch()
  // 学情报告（$batchId.report.tsx）是嵌在本路由下的子路由，自带整页布局：
  // 命中子路由时要渲染 Outlet，否则 URL 变了页面却还停在复核台
  const matchRoute = useMatchRoute()
  const isReport = !!matchRoute({ to: '/grading/$batchId/report' })
  if (isReport) return <Outlet />
  return <GradingBatch batchId={batchId} pageId={page} />
}
