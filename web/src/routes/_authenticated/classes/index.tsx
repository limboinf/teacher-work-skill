import { createFileRoute } from '@tanstack/react-router'
import { Classes } from '@/features/grading/classes'

export const Route = createFileRoute('/_authenticated/classes/')({
  component: Classes,
})
