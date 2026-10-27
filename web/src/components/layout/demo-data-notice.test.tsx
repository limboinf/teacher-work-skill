import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-react'
import { DemoDataNotice } from './demo-data-notice'

const location = vi.hoisted(() => ({ pathname: '/' }))
vi.mock('@tanstack/react-router', () => ({
  useLocation: ({ select }: { select: (value: typeof location) => string }) =>
    select(location),
}))

beforeEach(() => {
  location.pathname = '/'
})
describe('demo data notice', () => {
  it.each([
    '/',
    '/assignments',
    '/assignments/example',
    '/insights',
    '/students',
    '/classes',
    '/lessons',
    '/knowledge',
    '/attendance',
    '/integrations',
  ])('labels mock data at %s', async (pathname) => {
    location.pathname = pathname
    const screen = await render(<DemoDataNotice />)
    await expect
      .element(screen.getByRole('note'))
      .toHaveTextContent('不代表本校真实教学数据')
  })
  it.each(['/grading', '/grading/b1', '/admin', '/settings'])(
    'does not label real services or personal settings at %s',
    async (pathname) => {
      location.pathname = pathname
      const screen = await render(<DemoDataNotice />)
      await expect.element(screen.getByRole('note')).not.toBeInTheDocument()
    }
  )
})
