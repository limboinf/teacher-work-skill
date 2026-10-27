import { createFileRoute } from '@tanstack/react-router'
import { Lessons } from '@/features/lessons'

export const Route = createFileRoute('/_authenticated/lessons/')({
  component: Lessons,
})
