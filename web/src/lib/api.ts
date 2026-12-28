import { useAuthStore, type AuthSession } from '@/stores/auth-store'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

function extractErrorMessage(body: unknown, status: number): string {
  const detail = (body as { detail?: unknown } | null)?.detail
  if (typeof detail === 'string' && detail.trim()) return detail
  if (Array.isArray(detail)) {
    const first = detail.find(
      (item): item is { msg: string } =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { msg?: unknown }).msg === 'string'
    )
    if (first) return first.msg.replace(/^Value error,\s*/i, '')
  }
  return `请求失败（${status}）`
}

export async function request<T>(
  url: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers)
  const method = (init.method ?? 'GET').toUpperCase()
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = useAuthStore.getState().auth.csrfToken
    if (csrf) headers.set('X-CSRF-Token', csrf)
  }
  const response = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    if (response.status === 401 && url !== '/api/auth/login') {
      useAuthStore.getState().auth.reset()
      window.dispatchEvent(new Event('auth-expired'))
    }
    throw new ApiError(
      extractErrorMessage(body, response.status),
      response.status
    )
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const authApi = {
  me: () => request<AuthSession>('/api/auth/me'),
  login: (username: string, password: string) =>
    request<AuthSession>(
      '/api/auth/login',
      json('POST', { username, password })
    ),
  changePassword: (current_password: string, new_password: string) =>
    request<AuthSession>(
      '/api/auth/change-password',
      json('POST', { current_password, new_password })
    ),
  updateProfile: (display_name: string) =>
    request<{ user: AuthSession['user'] }>(
      '/api/auth/me',
      json('PUT', { display_name })
    ),
  logout: () => request<void>('/api/auth/logout', { method: 'POST' }),
}
