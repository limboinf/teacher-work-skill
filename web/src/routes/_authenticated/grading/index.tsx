import { createFileRoute } from '@tanstack/react-router'
import { Grading } from '@/features/grading'

export const Route = createFileRoute('/_authenticated/grading/')({
  component: Grading,
})
