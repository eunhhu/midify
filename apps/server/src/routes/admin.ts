/**
 * 관리자: 친구 계정 발급 · 비밀번호 재발급 · 삭제. 비밀번호는 서버가 만들어서 그때 한 번만 보여준다.
 * 발급·재발급하면 1회용 로그인 링크 토큰(loginToken)도 같이 준다 → 화면이 `주소/#login=토큰`으로 만들어 복사한다
 */
import { asc, eq, max, sql } from 'drizzle-orm'
import { Elysia, t } from 'elysia'
import { adminCount, createLoginLink, generatePassword, hashPassword, revokeSessions, setPassword, USERNAME } from '../auth.ts'
import { db } from '../db/client.ts'
import { sessions, users } from '../db/schema.ts'
import { identity } from '../identity.ts'
import { invalidateUser, publicUser } from '../users.ts'
import { denyAnonymous, denyNonAdmin, Id, num } from './common.ts'

export const adminRoutes = new Elysia({ prefix: '/api/admin' })
  .use(identity)
  .onBeforeHandle(denyAnonymous)
  .onBeforeHandle(denyNonAdmin)
  .get('/users', async () => {
    const rows = await db
      .select({
        user: users,
        lastSeenAt: max(sessions.lastUsedAt),
        devices: sql<number>`count(${sessions.tokenHash})::int`,
      })
      .from(users)
      .leftJoin(sessions, eq(sessions.userId, users.id))
      .groupBy(users.id)
      .orderBy(asc(users.id))
    return rows.map((r) => ({
      ...publicUser(r.user),
      hasPassword: r.user.passwordHash !== null,
      createdAt: r.user.createdAt.toISOString(),
      lastSeenAt: r.lastSeenAt ? new Date(r.lastSeenAt).toISOString() : null,
      devices: r.devices,
    }))
  })
  .post(
    '/users',
    async ({ body, status }) => {
      const username = body.username.trim().toLowerCase()
      if (!USERNAME.test(username)) return status(422, { error: 'bad_username', message: '아이디는 영문 소문자·숫자·. _ - 로 2~32자' })
      const password = generatePassword()
      const [user] = await db
        .insert(users)
        .values({ identity: username, name: body.name?.trim() || username, passwordHash: await hashPassword(password) })
        .onConflictDoNothing()
        .returning()
      if (!user) return status(409, { error: 'exists', message: '이미 있는 아이디예요' })
      return { user: publicUser(user), password, loginToken: await createLoginLink(user.id) }
    },
    { body: t.Object({ username: t.String({ minLength: 1, maxLength: 64 }), name: t.Optional(t.String({ maxLength: 40 })) }) },
  )
  .post(
    '/users/:id/password',
    async ({ params, status }) => {
      const [user] = await db.select().from(users).where(eq(users.id, num(params.id)))
      if (!user) return status(404, { error: 'not_found', message: '없는 계정이에요' })
      const password = generatePassword()
      await setPassword(user, password) // 그 사람의 기기는 모두 로그아웃되고 예전 링크도 지워진다 → 링크는 그다음에
      return { password, loginToken: await createLoginLink(user.id) }
    },
    { params: t.Object({ id: Id }) },
  )
  .delete(
    '/users/:id',
    async ({ params, user: me, status }) => {
      const [user] = await db.select().from(users).where(eq(users.id, num(params.id)))
      if (!user) return status(404, { error: 'not_found', message: '없는 계정이에요' })
      if (user.id === me!.id) return status(400, { error: 'self', message: '내 계정은 지울 수 없어요' })
      if (user.isAdmin && (await adminCount()) <= 1) return status(400, { error: 'last_admin', message: '마지막 관리자는 지울 수 없어요' })
      await revokeSessions(user)
      await db.delete(users).where(eq(users.id, user.id)) // 큐·플레이리스트·좋아요·기록도 같이 지워진다
      invalidateUser(user)
      return { ok: true }
    },
    { params: t.Object({ id: Id }) },
  )
