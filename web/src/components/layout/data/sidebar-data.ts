import {
  ClipboardCheck,
  FileCheck2,
  KeyRound,
  LayoutDashboard,
  Library,
  Palette,
  Settings,
  ShieldCheck,
  UserCog,
  Users,
} from 'lucide-react'
import { type AuthUser } from '@/stores/auth-store'
import { type NavGroup } from '../types'

const teacherNavGroups: NavGroup[] = [
  {
    title: '教学工作台',
    items: [
      { title: '今日工作台', url: '/', icon: LayoutDashboard },
      { title: '我的班级', url: '/classes', icon: Users },
      { title: '作业批改', url: '/grading', icon: ClipboardCheck },
      { title: '答案模板', url: '/papers', icon: FileCheck2 },
      { title: '我的资料', url: '/library', icon: Library },
    ],
  },
  {
    title: '设置',
    items: [
      {
        title: '设置',
        icon: Settings,
        items: [
          { title: '个人资料', url: '/settings', icon: UserCog },
          { title: '账号安全', url: '/settings/security', icon: KeyRound },
          { title: '外观', url: '/settings/appearance', icon: Palette },
        ],
      },
    ],
  },
]

export function navGroupsFor(user: AuthUser | null): NavGroup[] {
  if (!user) return []
  const management: NavGroup = {
    title: '账号管理',
    items: [
      {
        title: user.role === 'platform_admin' ? '学校与账号' : '本校账号管理',
        url: '/admin',
        icon: ShieldCheck,
      },
    ],
  }
  if (user.role === 'platform_admin') return [management]
  return user.role === 'school_admin'
    ? [teacherNavGroups[0], management, teacherNavGroups[1]]
    : teacherNavGroups
}
