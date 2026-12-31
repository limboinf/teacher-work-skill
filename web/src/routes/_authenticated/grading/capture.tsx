import { createFileRoute } from '@tanstack/react-router'
import { CaptureUpload } from '@/features/grading/capture'

export const Route = createFileRoute('/_authenticated/grading/capture')({
  component: CaptureUpload,
})
