import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { userEvent } from 'vitest/browser'
import { AccountForm } from './forms'

const school = { id: 'school-1', name: '第一学校', status: 'active' as const }
const onSecret = vi.fn()
const act = vi.fn(async (action: () => Promise<unknown>) => {
  await action()
})
const renderForm = () =>
  render(
    <AccountForm
      busy={false}
      act={act}
      schools={[school]}
      schoolsLoading={false}
      onSecret={onSecret}
    />
  )

describe('administrator account creation', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('requires an email and sends it through the existing username API field', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'user-1',
          username: 'teacher@example.com',
          initial_password: 'initial-password',
        })
      )
    )
    const screen = await renderForm()
    const email = screen.getByLabelText('邮箱地址')
    await expect.element(email).toHaveAttribute('type', 'email')
    await expect.element(email).toHaveAttribute('required')
    await expect.element(email).toHaveAttribute('maxlength', '254')
    await userEvent.fill(screen.getByLabelText('姓名'), '李老师')
    await userEvent.fill(email, 'teacher@example.com')
    await userEvent.selectOptions(screen.getByLabelText('学校'), 'school-1')
    await userEvent.click(
      screen.getByRole('button', { name: '开通账号并生成初始密码' })
    )

    await vi.waitFor(() => expect(onSecret).toHaveBeenCalledOnce())
    expect(fetcher).toHaveBeenCalledWith(
      '/api/admin/users',
      expect.objectContaining({
        body: JSON.stringify({
          username: 'teacher@example.com',
          display_name: '李老师',
          school_id: 'school-1',
          role: 'teacher',
        }),
      })
    )
    expect(onSecret).toHaveBeenCalledWith({
      username: 'teacher@example.com',
      password: 'initial-password',
    })
  })

  it('blocks malformed email addresses before submitting', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
    const screen = await renderForm()
    await userEvent.fill(screen.getByLabelText('姓名'), '李老师')
    await userEvent.fill(screen.getByLabelText('邮箱地址'), 'not-an-email')
    await userEvent.selectOptions(screen.getByLabelText('学校'), 'school-1')
    await userEvent.click(
      screen.getByRole('button', { name: '开通账号并生成初始密码' })
    )

    expect(act).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
