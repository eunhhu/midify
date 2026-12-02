/**
 * 사용자 식별: 로그인 세션 (관리자가 발급한 아이디·비밀번호로 로그인 → 토큰).
 *   웹: HttpOnly 쿠키 midify_session  /  맥 앱: 같은 쿠키를 직접 붙인다 (Authorization: Bearer 도 받음)
 * 서버는 127.0.0.1에만 바인딩하고 Cloudflare Tunnel로만 연다. 앞단 프록시 헤더는 믿지 않는다.
 *
 * 개발 모드에서만: 세션이 없으면 쿠키 midify_dev_user 로 사용자를 바꿔가며 테스트할 수 있다 (여러 친구 흉내).
 * 개발 쿠키는 관리자 권한을 주지 않는다 (관리자 여부는 DB의 is_admin만).
 */
import { Elysia } from 'elysia'
import { SESSION_COOKIE, userForToken } from './auth.ts'
import { env } from './env.ts'
import { ensureUser, type User } from './users.ts'

const DEV_COOKIE = 'midify_dev_user'
const SAFE = /^[\p{L}\p{N}@._+-]{1,64}$/u

export function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get('cookie') ?? ''
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return null
  }
}

export function sessionToken(request: Request): string | null {
  const auth = request.headers.get('authorization')
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim() || null
  return cookieValue(request, SESSION_COOKIE)
}

export async function userOf(request: Request): Promise<User | null> {
  const token = sessionToken(request)
  if (token) {
    const user = await userForToken(token)
    if (user) return user
  }
  if (!env.dev) return null
  const dev = cookieValue(request, DEV_COOKIE) ?? Bun.env.DEV_USER ?? 'local'
  return ensureUser(SAFE.test(dev) ? dev : 'local')
}

export const identity = new Elysia({ name: 'identity' }).resolve({ as: 'scoped' }, async ({ request }) => ({ user: await userOf(request) }))
