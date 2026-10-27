import {
  BookOpenCheck,
  Bot,
  CalendarCheck,
  ClipboardCheck,
  ClipboardList,
  Contact,
  GraduationCap,
  LayoutDashboard,
  Library,
  NotebookPen,
  Palette,
  Settings,
  TrendingUp,
  UserCog,
  Users,
} from 'lucide-react'
import { type SidebarData } from '../types'

export const sidebarData: SidebarData = {
  user: {
    name: '王老师',
    email: '初二数学',
    avatar: '',
  },
  teams: [
    { name: '初二(3)班', logo: GraduationCap, plan: '数学 · 42 人' },
    { name: '初二(5)班', logo: GraduationCap, plan: '数学 · 40 人' },
  ],
  navGroups: [
    {
      title: '日常',
      items: [
        { title: '工作台', url: '/', icon: LayoutDashboard },
        { title: '作业管理', url: '/assignments', icon: ClipboardList },
        {
          title: '作业批改',
          url: '/grading',
          badge: '17',
          icon: ClipboardCheck,
        },
        { title: '考勤记录', url: '/attendance', icon: CalendarCheck },
        { title: '学情分析', url: '/insights', icon: TrendingUp },
      ],
    },
    {
      title: '教学准备',
      items: [
        { title: '备课', url: '/lessons', icon: NotebookPen },
        { title: '知识库', url: '/knowledge', icon: Library },
      ],
    },
    {
      title: '开放能力',
      items: [{ title: 'Agent 接入', url: '/integrations', icon: Bot }],
    },
    {
      title: '管理',
      items: [
        { title: '学生名单', url: '/students', icon: Contact },
        { title: '班级与学生', url: '/classes', icon: Users },
        {
          title: '设置',
          icon: Settings,
          items: [
            { title: '个人资料', url: '/settings', icon: UserCog },
            { title: '外观', url: '/settings/appearance', icon: Palette },
            {
              title: '批改偏好',
              url: '/settings/display',
              icon: BookOpenCheck,
            },
          ],
        },
      ],
    },
  ],
}
