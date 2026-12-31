import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  FALLBACK_TASK_TYPES,
  type BatchSummary,
  type GradingOptions,
  gradingApi,
} from './api'
import { Grading } from './index'

const navigateMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}))

vi.mock('@/components/layout/page-layout', () => ({
  PageLayout: ({
    title,
    children,
  }: {
    title: string
    children: React.ReactNode
  }) => (
    <section>
      <h1>{title}</h1>
      {children}
    </section>
  ),
}))

const mockOptions: GradingOptions = {
  subjects: FALLBACK_SUBJECTS,
  grades: FALLBACK_GRADES,
  task_types: FALLBACK_TASK_TYPES,
  profiles: {
    'math:g1:general': {
      subject: 'math',
      subject_label: '数学',
      grade: 'g1',
      grade_label: '一年级',
      stage: 'primary_low',
      stage_label: '小学低年级',
      task_type: 'general',
      task_type_label: '常规作业 / 试卷',
      engine: 'question_mark',
      step_correction: false,
      default_step_correction: false,
      enable_deep_think: false,
      use_coord_assist: true,
      enable_image_crop: false,
      knowledge_points: true,
      true_answer: true,
      structure_and_content: false,
      summary: '一年级数学：快速算式模式（默认关步骤拆解，开启坐标精调）。',
      rules: ['坐标精调'],
    },
    'math:g7:general': {
      subject: 'math',
      subject_label: '数学',
      grade: 'g7',
      grade_label: '七年级',
      stage: 'middle',
      stage_label: '初中',
      task_type: 'general',
      task_type_label: '常规作业 / 试卷',
      engine: 'question_mark',
      step_correction: true,
      default_step_correction: true,
      enable_deep_think: true,
      use_coord_assist: false,
      enable_image_crop: false,
      knowledge_points: true,
      true_answer: true,
      structure_and_content: false,
      summary: '七年级数学：步骤批改 + 深度思考。',
      rules: ['深度思考'],
    },
    'chinese:g5:essay': {
      subject: 'chinese',
      subject_label: '语文',
      grade: 'g5',
      grade_label: '五年级',
      stage: 'primary_high',
      stage_label: '小学高年级',
      task_type: 'essay',
      task_type_label: '作文批改',
      engine: 'essay_mark',
      step_correction: false,
      default_step_correction: false,
      enable_deep_think: false,
      use_coord_assist: false,
      enable_image_crop: false,
      knowledge_points: false,
      true_answer: false,
      structure_and_content: true,
      summary: '五年级语文作文：切换作文批改引擎。',
      rules: ['作文引擎'],
    },
  },
}

const mockBatches: BatchSummary[] = [
  {
    id: 'b-math',
    title: '口算练习',
    created_at: '2026-10-28T08:00:00Z',
    mode: 'standard',
    subject: 'math',
    subject_label: '数学',
    grade: 'g1',
    grade_label: '一年级',
    task_type: 'general',
    task_type_label: '常规作业 / 试卷',
    engine: 'question_mark',
    owner_user_id: 'u1',
    owner_name: '王老师',
    can_edit: true,
    total: 2,
    done: 2,
    failed: 0,
    pending: 0,
  },
]

const renderGrading = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <Grading />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  navigateMock.mockReset()
  localStorage.clear()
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
  vi.spyOn(gradingApi, 'getOptions').mockResolvedValue(mockOptions)
  vi.spyOn(gradingApi, 'listBatches').mockResolvedValue(mockBatches)
})

describe('Grading subject and grade targeting', () => {
  it('requires subject and grade before submission and disables essay for math', async () => {
    const screen = await renderGrading()

    await expect
      .element(screen.getByRole('button', { name: '请先选择学科与年级' }))
      .toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: '数学' }))
    await expect
      .element(screen.getByRole('button', { name: '作文批改' }))
      .toBeDisabled()

    // 历史卡片显示学科与年级徽章
    await expect.element(screen.getByText('一年级 · 数学')).toBeInTheDocument()
  })

  it('submits Chinese essay with selected subject, grade, and taskType and remembers preference', async () => {
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-essay-1' })

    const screen = await renderGrading()

    await userEvent.click(screen.getByRole('button', { name: '语文' }))
    await userEvent.click(screen.getByRole('combobox', { name: '年级 *' }))
    await userEvent.click(screen.getByRole('option', { name: '五年级' }))
    await userEvent.click(screen.getByRole('button', { name: '作文批改' }))

    await expect
      .element(screen.getByText(/五年级语文作文：切换作文批改引擎/))
      .toBeInTheDocument()

    const file = new File(['fake'], 'essay.png', { type: 'image/png' })
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    await userEvent.upload(input, file)
    await expect.element(screen.getByText('essay.png')).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: /开始批改 · 五年级语文/ })
    )

    await vi.waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'chinese',
          grade: 'g5',
          taskType: 'essay',
          stepCorrection: undefined,
        })
      )
    })
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/grading/$batchId',
      params: { batchId: 'batch-essay-1' },
    })
    expect(localStorage.getItem('grading-profile-pref:s1:u1')).toContain(
      '"subject":"chinese"'
    )
  })

  it('accepts PDF uploads and links to the mobile capture page', async () => {
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-pdf-1' })
    const screen = await renderGrading()

    expect(screen.getByRole('link', { name: /手机拍照上传/ })).toHaveAttribute(
      'href',
      '/grading/capture'
    )

    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    await userEvent.upload(input, [
      new File(['%PDF-1.4'], '作业.pdf', { type: 'application/pdf' }),
      new File(['x'], '说明.txt', { type: 'text/plain' }),
    ])
    await expect.element(screen.getByText('作业.pdf')).toBeInTheDocument()
    await expect
      .element(screen.getByText('只支持 JPG、PNG、BMP 图片或 PDF'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('说明.txt')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '数学' }))
    await userEvent.click(screen.getByRole('combobox', { name: '年级 *' }))
    await userEvent.click(screen.getByRole('option', { name: '一年级' }))
    await userEvent.click(
      screen.getByRole('button', { name: /开始批改 · 一年级数学/ })
    )

    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0][0].files.map((f: File) => f.name)).toEqual([
      '作业.pdf',
    ])
  })

  it('filters history batches by subject and grade', async () => {
    const listSpy = vi
      .spyOn(gradingApi, 'listBatches')
      .mockResolvedValue(mockBatches)

    const screen = await renderGrading()

    await userEvent.click(screen.getByRole('combobox', { name: '按学科筛选' }))
    await userEvent.click(screen.getByRole('option', { name: '英语' }))

    await vi.waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({
        subject: 'english',
        grade: undefined,
      })
    })
  })
})
