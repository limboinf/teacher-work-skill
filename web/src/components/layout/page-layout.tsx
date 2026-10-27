import { ConfigDrawer } from '@/components/config-drawer'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { DemoDataNotice } from './demo-data-notice'
import { Header } from './header'
import { Main } from './main'

type PageLayoutProps = {
  title: string
  description?: string
  actions?: React.ReactNode
  fluid?: boolean
  children: React.ReactNode
}

// 业务页面的统一外壳：顶部工具栏 + 标题区 + 内容
export function PageLayout({
  title,
  description,
  actions,
  fluid,
  children,
}: PageLayoutProps) {
  return (
    <>
      <Header>
        <Search className='me-auto' placeholder='搜索作业、学生、资料' />
        <ThemeSwitch />
        <ConfigDrawer />
        <ProfileDropdown />
      </Header>
      <Main fluid={fluid}>
        <DemoDataNotice />
        <div className='mb-6 flex flex-wrap items-end justify-between gap-4'>
          <div className='space-y-1'>
            <h1 className='text-2xl font-bold tracking-tight'>{title}</h1>
            {description && (
              <p className='text-muted-foreground'>{description}</p>
            )}
          </div>
          {actions && (
            <div className='flex flex-wrap items-center gap-2'>{actions}</div>
          )}
        </div>
        {children}
      </Main>
    </>
  )
}
