/**
 * QR로 PC 로그인 (qrLogin.ts).
 * 로그인 안 한 PC가 부르는 곳(만들기·기다리기)은 authRoutes 쪽 qrPublicRoutes, 휴대폰이 부르는 곳(보기·승인·거절)은
 * 로그인해야 하는 qrRoutes. 기다리기는 401을 주지 않는다 (맥 앱이 401을 '로그아웃됨'으로 읽는다): 늘 200 + status
 */
import { Elysia, t } from 'elysia'
import { SESSION_MAX_AGE } from '../auth.ts'
import { identity } from '../identity.ts'
import { approveQr, denyQr, peekQr, pollQr, QrBusyError, QrTooManyError, startQr } from '../qrLogin.ts'
import { publicUser } from '../users.ts'
import { sessionCookie } from './auth.ts'
import { clientIp, denyAnonymous } from './common.ts'

const Code = t.String({ minLength: 4, maxLength: 20 })

export const qrPublicRoutes = new Elysia({ prefix: '/api/auth' })
  .post('/qr', ({ request, set, status }) => {
    try {
      return startQr(clientIp(request), request.headers.get('user-agent'))
    } catch (e) {
      if (!(e instanceof QrBusyError)) throw e
      set.headers['retry-after'] = '60'
      return status(429, { error: 'rate_limited', message: e.message, retryAfterSec: 60 })
    }
  })
  .post(
    '/qr/poll',
    async ({ body, request, set }) => {
      const r = await pollQr(body.secret, body.client ?? request.headers.get('user-agent'))
      if (r.status !== 'approved') return { status: r.status }
      set.headers['set-cookie'] = sessionCookie(request, r.token, SESSION_MAX_AGE)
      // 맥 앱은 토큰을 직접 보관한다 (웹은 쿠키만 쓴다)
      return { status: r.status, token: r.token, user: publicUser(r.user) }
    },
    // secret은 주소가 아니라 본문으로 (서버·프록시 기록에 남지 않게)
    { body: t.Object({ secret: t.String({ minLength: 20, maxLength: 100 }), client: t.Optional(t.String({ maxLength: 200 })) }) },
  )

const tooMany = (e: unknown, set: { headers: Record<string, string | number> }) => {
  if (!(e instanceof QrTooManyError)) throw e
  set.headers['retry-after'] = String(e.retryAfterSec)
  return { error: 'rate_limited' as const, message: e.message, retryAfterSec: e.retryAfterSec }
}

export const qrRoutes = new Elysia({ prefix: '/api' })
  .use(identity)
  .onBeforeHandle(denyAnonymous)
  .get(
    '/qr/:code',
    ({ user, params, set, status }) => {
      try {
        return peekQr(user!, params.code) ?? status(404, 'not found')
      } catch (e) {
        return status(429, tooMany(e, set))
      }
    },
    { params: t.Object({ code: Code }) },
  )
  .post(
    '/qr/:code/approve',
    ({ user, params, set, status }) => {
      try {
        return approveQr(user!, params.code) ? { ok: true } : status(404, 'not found')
      } catch (e) {
        return status(429, tooMany(e, set))
      }
    },
    { params: t.Object({ code: Code }) },
  )
  .post(
    '/qr/:code/deny',
    ({ user, params, set, status }) => {
      try {
        return denyQr(user!, params.code) ? { ok: true } : status(404, 'not found')
      } catch (e) {
        return status(429, tooMany(e, set))
      }
    },
    { params: t.Object({ code: Code }) },
  )
