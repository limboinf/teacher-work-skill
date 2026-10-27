import { toast } from 'sonner'
import { type AuthUser } from '@/stores/auth-store'
import { json, request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  type School,
  type ManagedUser,
  type Secret,
  type RunAction,
  roleName,
  canManageUser,
} from './types'

export function SchoolTable({
  busy,
  act,
  schools,
  loading,
}: {
  busy: boolean
  act: RunAction
  schools: School[] | undefined
  loading: boolean
}) {
  return (
    <section className='mb-8'>
      <h2 className='mb-3 text-lg font-semibold'>学校</h2>
      <div className='rounded-md border'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>学校名称</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className='text-right'>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schools?.map((school) => (
              <TableRow key={school.id}>
                <TableCell>{school.name}</TableCell>
                <TableCell>
                  {school.status === 'active' ? '正常' : '已停用'}
                </TableCell>
                <TableCell className='text-right'>
                  <Button
                    size='sm'
                    variant='outline'
                    disabled={busy}
                    onClick={() => {
                      const disabling = school.status === 'active'
                      if (
                        !window.confirm(
                          disabling
                            ? `停用「${school.name}」？该校所有账号会立即退出，已有数据保留。`
                            : `恢复「${school.name}」？`
                        )
                      )
                        return
                      void act(async () => {
                        await request(
                          `/api/admin/schools/${school.id}`,
                          json('PATCH', {
                            status: disabling ? 'disabled' : 'active',
                          })
                        )
                        toast.success('学校状态已更新')
                      })
                    }}
                  >
                    {school.status === 'active' ? '停用学校' : '恢复学校'}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {!loading && !schools?.length && (
              <TableRow>
                <TableCell
                  colSpan={3}
                  className='py-8 text-center text-muted-foreground'
                >
                  尚无学校，请先创建一所学校。
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

export function UserTable({
  busy,
  act,
  user,
  accounts,
  loading,
  onSecret,
}: {
  busy: boolean
  act: RunAction
  user: AuthUser
  accounts: ManagedUser[] | undefined
  loading: boolean
  onSecret: (secret: Secret) => void
}) {
  return (
    <section>
      <h2 className='mb-3 text-lg font-semibold'>账号</h2>
      <p className='mb-4 text-sm text-muted-foreground'>
        重置密码会立即撤销旧会话，账号下次登录需修改密码。
      </p>
      <div className='rounded-md border'>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>姓名 / 邮箱或账号</TableHead>
              <TableHead>学校</TableHead>
              <TableHead>角色</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className='text-right'>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts?.map((account) => (
              <TableRow key={account.id}>
                <TableCell>
                  <div className='font-medium'>{account.display_name}</div>
                  <div className='text-xs text-muted-foreground'>
                    {account.username}
                  </div>
                </TableCell>
                <TableCell>{account.school_name ?? '—'}</TableCell>
                <TableCell>{roleName[account.role]}</TableCell>
                <TableCell>
                  {account.status === 'active'
                    ? account.must_change_password
                      ? '待修改密码'
                      : '正常'
                    : '已停用'}
                </TableCell>
                <TableCell>
                  <div className='flex justify-end gap-2'>
                    <Button
                      size='sm'
                      variant='outline'
                      disabled={busy || !canManageUser(user, account)}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `重置「${account.display_name}」的密码？该账号将立即退出。`
                          )
                        )
                          return
                        void act(async () => {
                          const result = await request<{
                            initial_password: string
                          }>(`/api/admin/users/${account.id}/reset-password`, {
                            method: 'POST',
                          })
                          onSecret({
                            username: account.username,
                            password: result.initial_password,
                          })
                        })
                      }}
                    >
                      重置密码
                    </Button>
                    <Button
                      size='sm'
                      variant='outline'
                      disabled={busy || !canManageUser(user, account)}
                      onClick={() => {
                        const disabling = account.status === 'active'
                        if (
                          !window.confirm(
                            `${disabling ? '停用' : '恢复'}「${account.display_name}」？${disabling ? '该账号将立即退出，已有数据保留。' : ''}`
                          )
                        )
                          return
                        void act(async () => {
                          await request(
                            `/api/admin/users/${account.id}`,
                            json('PATCH', {
                              status: disabling ? 'disabled' : 'active',
                            })
                          )
                          toast.success('账号状态已更新')
                        })
                      }}
                    >
                      {account.status === 'active' ? '停用' : '恢复'}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
            {loading && (
              <TableRow>
                <TableCell colSpan={5} className='py-8 text-center'>
                  正在加载账号…
                </TableCell>
              </TableRow>
            )}
            {!loading && !accounts?.length && (
              <TableRow>
                <TableCell
                  colSpan={5}
                  className='py-8 text-center text-muted-foreground'
                >
                  暂无账号。
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
