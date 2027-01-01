import { createFileRoute } from '@tanstack/react-router'
import { PaperDetail } from '@/features/grading/papers/paper-detail'

export const Route = createFileRoute('/_authenticated/papers/$paperId')({
  component: RouteComponent,
})

function RouteComponent() {
  const { paperId } = Route.useParams()
  return <PaperDetail paperId={paperId} />
}
