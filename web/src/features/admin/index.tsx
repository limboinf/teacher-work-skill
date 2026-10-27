import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { PageLayout } from '@/components/layout/page-layout'
import { SchoolForm, AccountForm } from './forms'
import { SchoolTable, UserTable } from './tables'
import { type School, type ManagedUser, type Secret } from './types'

export function Admin() {
  const user = useAuthStore((s) => s.auth.user)!
  const platform = user.role === 'platform_admin'
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [secret, setSecret] = useState<Secret | null>(null)
  const schools = useQuery({
    queryKey: ['admin', user.id, 'schools'],
    queryFn: () => request<School[]>('/api/admin/schools'),
    enabled: platform,
  })
  const users = useQuery({
    queryKey: ['admin', user.id, 'users'],
    queryFn: () => request<ManagedUser[]>('/api/admin/users'),
  })
  async function act(action: () => Promise<unknown>) {
    setBusy(true)
    try {
      await action()
      await queryClient.invalidateQueries({ queryKey: ['admin'] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }
  const error = users.error ?? schools.error
  return (
    <PageLayout
      title={platform ? '学校与账号管理' : '本校账号管理'}
      description={
        platform
          ? '开通学校和账号，管理账号使用状态。'
          : `${user.school_name ?? '本校'} · 管理已有老师账号，重置密码或停用账号。`
      }
    >
      {error && (
        <p role='alert' className='mb-4 text-sm text-destructive'>
          {error.message}
        </p>
      )}
      {platform && (
        <div className='mb-8 grid gap-6 lg:grid-cols-2'>
          <SchoolForm busy={busy} act={act} />
          <AccountForm
            busy={busy}
            act={act}
            schools={schools.data}
            schoolsLoading={schools.isLoading}
            onSecret={setSecret}
          />
        </div>
      )}
      {platform && (
        <SchoolTable
          busy={busy}
          act={act}
          schools={schools.data}
          loading={schools.isLoading}
        />
      )}
      <UserTable
        busy={busy}
        act={act}
        user={user}
        accounts={users.data}
        loading={users.isLoading}
        onSecret={setSecret}
      />

      <InitialPassword secret={secret} onClose={() => setSecret(null)} />
    </PageLayout>
  )
}

function InitialPassword({
  secret,
  onClose,
}: {
  secret: Secret | null
  onClose: () => void
}) {
  return (
    <Dialog
      open={!!secret}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>初始密码仅显示一次</DialogTitle>
          <DialogDescription>
            请通过已有安全渠道交给账号本人。关闭后无法再次查看；忘记时需重新重置。
          </DialogDescription>
        </DialogHeader>
        <dl className='grid gap-2'>
          <dt className='text-sm text-muted-foreground'>邮箱 / 登录账号</dt>
          <dd className='font-medium select-all'>{secret?.username}</dd>
          <dt className='text-sm text-muted-foreground'>初始密码</dt>
          <dd className='rounded-md bg-muted p-3 font-mono break-all select-all'>
            {secret?.password}
          </dd>
        </dl>
        <Button onClick={() => onClose()}>已保存，关闭</Button>
      </DialogContent>
    </Dialog>
  )
}
