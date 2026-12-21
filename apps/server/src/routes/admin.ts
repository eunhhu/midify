/**
 * 관리자: 친구 계정 발급 · 아이디 변경 · 비밀번호 재발급 · 삭제. 비밀번호는 서버가 만들어서 그때 한 번만 보여준다.
 * 발급·재발급하면 1회용 로그인 링크 토큰(loginToken)도 같이 준다 → 화면이 `주소/#login=토큰`으로 만들어 복사한다
 */
import { asc, eq, max, sql } from 'drizzle-orm'
import { Elysia, t } from 'elysia'
import { deleteUploadsOf } from '../library/uploads.ts'
import { adminCount, createLoginLink, generatePassword, hashPassword, revokeSessions, setPassword, USERNAME } from '../auth.ts'
import { db } from '../db/client.ts'
import { sessions, users } from '../db/schema.ts'
import { identity } from '../identity.ts'
import { invalidateUser, publicUser, type User } from '../users.ts'
import { denyAnonymous, denyNonAdmin, Id, num } from './common.ts'

const BAD_USERNAME = { error: 'bad_username', message: '아이디는 영문 소문자·숫자·. _ - 로 2~32자' }
const TAKEN = { error: 'exists', message: '이미 있는 아이디예요' }
/** 길이 말고는 검사하지 않는다: 빈 값·긴 값도 normalizeUsername이 한국어 이유(BAD_USERNAME)와 함께 거절하게 */
const UsernameField = t.String({ maxLength: 200 })

/** 발급·변경 같은 규칙: 앞뒤 공백을 빼고 소문자로 (로그인도 소문자로 찾는다). 규칙에 안 맞으면 null */
function normalizeUsername(raw: string): string | null {
  const username = raw.trim().toLowerCase()
  return USERNAME.test(username) ? username : null
}

/** 아이디 unique 위반 (drizzle이 감싸면 cause 쪽에 Postgres 코드가 있다) */
const isUniqueViolation = (e: unknown) =>
  [e, (e as { cause?: unknown } | null)?.cause].some((x) => (x as { code?: string } | null)?.code === '23505')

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
      const username = normalizeUsername(body.username)
      if (!username) return status(422, BAD_USERNAME)
      const password = generatePassword()
      const [user] = await db
        .insert(users)
        .values({ identity: username, name: body.name?.trim() || username, passwordHash: await hashPassword(password) })
        .onConflictDoNothing()
        .returning()
      if (!user) return status(409, TAKEN)
      return { user: publicUser(user), password, loginToken: await createLoginLink(user.id) }
    },
    { body: t.Object({ username: UsernameField, name: t.Optional(t.String({ maxLength: 40 })) }) },
  )
  /**
   * 아이디 변경 (발급과 같은 규칙). 세션·로그인 링크는 아이디가 아니라 사용자 번호에 묶여 있어서
   * 이미 로그인된 기기와 아직 안 쓴 로그인 링크는 그대로 이어진다. 예전 아이디로는 더 로그인할 수 없다
   */
  .post(
    '/users/:id/username',
    async ({ params, body, status }) => {
      const username = normalizeUsername(body.username)
      if (!username) return status(422, BAD_USERNAME)
      const [user] = await db.select().from(users).where(eq(users.id, num(params.id)))
      if (!user) return status(404, { error: 'not_found', message: '없는 계정이에요' })
      if (user.identity === username) return { user: publicUser(user) } // 그대로 (대소문자만 다르게 넣은 경우도)
      const [taken] = await db.select({ id: users.id }).from(users).where(eq(users.identity, username))
      if (taken) return status(409, TAKEN)
      let row: User | undefined
      try {
        ;[row] = await db.update(users).set({ identity: username }).where(eq(users.id, user.id)).returning()
      } catch (e) {
        if (isUniqueViolation(e)) return status(409, TAKEN) // 확인한 사이에 누가 같은 아이디를 가져감
        throw e
      }
      // 예전 아이디로 기억해 둔 사용자도 버린다 (남아 있으면 잠깐 예전 아이디로 로그인된다)
      invalidateUser(user)
      if (!row) return status(404, { error: 'not_found', message: '없는 계정이에요' })
      invalidateUser(row)
      return { user: publicUser(row) }
    },
    { params: t.Object({ id: Id }), body: t.Object({ username: UsernameField }) },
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
      await deleteUploadsOf(user.id) // 올린 곡: 음원을 지우고 남의 플레이리스트·좋아요에서도 뺀다 (곡 행은 남는다)
      await db.delete(users).where(eq(users.id, user.id)) // 큐·플레이리스트·좋아요·기록도 같이 지워진다
      invalidateUser(user)
      return { ok: true }
    },
    { params: t.Object({ id: Id }) },
  )
