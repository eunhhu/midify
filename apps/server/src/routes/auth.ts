/** 로그인·로그아웃. 로그인 안 한 상태에서 부르는 유일한 API */
import { Elysia, t } from 'elysia'
import { checkLogin, consumeLoginLink, createSession, deleteSession, LoginBlockedError, SESSION_COOKIE, SESSION_MAX_AGE } from '../auth.ts'
import { sessionToken } from '../identity.ts'
import { publicUser } from '../users.ts'
import { clientIp } from './common.ts'

/** https로 들어온 요청(터널)이면 Secure. 127.0.0.1에 http로 붙는 개발·점검 때도 쿠키가 동작하게 */
const isHttps = (request: Request) => request.headers.get('x-forwarded-proto') === 'https' || request.url.startsWith('https:')

export const sessionCookie = (request: Request, value: string, maxAge: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(request) ? '; Secure' : ''}`

export const authRoutes = new Elysia({ prefix: '/api/auth' })
  .post(
    '/login',
    async ({ body, request, set, status }) => {
      let user
      try {
        user = await checkLogin(body.username, body.password, clientIp(request))
      } catch (e) {
        if (!(e instanceof LoginBlockedError)) throw e
        set.headers['retry-after'] = String(e.retryAfterSec)
        return status(429, { error: 'rate_limited', message: e.message, retryAfterSec: e.retryAfterSec })
      }
      if (!user) return status(401, { error: 'bad_credentials', message: '아이디나 비밀번호가 맞지 않아요' })
      const token = await createSession(user.id, body.client ?? request.headers.get('user-agent'))
      set.headers['set-cookie'] = sessionCookie(request, token, SESSION_MAX_AGE)
      // 맥 앱은 토큰을 직접 보관한다 (웹은 쿠키만 쓰고 이 값은 버림)
      return { token, user: publicUser(user) }
    },
    {
      body: t.Object({
        username: t.String({ minLength: 1, maxLength: 64 }),
        password: t.String({ minLength: 1, maxLength: 200 }),
        client: t.Optional(t.String({ maxLength: 200 })),
      }),
    },
  )
  .post(
    '/link',
    async ({ body, request, set, status }) => {
      let user
      try {
        user = await consumeLoginLink(body.token, clientIp(request))
      } catch (e) {
        if (!(e instanceof LoginBlockedError)) throw e
        set.headers['retry-after'] = String(e.retryAfterSec)
        return status(429, { error: 'rate_limited', message: e.message, retryAfterSec: e.retryAfterSec })
      }
      if (!user) return status(401, { error: 'bad_link', message: '로그인 링크가 만료됐거나 이미 쓰였어요. 받은 아이디·비밀번호로 들어와 주세요' })
      const token = await createSession(user.id, body.client ?? request.headers.get('user-agent'))
      set.headers['set-cookie'] = sessionCookie(request, token, SESSION_MAX_AGE)
      return { token, user: publicUser(user) }
    },
    {
      // 관리자가 보낸 링크(#login=토큰)를 누르면 웹이 부른다. 토큰은 1회용 (auth.ts createLoginLink)
      body: t.Object({ token: t.String({ minLength: 1, maxLength: 200 }), client: t.Optional(t.String({ maxLength: 200 })) }),
    },
  )
  .post('/logout', async ({ request, set }) => {
    const token = sessionToken(request)
    if (token) await deleteSession(token)
    set.headers['set-cookie'] = sessionCookie(request, '', 0)
    return { ok: true }
  })
