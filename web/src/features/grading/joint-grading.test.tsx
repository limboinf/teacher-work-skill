import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { type PageInfo, gradingApi } from './api'
import { JointGradingDialog } from './joint-grading'

const page = (
  id: string,
  position: number,
  status: PageInfo['status'],
  name = `${id}.png`
): PageInfo => ({
  id,
  position,
  name,
  status,
  job_id: null,
  error: null,
  reviewed: false,
  width: 300,
  height: 400,
  question_count: null,
  cloud_status: null,
  submitted_at: null,
})

const show = async (pages: PageInfo[]) => {
  const screen = await render(
    <QueryClientProvider client={new QueryClient()}>
      <Toaster />
      <JointGradingDialog batchId='b1' pages={pages} />
    </QueryClientProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: '跨页合并批改' }))
  return screen
}

describe('JointGradingDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useAuthStore.getState().auth.setSession({
      user: {
        id: 'u1',
        username: 'teacher@example.com',
        display_name: '王老师',
        role: 'teacher',
        school_id: 's1',
        school_name: '实验小学',
        must_change_password: false,
      },
      csrf_token: 'csrf',
    })
  })

  it('submits 2–6 ungraded pages together in page order using teacher-friendly wording', async () => {
    const joint = vi.spyOn(gradingApi, 'gradeJointly').mockResolvedValue({
      group: 'g1',
      page_ids: ['p1', 'p2'],
      running: true,
    })
    const screen = await show([
      page('p0', 0, 'done'),
      page('p1', 1, 'pending'),
      page('p2', 2, 'failed'),
      page('p3', 3, 'polling'),
    ])
    // 标题与描述不使用“联合任务”等工程师黑话
    await expect
      .element(screen.getByRole('heading', { name: '跨页合并批改' }))
      .toBeInTheDocument()
    await expect.element(screen.getByText(/联合任务/)).not.toBeInTheDocument()

    // 已批改与进行中的页面不在候选里
    await expect
      .element(screen.getByRole('checkbox', { name: '第 2 页 p1.png' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('checkbox', { name: '第 3 页 p2.png' }))
      .toBeInTheDocument()
    expect(
      screen.getByRole('checkbox', { name: '第 1 页 p0.png' })
    ).not.toBeInTheDocument()

    const submit = screen.getByRole('button', { name: '合并批改 0 页' })
    await expect.element(submit).toBeDisabled()
    await userEvent.click(
      screen.getByRole('checkbox', { name: '第 3 页 p2.png' })
    )
    await userEvent.click(
      screen.getByRole('checkbox', { name: '第 2 页 p1.png' })
    )
    await userEvent.click(screen.getByRole('button', { name: '合并批改 2 页' }))
    await vi.waitFor(() =>
      expect(joint).toHaveBeenCalledWith('b1', ['p2', 'p1'])
    )
    await expect
      .element(screen.getByText(/已把 2 页合在一起提交/))
      .toBeInTheDocument()
  })

  it('explains when there are not enough pages to combine', async () => {
    const screen = await show([page('p0', 0, 'done'), page('p1', 1, 'pending')])
    await expect
      .element(screen.getByText(/没有足够的待批改页面/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '合并批改 0 页' }))
      .toBeDisabled()
  })

  it('surfaces the server error', async () => {
    vi.spyOn(gradingApi, 'gradeJointly').mockRejectedValue(
      new Error('批次正在执行，请等待完成后再试')
    )
    const screen = await show([
      page('p1', 0, 'pending'),
      page('p2', 1, 'pending'),
    ])
    await userEvent.click(
      screen.getByRole('checkbox', { name: '第 1 页 p1.png' })
    )
    await userEvent.click(
      screen.getByRole('checkbox', { name: '第 2 页 p2.png' })
    )
    await userEvent.click(screen.getByRole('button', { name: '合并批改 2 页' }))
    await expect
      .element(screen.getByText('批次正在执行，请等待完成后再试'))
      .toBeInTheDocument()
  })
})
