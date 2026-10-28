import { toast } from 'sonner'
import { ChangePasswordForm } from '@/features/auth/change-password/change-password-form'
import { ContentSection } from '../components/content-section'

export function SettingsSecurity() {
  return (
    <ContentSection title='账号安全' desc='定期修改密码可以更好地保护账号。'>
      <ChangePasswordForm onSuccess={() => toast.success('密码已更新')} />
    </ContentSection>
  )
}
