import { School } from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { useLayout } from '@/context/layout-provider'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from '@/components/ui/sidebar'
import { navGroupsFor } from './data/sidebar-data'
import { NavGroup } from './nav-group'
import { NavUser } from './nav-user'

export function AppSidebar() {
  const { collapsible, variant } = useLayout()
  const user = useAuthStore((s) => s.auth.user)
  const groups = navGroupsFor(user)
  return (
    <Sidebar collapsible={collapsible} variant={variant}>
      <SidebarHeader>
        <div className='flex items-center gap-3 p-2'>
          <School className='size-7 shrink-0 text-primary' />
          <div className='min-w-0 group-data-[collapsible=icon]:hidden'>
            <p className='truncate font-semibold'>
              {user?.school_name ?? '平台管理'}
            </p>
            <p className='text-xs text-muted-foreground'>
              {user?.role === 'platform_admin' ? '平台管理' : '作业批改台'}
            </p>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        {groups.map((props) => (
          <NavGroup key={props.title} {...props} />
        ))}
      </SidebarContent>
      <SidebarFooter>
        <NavUser
          user={{
            name: user?.display_name ?? '',
            email: user?.username ?? '',
            avatar: '',
          }}
        />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
