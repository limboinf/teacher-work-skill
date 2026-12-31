import { useEffect, useRef } from 'react'
import { useSidebar } from '@/components/ui/sidebar'

// 批改与报告页把卷面让到最大：进入时收起主导航，离开时恢复原状（左上角按钮仍可随时展开）
export function useFocusMode() {
  const { open, setOpen } = useSidebar()
  const initial = useRef(open)
  useEffect(() => {
    const wasOpen = initial.current
    setOpen(false)
    return () => setOpen(wasOpen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
