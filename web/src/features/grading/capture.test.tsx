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
  type GradingOptions,
  gradingApi,
} from './api'
import { CaptureUpload } from './capture'
import { type RosterClass, type Student, rosterApi } from './roster-api'

const navigateMock = vi.fn()
const inspectMock = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}))

vi.mock('@/components/layout/page-layout', () => ({
  PageLayout: ({
    title,
    actions,
    children,
  }: {
    title: string
    actions?: React.ReactNode
    children: React.ReactNode
  }) => (
    <section>
      <h1>{title}</h1>
      {actions}
      {children}
    </section>
  ),
}))

vi.mock('./photo-quality', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./photo-quality')>()),
  inspectImageFile: (file: Blob) => inspectMock(file),
}))

const clean = {
  issues: [],
  metrics: {
    laplacian: 900,
    luma: 150,
    tilt: 0,
    paper: 0.6,
    paperLuma: 200,
    saturated: 0,
    ink: 60,
  },
}
const blurry = {
  issues: ['blur'],
  metrics: {
    laplacian: 10,
    luma: 150,
    tilt: 0,
    paper: 0.6,
    paperLuma: 200,
    saturated: 0,
    ink: 60,
  },
}

const mockOptions: GradingOptions = {
  subjects: FALLBACK_SUBJECTS,
  grades: FALLBACK_GRADES,
  task_types: FALLBACK_TASK_TYPES,
  profiles: {},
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
    created_at: '2026-09-01T00:00:00Z',
    student_count: 3,
    can_edit: true,
  },
  {
    id: 'c2',
    name: '初二(2)班',
    grade: 'g8',
    subject: null,
    mode: 'alias',
    mode_label: '化名',
    privacy_confirmed: false,
    created_at: '2026-09-01T00:00:00Z',
    student_count: 2,
    can_edit: true,
  },
]

const mockStudents: Student[] = [
  {
    id: 's1',
    class_id: 'c1',
    name: '张三',
    student_no: '01',
    alias: '',
    seat: '1',
    active: true,
    position: 0,
    display_name: '张三',
  },
  {
    id: 's2',
    class_id: 'c1',
    name: '李四',
    student_no: '02',
    alias: '',
    seat: '2',
    active: true,
    position: 1,
    display_name: '李四',
  },
  {
    id: 's3',
    class_id: 'c1',
    name: '王五',
    student_no: '03',
    alias: '',
    seat: '3',
    active: true,
    position: 2,
    display_name: '王五',
  },
  {
    id: 's4',
    class_id: 'c1',
    name: '赵六',
    student_no: '04',
    alias: '',
    seat: '4',
    active: false,
    position: 3,
    display_name: '赵六',
  },
]

const showCapture = (props?: { initialClassId?: string }) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <CaptureUpload {...props} />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.restoreAllMocks()
  navigateMock.mockReset()
  localStorage.clear()
  inspectMock.mockReset()
  inspectMock.mockResolvedValue(clean)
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
  vi.spyOn(rosterApi, 'listClasses').mockResolvedValue([])
  vi.spyOn(rosterApi, 'listStudents').mockResolvedValue([])
})

