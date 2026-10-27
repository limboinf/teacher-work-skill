import { useLocation } from '@tanstack/react-router'

const demoSections = [
  '/assignments',
  '/attendance',
  '/insights',
  '/lessons',
  '/knowledge',
  '/integrations',
  '/students',
  '/classes',
]

export function DemoDataNotice() {
  const pathname = useLocation({ select: (location) => location.pathname })
  if (
    pathname !== '/' &&
    !demoSections.some(
      (section) => pathname === section || pathname.startsWith(`${section}/`)
    )
  )
    return null
  return (
    <p
      role='note'
      className='mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200'
    >
      示例数据：本页用于功能演示，作业、学生、班级及统计均为示例，不代表本校真实教学数据。真实作业请进入“作业批改”。
    </p>
  )
}
