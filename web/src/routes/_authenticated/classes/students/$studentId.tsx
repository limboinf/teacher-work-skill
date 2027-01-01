import { createFileRoute } from '@tanstack/react-router'
import { StudentProfilePage } from '@/features/grading/classes/student-profile'

export const Route = createFileRoute(
  '/_authenticated/classes/students/$studentId'
)({
  component: RouteComponent,
})

function RouteComponent() {
  const { studentId } = Route.useParams()
  return <StudentProfilePage studentId={studentId} />
}
