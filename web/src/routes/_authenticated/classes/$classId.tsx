import { createFileRoute } from '@tanstack/react-router'
import { ClassDetail } from '@/features/grading/classes/class-detail'

export const Route = createFileRoute('/_authenticated/classes/$classId')({
  component: RouteComponent,
})

function RouteComponent() {
  const { classId } = Route.useParams()
  return <ClassDetail classId={classId} />
}
