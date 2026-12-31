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

const showCapture = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Toaster />
      <CaptureUpload />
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
      school_name: '实验小学',
      must_change_password: false,
    },
    csrf_token: 'csrf',
  })
  vi.spyOn(gradingApi, 'getOptions').mockResolvedValue(mockOptions)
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
    // 有问题的照片照样留在待上传列表里
    await expect
      .element(screen.getByRole('button', { name: '上传并批改（2 张）' }))
      .toBeInTheDocument()
  })

  it('uploads every kept shot with the chosen subject and grade', async () => {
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
})
