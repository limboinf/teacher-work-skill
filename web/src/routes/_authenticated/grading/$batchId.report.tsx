import { createFileRoute } from '@tanstack/react-router'
import { BatchReport } from '@/features/grading/report'

export const Route = createFileRoute('/_authenticated/grading/$batchId/report')(
  {
    component: RouteComponent,
  }
)

function RouteComponent() {
  const { batchId } = Route.useParams()
  return <BatchReport batchId={batchId} />
}
