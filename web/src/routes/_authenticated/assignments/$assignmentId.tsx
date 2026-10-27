import { createFileRoute } from '@tanstack/react-router'
import { AssignmentDetail } from '@/features/assignments/detail'

export const Route = createFileRoute(
  '/_authenticated/assignments/$assignmentId'
)({
  component: RouteComponent,
})

function RouteComponent() {
  const { assignmentId } = Route.useParams()
  return <AssignmentDetail assignmentId={assignmentId} />
}
