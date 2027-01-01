import { createFileRoute } from '@tanstack/react-router'
import { CaptureUpload } from '@/features/grading/capture'

export const Route = createFileRoute('/_authenticated/grading/capture')({
  validateSearch: (search: Record<string, unknown>): { classId?: string } =>
    typeof search.classId === 'string' && search.classId
      ? { classId: search.classId }
      : {},
  component: CaptureRoute,
})

function CaptureRoute() {
  const { classId } = Route.useSearch()
  return <CaptureUpload initialClassId={classId} />
}
