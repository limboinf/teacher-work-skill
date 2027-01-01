import { createFileRoute } from '@tanstack/react-router'
import { SettingsUsage } from '@/features/settings/usage'

export const Route = createFileRoute('/_authenticated/settings/usage')({
  component: SettingsUsage,
})
