import { createFileRoute } from '@tanstack/react-router'
import { Grading } from '@/features/grading'

export const Route = createFileRoute('/_authenticated/grading/')({
  validateSearch: (search: Record<string, unknown>): { classId?: string } =>
    typeof search.classId === 'string' && search.classId
      ? { classId: search.classId }
      : {},
  component: GradingRoute,
})

function GradingRoute() {
  const { classId } = Route.useSearch()
  return <Grading initialClassId={classId} />
}
