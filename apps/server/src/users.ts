import { eq } from 'drizzle-orm'
import { db } from './db/client.ts'
import { DEFAULT_SETTINGS, users, type UserSettings } from './db/schema.ts'

export type User = typeof users.$inferSelect

/** 요청마다 DB를 치지 않게 짧게 기억. 바뀌면(설정·비밀번호·삭제) invalidateUser로 바로 버린다 */
const byIdentity = new Map<string, { at: number; user: User }>()
const byId = new Map<number, { at: number; user: User }>()
const TTL = 60_000

/** 설정 키가 나중에 늘어나도(예: repeat) 예전에 저장된 사용자는 그 키가 없다 → 읽을 때 기본값을 채운다 */
const withDefaults = (user: User): User => ({ ...user, settings: { ...DEFAULT_SETTINGS, ...user.settings } })

function remember(row: User): User {
  const user = withDefaults(row)
  const e = { at: Date.now(), user }
  byIdentity.set(user.identity, e)
  byId.set(user.id, e)
  return user
}

export function invalidateUser(user: Pick<User, 'id' | 'identity'>) {
  byIdentity.delete(user.identity)
  byId.delete(user.id)
}

export async function userById(id: number): Promise<User | null> {
  const hit = byId.get(id)
  if (hit && Date.now() - hit.at < TTL) return hit.user
  const [user] = await db.select().from(users).where(eq(users.id, id))
  return user ? remember(user) : null
}

export async function userByIdentity(identity: string): Promise<User | null> {
  const hit = byIdentity.get(identity)
  if (hit && Date.now() - hit.at < TTL) return hit.user
  return loadUserByIdentity(identity)
}

/** 로그인용: 기억해 둔 것을 쓰지 않는다. 비밀번호는 다른 프로세스(scripts/admin.ts)가 바꾸기도 한다 */
export async function loadUserByIdentity(identity: string): Promise<User | null> {
  const [user] = await db.select().from(users).where(eq(users.identity, identity))
  return user ? remember(user) : null
}

/** 개발 모드 쿠키 사용자: 처음 보는 이름이면 계정을 만든다 (운영에선 관리자가 발급한 계정만) */
export async function ensureUser(identity: string): Promise<User> {
  const found = await userByIdentity(identity)
  if (found) return found
  const name = identity.includes('@') ? identity.split('@')[0]! : identity
  let [user] = await db.insert(users).values({ identity, name }).onConflictDoNothing().returning()
  user ??= (await db.select().from(users).where(eq(users.identity, identity)))[0]
  if (!user) throw new Error('failed to create user')
  return remember(user)
}

export async function updateUser(user: User, patch: { name?: string; settings?: Partial<UserSettings> }): Promise<User> {
  const [row] = await db
    .update(users)
    .set({
      ...(patch.name ? { name: patch.name.trim().slice(0, 40) } : {}),
      ...(patch.settings ? { settings: { ...DEFAULT_SETTINGS, ...user.settings, ...patch.settings } } : {}),
    })
    .where(eq(users.id, user.id))
    .returning()
  invalidateUser(user)
  return row ? withDefaults(row) : user
}

export const publicUser = (u: User) => ({
  id: u.id,
  name: u.name,
  identity: u.identity,
  admin: u.isAdmin,
  settings: { ...DEFAULT_SETTINGS, ...u.settings },
})
