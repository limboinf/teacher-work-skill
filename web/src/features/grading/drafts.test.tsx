import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  FALLBACK_TASK_TYPES,
  gradingApi,
} from './api'
import { DraftDialog } from './drafts'
import { teachingApi, type Draft } from './teaching-api'

const draft: Draft = {
  title: '第三单元测试·班级通报',
  style: 'brief',
  text: '各位家长好，第三单元测试已批改完成。\n整体得分率约 75%。',
  polished: false,
  material_id: 'm1',
  weak_points: ['一元一次方程'],
}

const show = async (kind: 'notice' | 'lessonPlan' | 'message') => {
  const screen = await render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <DraftDialog
        kind={kind}
        batchId='b1'
        studentId='s1'
        trigger={<Button>打开</Button>}
      />
    </QueryClientProvider>
  )
  await userEvent.click(screen.getByRole('button', { name: '打开' }))
  return screen
}

describe('DraftDialog', () => {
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
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
    vi.spyOn(gradingApi, 'getOptions').mockResolvedValue({
      subjects: FALLBACK_SUBJECTS,
      grades: FALLBACK_GRADES,
      task_types: FALLBACK_TASK_TYPES,
      profiles: {},
      draft_styles: { brief: '简短', formal: '正式', warm: '温和' },
      llm_available: false,
    } as Awaited<ReturnType<typeof gradingApi.getOptions>>)
  })

  it('generates a class notice, lets the teacher edit, copy and save it', async () => {
    const notice = vi.spyOn(teachingApi, 'notice').mockResolvedValue(draft)
    const update = vi
      .spyOn(teachingApi, 'updateMaterial')
      .mockResolvedValue({ ...draft, body: draft.text } as never)
    const screen = await show('notice')
    await expect
      .element(screen.getByText(/只生成草稿，由你复制后自行发送/))
      .toBeInTheDocument()
    // 默认不点名未交学生；没配置 LLM 就不显示润色选项
    await expect
      .element(screen.getByRole('checkbox', { name: /点名未交学生/ }))
      .not.toBeChecked()
    await expect
      .element(screen.getByText(/LLM 润色措辞/))
      .not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('combobox', { name: '草稿风格' }))
    await userEvent.click(screen.getByRole('option', { name: '正式' }))
    await userEvent.click(screen.getByRole('button', { name: '生成通报' }))
    await vi.waitFor(() =>
      expect(notice).toHaveBeenCalledWith('b1', {
        style: 'formal',
        include_praise: true,
        include_missing_names: false,
        polish: false,
        duration: 40,
      })
    )
    await expect.element(screen.getByText('一元一次方程')).toBeInTheDocument()
    const area = screen.getByRole('textbox', { name: '草稿内容' })
    await expect.element(area).toHaveValue(draft.text)
    await expect
      .element(screen.getByRole('button', { name: '保存修改' }))
      .toBeDisabled()

    await userEvent.fill(area, `${draft.text}谢谢！`)
    await userEvent.click(screen.getByRole('button', { name: '保存修改' }))
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith('m1', {
        body: `${draft.text}谢谢！`,
      })
    )
    await expect.element(screen.getByText(/修改已保存/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '复制' }))
    await vi.waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        `${draft.text}谢谢！`
      )
    )
    await expect.element(screen.getByText(/已复制/)).toBeInTheDocument()
  })

  it('sends the lesson duration and shows matched knowledge points', async () => {
    const plan = vi.spyOn(teachingApi, 'lessonPlan').mockResolvedValue({
      ...draft,
      title: '第三单元测试·讲评课教案',
      knowledge_points: ['一元一次方程'],
      tree: { 一元一次方程: { id: 'n1', path: '方程与不等式 / 一元一次方程' } },
    })
    const screen = await show('lessonPlan')
    await userEvent.fill(
      screen.getByRole('spinbutton', { name: '课时长度（分钟）' }),
      '20'
    )
    await userEvent.click(screen.getByRole('button', { name: '生成教案' }))
    await vi.waitFor(() =>
      expect(plan).toHaveBeenCalledWith('b1', { duration: 20, polish: false })
    )
    await expect
      .element(screen.getByText('一元一次方程'))
      .toHaveAttribute('title', '方程与不等式 / 一元一次方程')
  })

  it('surfaces the server error instead of pretending', async () => {
    vi.spyOn(teachingApi, 'studentMessage').mockRejectedValue(
      new Error(
        '未配置 LLM（需要 LLM_API_KEY、LLM_BASE_URL、LLM_MODEL），无法润色；可直接复制当前草稿'
      )
    )
    const screen = await show('message')
    await userEvent.click(screen.getByRole('button', { name: '生成沟通草稿' }))
    await expect.element(screen.getByText(/未配置 LLM/)).toBeInTheDocument()
  })
})
