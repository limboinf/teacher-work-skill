import { AuthLayout } from '../auth-layout'
import { UserAuthForm } from './components/user-auth-form'

export function SignIn() {
  return (
    <AuthLayout>
      <div className='space-y-6'>
        <div className='space-y-2'>
          <p className='inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
            <span className='size-1.5 rounded-full bg-[#C83E32] dark:bg-[#E86B5E]' />
            教师端账号入口
          </p>
          <h1 className='text-2xl font-semibold text-balance text-foreground'>
            登录教师工作台
          </h1>
          <p className='text-sm leading-relaxed text-pretty text-muted-foreground'>
            使用学校分配的邮箱登录，存量账号可直接填写原登录名。
          </p>
        </div>

        <UserAuthForm />
      </div>
    </AuthLayout>
  )
}
