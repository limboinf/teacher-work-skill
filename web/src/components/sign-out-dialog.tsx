import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import {
  announceAuthChange,
  clearPrivateDrafts,
  useAuthStore,
} from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { ConfirmDialog } from '@/components/confirm-dialog'

export function SignOutDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title='退出登录'
      desc='退出会清除这台设备上未保存的批改草稿，请先保存需要保留的修改。'
      confirmText={busy ? '正在退出…' : '退出登录'}
      destructive
      disabled={busy}
      handleConfirm={async () => {
        setBusy(true)
        try {
          await authApi.logout()
          queryClient.clear()
          clearPrivateDrafts()
          useAuthStore.getState().auth.reset()
          announceAuthChange()
          onOpenChange(false)
          await navigate({ to: '/login', replace: true })
        } catch (error) {
          toast.error(
            error instanceof Error ? error.message : '退出失败，请重试'
          )
        } finally {
          setBusy(false)
        }
      }}
      className='sm:max-w-sm'
    />
  )
}
