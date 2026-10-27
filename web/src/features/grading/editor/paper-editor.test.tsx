import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { useAuthStore } from '@/stores/auth-store'
import { gradingApi, type PageResult } from '../api'
import { PaperEditor } from './paper-editor'

const result: PageResult = {
  page_id: 'page1',
  name: '其他老师作业',
  revision: 1,
  status: 'done',
  stats: {},
  pages: [
    {
      image_name: 'test.png',
      width: 300,
      height: 400,
      questions: [
        {
          index: '1',
          type: '填空',
          title: '1 + 1',
          knowledge_points: [],
          answers: [
            {
              handwriting: '2',
              is_correct: true,
              right_answer: '2',
              analysis: '正确解析',
              box: [],
            },
          ],
        },
      ],
    },
  ],
}

// 不模拟编辑会话逻辑；仅隔离 Konva 画布渲染，验证只读参数与保存边界。
vi.mock('./paper-stage', () => ({
  PaperStage: ({ readOnly }: { readOnly?: boolean }) => (
    <div data-testid='paper-stage'>{readOnly ? '只读画布' : '可编辑画布'}</div>
  ),
}))

describe('read-only school grading detail', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    useAuthStore.getState().auth.setSession({
      user: {
        id: 'admin1',
        username: 'admin',
        display_name: '学校管理员',
        role: 'school_admin',
        school_id: 's1',
        school_name: '学校',
        must_change_password: false,
      },
      csrf_token: 'csrf',
    })
    vi.spyOn(gradingApi, 'getResult').mockResolvedValue(result)
  })

  it('shows saved verdicts, ignores drafts and removes review/save controls and shortcuts', async () => {
    const save = vi.spyOn(gradingApi, 'saveCanvas')
    const draftKey = 'grading-draft:s1:admin1:page1:1'
    const draft = JSON.stringify({
      items: [],
      verdicts: { '0-0': false },
      marks: {},
    })
    localStorage.setItem(draftKey, draft)
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor pageId='page1' readOnly />
      </QueryClientProvider>
    )
    await expect.element(screen.getByText('只读画布')).toBeInTheDocument()
    await expect.element(screen.getByText('最终判定：对')).toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '已保存' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '撤销', exact: true }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: '对', exact: true }))
      .not.toBeInTheDocument()
    await userEvent.keyboard('{Control>}s{/Control}')
    await userEvent.keyboard('2{Delete}')
    expect(save).not.toHaveBeenCalled()
    expect(localStorage.getItem(draftKey)).toBe(draft)
    await expect.element(screen.getByText('最终判定：对')).toBeInTheDocument()
  })
  it('keeps review and saving available for an editable result', async () => {
    const save = vi
      .spyOn(gradingApi, 'saveCanvas')
      .mockResolvedValue({ revision: 2 })
    const screen = await render(
      <QueryClientProvider client={new QueryClient()}>
        <PaperEditor pageId='page1' />
      </QueryClientProvider>
    )
    await expect.element(screen.getByText('可编辑画布')).toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: '错', exact: true })
    )
    await userEvent.click(screen.getByRole('button', { name: '保存批改' }))
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        'page1',
        expect.objectContaining({
          expected_revision: 1,
          verdicts: [{ question_index: 0, answer_index: 0, is_correct: false }],
        })
      )
    )
  })
})
