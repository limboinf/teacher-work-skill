import { useState } from 'react'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { authApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const roleLabels = {
  teacher: '教师',
  school_admin: '学校管理员',
  platform_admin: '平台管理员',
} as const

function ReadOnlyField({ value }: { value: string }) {
  return (
    <p className='rounded-md border border-input bg-muted/40 px-3 py-2 text-sm text-muted-foreground'>
      {value}
    </p>
  )
}

export function ProfileForm() {
  const user = useAuthStore((s) => s.auth.user)
  const [name, setName] = useState(user?.display_name ?? '')
  const [busy, setBusy] = useState(false)
  const trimmed = name.trim()
  const unchanged = !trimmed || trimmed === user?.display_name

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (unchanged) return
    setBusy(true)
    try {
      const { user: updated } = await authApi.updateProfile(trimmed)
      useAuthStore.setState((state) => ({
        auth: { ...state.auth, user: updated },
      }))
      toast.success('姓名已更新')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className='space-y-6'>
      <div className='grid gap-2'>
        <Label htmlFor='display-name'>姓名</Label>
        <Input
          id='display-name'
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={100}
          required
          disabled={busy || !user}
        />
        <p className='text-sm text-muted-foreground'>
          姓名会展示在页面右上角与协作场景中。
        </p>
      </div>
      <div className='grid gap-2'>
        <Label>登录邮箱</Label>
        <ReadOnlyField value={user?.username ?? ''} />
        <p className='text-sm text-muted-foreground'>
          登录邮箱由管理员分配，如需变更请联系学校管理员。
        </p>
      </div>
      <div className='grid gap-2'>
        <Label>角色</Label>
        <ReadOnlyField value={user ? roleLabels[user.role] : ''} />
      </div>
      <div className='grid gap-2'>
        <Label>所属学校</Label>
        <ReadOnlyField value={user?.school_name ?? (user ? '平台' : '')} />
      </div>
      <Button type='submit' disabled={busy || unchanged || !user}>
        {busy ? '正在保存…' : '保存修改'}
      </Button>
    </form>
  )
}
