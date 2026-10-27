import { toast } from 'sonner'
import { json, request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  type ManagedUser,
  type School,
  type Secret,
  type RunAction,
} from './types'

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm'

export function SchoolForm({ busy, act }: { busy: boolean; act: RunAction }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>创建学校</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className='grid gap-4'
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            void act(async () => {
              await request(
                '/api/admin/schools',
                json('POST', { name: String(data.get('name')).trim() })
              )
              form.reset()
              toast.success('学校已创建')
            })
          }}
        >
          <div className='grid gap-2'>
            <Label htmlFor='school-name'>学校名称</Label>
            <Input
              id='school-name'
              name='name'
              required
              maxLength={120}
              disabled={busy}
            />
          </div>
          <Button disabled={busy}>创建学校</Button>
        </form>
      </CardContent>
    </Card>
  )
}

export function AccountForm({
  busy,
  act,
  schools,
  schoolsLoading,
  onSecret,
}: {
  busy: boolean
  act: RunAction
  schools: School[] | undefined
  schoolsLoading: boolean
  onSecret: (secret: Secret) => void
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>开通账号</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          className='grid gap-4'
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            void act(async () => {
              const created = await request<
                ManagedUser & { initial_password: string }
              >(
                '/api/admin/users',
                json('POST', {
                  username: String(data.get('email')).trim(),
                  display_name: String(data.get('display_name')).trim(),
                  school_id: data.get('school_id'),
                  role: data.get('role'),
                })
              )
              onSecret({
                username: created.username,
                password: created.initial_password,
              })
              form.reset()
            })
          }}
        >
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-2'>
              <Label htmlFor='account-name'>姓名</Label>
              <Input
                id='account-name'
                name='display_name'
                required
                maxLength={80}
                disabled={busy}
              />
            </div>
            <div className='grid gap-2'>
              <Label htmlFor='account-email'>邮箱地址</Label>
              <Input
                id='account-email'
                name='email'
                type='email'
                autoComplete='email'
                required
                maxLength={254}
                disabled={busy}
                placeholder='name@example.com'
              />
            </div>
          </div>
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid gap-2'>
              <Label htmlFor='account-school'>学校</Label>
              <select
                id='account-school'
                name='school_id'
                required
                className={selectClass}
                disabled={busy || schoolsLoading}
              >
                <option value=''>选择学校</option>
                {schools
                  ?.filter((s) => s.status === 'active')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className='grid gap-2'>
              <Label htmlFor='account-role'>角色</Label>
              <select
                id='account-role'
                name='role'
                className={selectClass}
                disabled={busy}
              >
                <option value='teacher'>老师</option>
                <option value='school_admin'>学校管理员</option>
              </select>
            </div>
          </div>
          <Button
            disabled={busy || !schools?.some((s) => s.status === 'active')}
          >
            开通账号并生成初始密码
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
