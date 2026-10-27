import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { GradingBatch } from '@/features/grading/batch'

export const Route = createFileRoute('/_authenticated/grading/$batchId')({
  validateSearch: z.object({ page: z.string().optional() }),
  component: RouteComponent,
})

function RouteComponent() {
  const { batchId } = Route.useParams()
  const { page } = Route.useSearch()
  return <GradingBatch batchId={batchId} pageId={page} />
}