describe('CaptureUpload', () => {
  it('explains how to start and falls back to picking files when the camera is denied', async () => {
    const getUserMedia = vi.fn().mockRejectedValue(new Error('NotAllowedError'))
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    })
    const screen = await showCapture()

    await expect
      .element(screen.getByText('打开相机开始连拍（需 HTTPS 与相机权限）'))
      .toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '打开相机' }))

    await expect
      .element(screen.getByText('相机不可用，可以改用下方「选择照片 / PDF」'))
      .toBeInTheDocument()
    await expect.element(screen.getByText(/无法打开相机/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回作业批改' })).toHaveAttribute(
      'href',
      '/grading'
    )
  })

  it('adds picked photos and PDFs, rejecting other files', async () => {
    const screen = await showCapture()

    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['%PDF-1.4'], 'b.pdf', { type: 'application/pdf' }),
      new File(['c'], 'c.txt', { type: 'text/plain' }),
    ])

    await expect.element(screen.getByText('已拍 2 张')).toBeInTheDocument()
    await expect
      .element(screen.getByText('只支持 JPG、PNG、BMP 图片或 PDF'))
      .toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'a.png' })).toBeInTheDocument()
    await expect
      .element(screen.getByRole('img', { name: 'b.pdf' }))
      .not.toBeInTheDocument()
    await expect.element(screen.getByText('c.txt')).not.toBeInTheDocument()
    // PDF 不做照片质量检查
    expect(inspectMock).toHaveBeenCalledTimes(1)
    expect((inspectMock.mock.calls[0][0] as File).name).toBe('a.png')
  })

  it('marks photos with quality problems but still lets them upload', async () => {
    inspectMock.mockImplementation((file: Blob) =>
      Promise.resolve((file as File).name === 'blurry.png' ? blurry : clean)
    )
    const screen = await showCapture()

    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['a'], 'blurry.png', { type: 'image/png' }),
      new File(['b'], 'ok.png', { type: 'image/png' }),
    ])

    await expect.element(screen.getByText('模糊')).toBeInTheDocument()
    await expect.element(screen.getByText('1 张建议重拍')).toBeInTheDocument()
    await expect
      .element(screen.getByText(/1 张照片有质量问题，缩略图上已标出，建议重拍/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '上传并批改（2 张）' }))
      .toBeInTheDocument()
  })

  it('confirms retake or keep on camera capture when quality issues are interrupting', async () => {
    inspectMock.mockResolvedValue(blurry)
    const stream = new MediaStream()
    const getUserMedia = vi.fn().mockResolvedValue(stream)
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    })
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, 'play')
      .mockResolvedValue(undefined)
    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb) => {
        cb(new Blob(['img'], { type: 'image/jpeg' }))
      })

    const screen = await showCapture()
    await userEvent.click(screen.getByRole('button', { name: '打开相机' }))
    const video = screen.container.querySelector('video')!
    Object.defineProperty(video, 'videoWidth', {
      value: 800,
      configurable: true,
    })
    Object.defineProperty(video, 'videoHeight', {
      value: 1000,
      configurable: true,
    })

    // 第一次拍摄：模糊触发弹窗，选「重拍」丢弃
    await userEvent.click(screen.getByRole('button', { name: '拍照' }))
    await expect
      .element(screen.getByRole('alertdialog', { name: '照片质量提醒' }))
      .toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '重拍' }))
    await expect
      .element(screen.getByRole('alertdialog', { name: '照片质量提醒' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText(/已拍 \d+ 张/))
      .not.toBeInTheDocument()

    // 第二次拍摄：选「仍然保留」进入已拍列表
    await userEvent.click(screen.getByRole('button', { name: '拍照' }))
    await expect
      .element(screen.getByRole('alertdialog', { name: '照片质量提醒' }))
      .toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '仍然保留' }))
    await expect.element(screen.getByText('已拍 1 张')).toBeInTheDocument()
    await expect.element(screen.getByText('1 张建议重拍')).toBeInTheDocument()

    playSpy.mockRestore()
    toBlobSpy.mockRestore()
  })

  it('uploads every kept shot with the chosen subject and grade without class binding', async () => {
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-capture-1' })
    const screen = await showCapture()

    const upload = screen.getByRole('button', { name: /上传并批改/ })
    await expect.element(upload).toBeDisabled()
    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['%PDF-1.4'], 'b.pdf', { type: 'application/pdf' }),
    ])
    await userEvent.click(screen.getByRole('combobox', { name: '学科' }))
    await userEvent.click(screen.getByRole('option', { name: '数学' }))
    await userEvent.click(screen.getByRole('combobox', { name: '年级' }))
    await userEvent.click(screen.getByRole('option', { name: '一年级' }))
    await userEvent.type(screen.getByLabelText('作业名称（可选）'), '口算练习')

    await userEvent.click(
      screen.getByRole('button', { name: '上传并批改（2 张）' })
    )

    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0][0]).toMatchObject({
      title: '口算练习',
      subject: 'math',
      grade: 'g1',
      taskType: 'general',
    })
    expect(createSpy.mock.calls[0][0].classId).toBeUndefined()
    expect(createSpy.mock.calls[0][0].studentIds).toBeUndefined()
    expect(createSpy.mock.calls[0][0].files.map((f) => f.name)).toEqual([
      'a.png',
      'b.pdf',
    ])
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/grading/$batchId',
      params: { batchId: 'batch-capture-1' },
    })
    expect(localStorage.getItem('grading-profile-pref:s1:u1')).toContain(
      '"subject":"math"'
    )
  })

  it('auto-inherits subject and grade from initialClassId and prompts only for missing fields', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue(mockClasses)
    vi.spyOn(rosterApi, 'listStudents').mockResolvedValue(mockStudents)

    const screen = await showCapture({ initialClassId: 'c1' })

    // 自动继承八年级 · 数学，不强迫手选学科年级
    await expect
      .element(screen.getByText('学科与年级（自动继承自班级）'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('八年级 · 数学', { exact: true }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '学科' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '年级' }))
      .not.toBeInTheDocument()

    // 切到未设学科的班级 c2：年级继续继承，只提示补选学科
    await userEvent.click(screen.getByRole('combobox', { name: '选择班级' }))
    await userEvent.click(
      screen.getByRole('option', { name: '初二(2)班（2 人）' })
    )
    await expect
      .element(screen.getByText(/班级未完善学科，请在右侧补选/))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '学科' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('combobox', { name: '年级' }))
      .not.toBeInTheDocument()
  })

  it('binds multi-page shots along roster, skips missing students, copies missing list, and submits classId + studentIds', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue(mockClasses)
    vi.spyOn(rosterApi, 'listStudents').mockResolvedValue(mockStudents)
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-roster-1' })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const screen = await showCapture({ initialClassId: 'c1' })

    // 初始落在第一位活跃学生（不活跃学生赵六自动过滤，共 3 位）
    await expect
      .element(screen.getByText('第 1 / 3 位 · 01 张三（本生已拍 0 页）'))
      .toBeInTheDocument()

    // 默认关闭「自动跳下一位」，给张三连拍 2 页（双面作业）
    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['z1'], 'z1.png', { type: 'image/png' }),
    ])
    await expect
      .element(screen.getByText('第 1 / 3 位 · 01 张三（本生已拍 1 页）'))
      .toBeInTheDocument()

    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['z2'], 'z2.png', { type: 'image/png' }),
    ])
    await expect
      .element(screen.getByText('第 1 / 3 位 · 01 张三（本生已拍 2 页）'))
      .toBeInTheDocument()

    // 切到下一位（李四），点击「跳过（标缺交）」直接跳到王五
    await userEvent.click(screen.getByRole('button', { name: '下一位' }))
    await expect
      .element(screen.getByText('第 2 / 3 位 · 02 李四（本生已拍 0 页）'))
      .toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: '跳过（标缺交）' })
    )
    await expect
      .element(screen.getByText('第 3 / 3 位 · 03 王五（本生已拍 0 页）'))
      .toBeInTheDocument()

    // 给王五拍 1 页
    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['w1'], 'w1.png', { type: 'image/png' }),
    ])
    await expect
      .element(screen.getByText('第 3 / 3 位 · 03 王五（本生已拍 1 页）'))
      .toBeInTheDocument()

    // 收集汇总与一键复制缺交名单
    await expect
      .element(screen.getByText('已拍 2 人 / 缺交 1 人'))
      .toBeInTheDocument()
    await expect.element(screen.getByText('缺交（1 人）：')).toBeInTheDocument()

    await userEvent.click(
      screen.getByRole('button', { name: '一键复制缺交名单' })
    )
    expect(writeText).toHaveBeenCalledWith('初二(1)班 缺交（1人）：李四')
    await expect
      .element(screen.getByText('已复制缺交名单（1 人）'))
      .toBeInTheDocument()

    // 切换学生弹窗搜索并跳回张三
    await userEvent.click(screen.getByRole('button', { name: '切换学生' }))
    await userEvent.type(screen.getByLabelText('搜索学生'), '01')
    await expect
      .element(screen.getByRole('button', { name: /01 张三/ }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: /02 李四/ }))
      .not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /01 张三/ }))
    await expect
      .element(screen.getByText('第 1 / 3 位 · 01 张三（本生已拍 2 页）'))
      .toBeInTheDocument()

    // 提交上传：携带 classId 和与 files 一一对齐的 studentIds
    await userEvent.click(
      screen.getByRole('button', { name: '上传并批改（3 张）' })
    )
    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0][0]).toMatchObject({
      subject: 'math',
      grade: 'g8',
      taskType: 'general',
      classId: 'c1',
      studentIds: ['s1', 's1', 's3'],
    })
    expect(createSpy.mock.calls[0][0].files.map((f) => f.name)).toEqual([
      'z1.png',
      'z2.png',
      'w1.png',
    ])
  })

  it('auto-advances when toggled on and supports rebinding a single shot', async () => {
    vi.spyOn(rosterApi, 'listClasses').mockResolvedValue(mockClasses)
    vi.spyOn(rosterApi, 'listStudents').mockResolvedValue(mockStudents)
    const createSpy = vi
      .spyOn(gradingApi, 'createBatch')
      .mockResolvedValue({ id: 'batch-auto-1' })

    const screen = await showCapture({ initialClassId: 'c1' })
    await expect
      .element(screen.getByText('第 1 / 3 位 · 01 张三（本生已拍 0 页）'))
      .toBeInTheDocument()

    // 打开「自动跳下一位」
    await userEvent.click(screen.getByRole('switch', { name: '自动跳下一位' }))
    await userEvent.upload(screen.getByLabelText('选择照片', { exact: true }), [
      new File(['p1'], 'p1.png', { type: 'image/png' }),
    ])
    // 拍完 1 页自动跳到李四
    await expect
      .element(screen.getByText('第 2 / 3 位 · 02 李四（本生已拍 0 页）'))
      .toBeInTheDocument()

    // 单张改绑：把 p1.png 从张三改绑到王五
    await userEvent.click(
      screen.getByRole('combobox', { name: '归属学生：p1.png' })
    )
    await userEvent.click(screen.getByRole('option', { name: '03 王五' }))

    await userEvent.click(
      screen.getByRole('button', { name: '上传并批改（1 张）' })
    )
    await vi.waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0][0]).toMatchObject({
      classId: 'c1',
      studentIds: ['s3'],
    })
  })
})
