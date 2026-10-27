import { createFileRoute } from '@tanstack/react-router'
import { Assignments } from '@/features/assignments'

export const Route = createFileRoute('/_authenticated/assignments/')({
  component: Assignments,
})
