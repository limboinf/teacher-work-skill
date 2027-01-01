import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { Toaster } from '@/components/ui/sonner'
import { type Paper, paperApi } from './answer-key-api'
import {
  FALLBACK_GRADES,
  FALLBACK_SUBJECTS,
  FALLBACK_TASK_TYPES,
  type BatchSummary,
  type GradingOptions,
  gradingApi,
} from './api'
import { Grading } from './index'
import { type RosterClass, rosterApi } from './roster-api'

const navigateMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  Link: ({
    to,
    search,
    children,
  }: {
    to: string
    search?: Record<string, string | undefined>
    children: React.ReactNode
  }) => {
    const query = search
      ? new URLSearchParams(
          Object.entries(search).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        ).toString()
      : ''
    return <a href={query ? `${to}?${query}` : to}>{children}</a>
  },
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
    'math:g8:general': {
      subject: 'math',
      subject_label: '数学',
      grade: 'g8',
      grade_label: '八年级',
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
      summary: '八年级数学：步骤批改 + 深度思考。',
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

const mockClasses: RosterClass[] = [
  {
    id: 'c1',
    name: '初二(1)班',
    grade: 'g8',
    subject: 'math',
    mode: 'name',
    mode_label: '实名',
    privacy_confirmed: true,
    created_at: '2026-09-01T08:00:00Z',
    student_count: 42,
    can_edit: true,
  },
  {
    id: 'c2',
    name: '初二(2)班',
    grade: 'g8',
    subject: null,
    mode: 'name',
    mode_label: '实名',
    privacy_confirmed: true,
    created_at: '2026-09-01T08:00:00Z',
    student_count: 40,
    can_edit: true,
  },
]

const mockPapers: Paper[] = [
  {
    paper_id: 'p1',
    name: '期中数学练习卷',
    edition: 'A卷',
    created_at: '2026-10-20T08:00:00Z',
    latest_version: 2,
    confirmed_versions: 1,
    batch_count: 1,
    latest_confirmed: {
      paper_version_id: 'pv-1',
      paper_id: 'p1',
      version_no: 2,
      state: 'confirmed',
      created_at: '2026-10-20T08:00:00Z',
      confirmed_at: '2026-10-20T09:00:00Z',
      template: {
        schema_version: 1,
        paper_id: 'p1',
        name: '期中数学练习卷',
        edition: 'A卷',
        state: 'confirmed',
        questions: [],
      },
    },
  },
  {
    paper_id: 'p-draft',
    name: '未确认草稿卷',
    edition: null,
    created_at: '2026-10-21T08:00:00Z',
    latest_version: 1,
    confirmed_versions: 0,
    batch_count: 0,
    latest_confirmed: null,
  },
]

const mockBatches: BatchSummary[] = [
  {
    id: 'b-class',
    title: '一元一次不等式练习',
    created_at: '2026-10-28T08:00:00Z',
    mode: 'step',
    subject: 'math',
    subject_label: '数学',
    grade: 'g8',
    grade_label: '八年级',
    task_type: 'general',
    task_type_label: '常规作业 / 试卷',
    engine: 'question_mark',
    owner_user_id: 'u1',
    owner_name: '王老师',
    can_edit: true,
    total: 38,
    done: 36,
    failed: 1,
    pending: 1,
    class_id: 'c1',
    class_name: '初二(1)班',
    submitted_count: 38,
    missing_count: 4,
    unreviewed_count: 5,
  },
  {
    id: 'b-unassigned',
    title: '口算练习',
    created_at: '2026-10-27T08:00:00Z',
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
    class_id: null,
    class_name: null,
    submitted_count: 0,
    missing_count: null,
    unreviewed_count: 0,
  },
]

const renderGrading = (props?: { initialClassId?: string }) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <Grading {...props} />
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
      school_name: '实验中学',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })
  vi.spyOn(gradingApi, 'getOptions').mockResolvedValue(mockOptions)
  vi.spyOn(gradingApi, 'listBatches').mockResolvedValue(mockBatches)
  vi.spyOn(rosterApi, 'listClasses').mockResolvedValue(mockClasses)
  vi.spyOn(paperApi, 'listPapers').mockResolvedValue(mockPapers)
})

