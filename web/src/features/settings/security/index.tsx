import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'
import { Separator } from '@/components/ui/separator'
import { ChangePasswordForm } from '@/features/auth/change-password/change-password-form'
import { ContentSection } from '../components/content-section'
import { ApiTokensPanel } from './api-tokens'
import { WebhooksPanel } from './webhooks-panel'

export function SettingsSecurity() {
  const user = useAuthStore((s) => s.auth.user)
  // 平台管理员没有学校归属，用不到批改接口，也就不需要 Token
  const showTokens = user?.role !== 'platform_admin'
  return (
    <ContentSection title='账号安全' desc='定期修改密码可以更好地保护账号。'>
      <div className='space-y-6'>
        <ChangePasswordForm onSuccess={() => toast.success('密码已更新')} />
        {showTokens && (
          <>
            <Separator />
            <div>
              <h3 className='text-lg font-medium'>API Token</h3>
              <p className='mb-4 text-sm text-muted-foreground'>
                给脚本或外部 Agent
                用的个人访问令牌。明文只在创建时显示一次，请立即保存；每个 Token
                只能操作你自己的批次。
              </p>
              <ApiTokensPanel />
            </div>
            <Separator />
            <div>
              <h3 className='text-lg font-medium'>Webhook 回调</h3>
              <p className='mb-4 text-sm text-muted-foreground'>
                批次批改完成后主动通知你的系统，不用轮询。签名校验与重试规则见下方说明。
              </p>
              <WebhooksPanel />
            </div>
          </>
        )}
      </div>
    </ContentSection>
  )
}
