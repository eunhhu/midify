import { asc } from 'drizzle-orm'
import { Elysia, t } from 'elysia'
import { checkLogin, createSession, LoginBlockedError, SESSION_MAX_AGE, setPassword } from '../auth.ts'
import { db } from '../db/client.ts'
import { users } from '../db/schema.ts'
import { CHART_COUNTRIES } from '../discover/charts.ts'
import { env } from '../env.ts'
import { identity } from '../identity.ts'
import { publicUser, updateUser } from '../users.ts'
import { sessionCookie } from './auth.ts'
import { clientIp, denyAnonymous } from './common.ts'

export const meRoutes = new Elysia({ prefix: '/api' }).use(identity).onBeforeHandle(denyAnonymous)
  .get('/me', ({ user }) => ({ ...publicUser(user!), dev: env.dev }))
  .patch('/me', async ({ user, body }) => publicUser(await updateUser(user!, body)), {
    body: t.Object({
      name: t.Optional(t.String({ minLength: 1, maxLength: 40 })),
      settings: t.Optional(
        t.Object({
          autoplay: t.Optional(t.Boolean()),
          chartCountry: t.Optional(t.Union(CHART_COUNTRIES.map((c) => t.Literal(c)))),
          repeat: t.Optional(t.Union([t.Literal('off'), t.Literal('all'), t.Literal('one')])),
          youtube: t.Optional(t.Boolean()),
        }),
      ),
    }),
  })
  /**
   * 내 비밀번호 바꾸기. 지금 비밀번호를 확인한다 (틀린 횟수는 로그인과 같이 센다).
   * 바꾸면 다른 기기는 모두 로그아웃, 이 기기는 새 세션으로 이어간다 (웹은 쿠키, 맥 앱은 token을 새로 저장)
   */
  .post(
    '/me/password',
    async ({ user, body, request, set, status }) => {
      if (body.next === body.current) return status(400, { error: 'same_password', message: '지금과 다른 비밀번호를 정해 주세요' })
      let ok
      try {
        ok = await checkLogin(user!.identity, body.current, clientIp(request))
      } catch (e) {
        if (!(e instanceof LoginBlockedError)) throw e
        set.headers['retry-after'] = String(e.retryAfterSec)
        return status(429, { error: 'rate_limited', message: e.message, retryAfterSec: e.retryAfterSec })
      }
      // 401은 클라이언트가 '로그인 풀림'으로 받아 새로 고치므로 403
      if (ok?.id !== user!.id) return status(403, { error: 'bad_password', message: '지금 비밀번호가 맞지 않아요' })
      await setPassword(user!, body.next)
      const token = await createSession(user!.id, body.client ?? request.headers.get('user-agent'))
      set.headers['set-cookie'] = sessionCookie(request, token, SESSION_MAX_AGE)
      return { token }
    },
    {
      body: t.Object({
        current: t.String({ minLength: 1, maxLength: 200 }),
        next: t.String({ minLength: 8, maxLength: 200 }),
        client: t.Optional(t.String({ maxLength: 200 })),
      }),
    },
  )
  // ---- 개발용: 사용자 전환(쿠키) 목록
  .get('/dev/users', async ({ status }) => {
    if (!env.dev) return status(404, 'not found')
    return (await db.select().from(users).orderBy(asc(users.id))).map(publicUser)
  })
