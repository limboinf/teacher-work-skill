import { createFileRoute } from '@tanstack/react-router'
import { Library } from '@/features/grading/library'

export const Route = createFileRoute('/_authenticated/library/')({
  component: Library,
})