describe('Grading class-centric creation and history', () => {
  it('inherits subject and grade from selected class, hides redundant pickers, and forwards classId to capture link', async () => {
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-c1' })

    const screen = await renderGrading({ initialClassId: 'c1' })

    await expect
      .element(screen.getByText('初二(1)班 · 八年级 · 数学'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('共 42 人')).toBeInTheDocument()

    // 选定有完整学科和年级的班级后，不展示小学到初三的学科/年级选择墙
    await expect
      .element(screen.getByRole('radiogroup', { name: '选择学科' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '年级 *' }))
      .not.toBeInTheDocument()

    // 引擎技术策略默认收在折叠区内，不直接暴露在主表单
    await expect
      .element(screen.getByText('试题批改引擎'))
      .not.toBeInTheDocument()

    // 手机拍照上传链接附带当前选中班级
    expect(screen.getByRole('link', { name: /手机拍照上传/ })).toHaveAttribute(
      'href',
      '/grading/capture?classId=c1'
    )

    const file = new File(['img'], 'hw1.png', { type: 'image/png' })
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    await userEvent.upload(input, file)

    await userEvent.click(
      screen.getByRole('button', { name: /开始批改 · 初二\(1\)班（1 张）/ })
    )

    await vi.waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          classId: 'c1',
          subject: 'math',
          grade: 'g8',
          taskType: 'general',
          stepCorrection: true,
        })
      )
    })
    expect(localStorage.getItem('grading-profile-pref:s1:u1')).toContain(
      '"classId":"c1"'
    )
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/grading/$batchId',
      params: { batchId: 'batch-c1' },
    })
  })

  it('keeps advanced settings collapsed by default and lets teachers toggle step correction or essay mode when expanded', async () => {
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-adv-1' })

    const screen = await renderGrading({ initialClassId: 'c1' })

    await expect
      .element(screen.getByText('初二(1)班 · 八年级 · 数学'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('switch', { name: /步骤批改/ }))
      .not.toBeInTheDocument()

    // 展开高级批改设置：数学班级禁作文批改，允许手动关步骤批改
    await userEvent.click(screen.getByRole('button', { name: /高级批改设置/ }))
    await expect
      .element(screen.getByRole('button', { name: '作文批改' }))
      .toBeDisabled()
    await expect
      .element(screen.getByText(/八年级数学：步骤批改 \+ 深度思考/))
      .toBeInTheDocument()

    const stepSwitch = screen.getByRole('switch', { name: /步骤批改/ })
    await expect.element(stepSwitch).toBeChecked()
    await userEvent.click(stepSwitch)
    await expect.element(stepSwitch).not.toBeChecked()

    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    await userEvent.upload(
      input,
      new File(['img'], 'hw2.png', { type: 'image/png' })
    )
    await userEvent.click(
      screen.getByRole('button', { name: /开始批改 · 初二\(1\)班/ })
    )

    await vi.waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          classId: 'c1',
          subject: 'math',
          grade: 'g8',
          taskType: 'general',
          stepCorrection: false,
        })
      )
    })
  })

  it('submits selected confirmed answer key template with createBatch and hides draft papers', async () => {
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-paper-1' })

    const screen = await renderGrading({ initialClassId: 'c1' })

    await userEvent.click(
      screen.getByRole('combobox', { name: '套用答案模板（可选）' })
    )
    await expect
      .element(screen.getByRole('option', { name: /未确认草稿卷/ }))
      .not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('option', { name: '期中数学练习卷 · A卷（v2）' })
    )

    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    await userEvent.upload(
      input,
      new File(['img'], 'paper1.png', { type: 'image/png' })
    )
    await userEvent.click(
      screen.getByRole('button', { name: /开始批改 · 初二\(1\)班/ })
    )

    await vi.waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          classId: 'c1',
          paperVersionId: 'pv-1',
        })
      )
    })
  })

  it('filters history batches by class tabs and displays submitted, missing, and unreviewed metrics', async () => {
    const listSpy = vi
      .spyOn(gradingApi, 'listBatches')
      .mockResolvedValue(mockBatches)

    const screen = await renderGrading()

    // 卡片展示班级名 + 实交/缺交/待复核/进行中/失败指标
    await expect.element(screen.getByText('实交 38/42')).toBeInTheDocument()
    await expect.element(screen.getByText('缺交 4')).toBeInTheDocument()
    await expect.element(screen.getByText('待复核 5')).toBeInTheDocument()
    await expect.element(screen.getByText('进行中 1')).toBeInTheDocument()
    await expect.element(screen.getByText('失败 1')).toBeInTheDocument()
    await expect.element(screen.getByText('2 张')).toBeInTheDocument()

    // 点击班级 Tab 按 classId 拉取
    await userEvent.click(screen.getByRole('tab', { name: '初二(1)班' }))
    await vi.waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({
        classId: 'c1',
        subject: undefined,
        grade: undefined,
      })
    })

    // 点击「未归班」Tab 传 classId='unassigned'
    await userEvent.click(screen.getByRole('tab', { name: '未归班' }))
    await vi.waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({
        classId: 'unassigned',
        subject: undefined,
        grade: undefined,
      })
    })

    // 切回「全部作业」后支持学科次级精筛
    await userEvent.click(screen.getByRole('tab', { name: '全部作业' }))
    await userEvent.click(screen.getByRole('combobox', { name: '按学科筛选' }))
    await userEvent.click(screen.getByRole('option', { name: '英语' }))
    await vi.waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({
        classId: undefined,
        subject: 'english',
        grade: undefined,
      })
    })
  })

  it('supports temporary grading without a class, shows create-class prompt when empty, and handles PDF + essay submission', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-essay-1' })

    const screen = await renderGrading()

    // 无班级时提示前往班级管理
    await expect
      .element(screen.getByRole('link', { name: '去班级管理建班' }))
      .toHaveAttribute('href', '/classes')

    // 未选班时手机拍照链接不带 classId
    expect(screen.getByRole('link', { name: /手机拍照上传/ })).toHaveAttribute(
      'href',
      '/grading/capture'
    )

    // 未选学科/年级时不可提交
    await expect
      .element(screen.getByRole('button', { name: '请先选择学科与年级' }))
      .toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: '语文' }))
    await userEvent.click(screen.getByRole('combobox', { name: '年级 *' }))
    await userEvent.click(screen.getByRole('option', { name: '五年级' }))

    // 展开高级设置切作文批改
    await userEvent.click(screen.getByRole('button', { name: /高级批改设置/ }))
    await userEvent.click(screen.getByRole('button', { name: '作文批改' }))
    await expect
      .element(screen.getByText(/五年级语文作文：切换作文批改引擎/))
      .toBeInTheDocument()

    // PDF 可上传，非法 txt 被拒绝并提醒
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    await userEvent.upload(input, [
      new File(['%PDF-1.4'], '作文.pdf', { type: 'application/pdf' }),
      new File(['x'], '说明.txt', { type: 'text/plain' }),
    ])
    await expect.element(screen.getByText('作文.pdf')).toBeInTheDocument()
    await expect
      .element(screen.getByText('只支持 JPG、PNG、BMP 图片或 PDF'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('说明.txt')).not.toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: /开始批改 · 五年级语文（1 张）/ })
    )

    await vi.waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          classId: undefined,
          subject: 'chinese',
          grade: 'g5',
          taskType: 'essay',
          stepCorrection: undefined,
        })
      )
    })
    expect(createSpy.mock.calls[0][0].files.map((f: File) => f.name)).toEqual([
      '作文.pdf',
    ])
  })

  it('shows only the missing selector when a selected class lacks subject', async () => {
    const screen = await renderGrading({ initialClassId: 'c2' })

    await expect
      .element(screen.getByText('初二(2)班 · 八年级'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('radiogroup', { name: '选择学科' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '年级 *' }))
      .not.toBeInTheDocument()
  })

  it('restores last selected class from localStorage and lets teachers switch class from dropdown', async () => {
    localStorage.setItem(
      'grading-profile-pref:s1:u1',
      JSON.stringify({ classId: 'c1', subject: 'math', grade: 'g8' })
    )

    const screen = await renderGrading()

    await expect
      .element(screen.getByText('初二(1)班 · 八年级 · 数学'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('radiogroup', { name: '选择学科' }))
      .not.toBeInTheDocument()

    // 切换为不归属班级（临时批改）后，恢复展示学科与年级选择器
    await userEvent.click(screen.getByRole('combobox', { name: '选择班级' }))
    await userEvent.click(
      screen.getByRole('option', { name: '不归属班级（临时批改）' })
    )
    await expect
      .element(screen.getByRole('radiogroup', { name: '选择学科' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '年级 *' }))
      .toBeInTheDocument()
  })
})
