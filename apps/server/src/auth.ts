/**
 * 계정·로그인: 관리자가 아이디와 비밀번호를 발급하고, 친구는 그걸로 로그인한다 (가입 없음).
 * - 비밀번호: Bun.password (argon2id). 발급하는 비밀번호는 서버가 만든다 (읽기 쉬운 12자)
 * - 세션: 로그인하면 무작위 토큰을 주고 DB엔 SHA-256만. 웹은 HttpOnly 쿠키, 맥 앱은 같은 쿠키를 직접 붙인다
 * - 로그인 링크: 발급할 때 같이 주는 1회용 토큰 (#login=…). 누르면 비밀번호 없이 세션을 받는다
 * - 무차별 대입: 아이디별·IP별 실패 횟수 제한 (해시 계산 전에 막는다)
 */
import { and, eq, gt, lt, or, sql } from 'drizzle-orm'
import { _resetQrForTest, revokeQr } from './qrLogin.ts'
import { db } from './db/client.ts'
import { loginLinks, sessions, users } from './db/schema.ts'
import { invalidateUser, loadUserByIdentity, userById, type User } from './users.ts'

export const SESSION_COOKIE = 'midify_session'
export const SESSION_MAX_AGE = 60 * 60 * 24 * 365 // 친구들이 매번 로그인하지 않게 1년
/** 새로 발급하는 아이디: 소문자·숫자·. _ - (2~32자) */
export const USERNAME = /^[a-z0-9][a-z0-9._-]{1,31}$/

// ---- 비밀번호

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789' // 헷갈리는 0 o 1 l i 뺌

/** 받아 적기 쉬운 비밀번호: xxxx-xxxx-xxxx (약 59비트) */
export function generatePassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length])
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8)].map((g) => g.join('')).join('-')
}

export const hashPassword = (p: string) => Bun.password.hash(p)

/** 없는 아이디에도 같은 시간이 걸리게 (아이디가 있는지 응답 시간으로 알아내지 못하게) */
let dummyHash: Promise<string> | null = null
const dummy = () => (dummyHash ??= Bun.password.hash('midify-dummy-password'))

export async function setPassword(user: Pick<User, 'id' | 'identity'>, password: string) {
  await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, user.id))
  await revokeSessions(user)
}

// ---- 세션

const sha256 = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
const sessionCache = new Map<string, { at: number; userId: number }>()
const SESSION_TTL = 30_000
const TOUCH_EVERY = 10 * 60_000

const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
/** 세션·링크 토큰은 base64url 43자. 이 범위를 벗어나면 DB를 보지 않는다 */
const plausible = (token: string) => token.length >= 20 && token.length <= 100

export async function createSession(userId: number, client: string | null): Promise<string> {
  const token = randomToken()
  await db.insert(sessions).values({ tokenHash: sha256(token), userId, client: client?.slice(0, 200) ?? null })
  return token
}

export async function userForToken(token: string): Promise<User | null> {
  if (!plausible(token)) return null
  const hash = sha256(token)
  const hit = sessionCache.get(hash)
  let userId = hit && Date.now() - hit.at < SESSION_TTL ? hit.userId : null
  if (userId === null) {
    const [row] = await db.select().from(sessions).where(eq(sessions.tokenHash, hash))
    if (!row) {
      sessionCache.delete(hash)
      return null
    }
    userId = row.userId
    sessionCache.set(hash, { at: Date.now(), userId })
    // 마지막 접속(관리자 화면용)은 가끔만 기록
    if (Date.now() - row.lastUsedAt.getTime() > TOUCH_EVERY) {
      void db.update(sessions).set({ lastUsedAt: new Date() }).where(eq(sessions.tokenHash, hash)).catch(() => {})
    }
  }
  return userById(userId)
}

export async function deleteSession(token: string) {
  const hash = sha256(token)
  sessionCache.delete(hash)
  await db.delete(sessions).where(eq(sessions.tokenHash, hash))
}

/** 비밀번호 재발급·계정 삭제: 그 사람의 모든 기기를 바로 로그아웃 (아직 안 쓴 로그인 링크도 같이 무효) */
export async function revokeSessions(user: Pick<User, 'id' | 'identity'>) {
  revokeQr(user.id) // 휴대폰에서 승인만 하고 PC가 아직 안 가져간 QR 로그인도
  await db.delete(sessions).where(eq(sessions.userId, user.id))
  await db.delete(loginLinks).where(eq(loginLinks.userId, user.id))
  for (const [hash, e] of sessionCache) if (e.userId === user.id) sessionCache.delete(hash)
  invalidateUser(user)
}

// ---- 로그인 (+ 실패 제한)

const WINDOW = 15 * 60_000
const MAX_PER_USER = 10
const MAX_PER_IP = 30
const failures = new Map<string, { count: number; until: number }>()

function blockedFor(key: string, max: number): number {
  const f = failures.get(key)
  if (!f || Date.now() > f.until) return 0
  return f.count >= max ? Math.ceil((f.until - Date.now()) / 1000) : 0
}

function fail(key: string) {
  const f = failures.get(key)
  if (!f || Date.now() > f.until) failures.set(key, { count: 1, until: Date.now() + WINDOW })
  else f.count++
  if (failures.size > 10_000) for (const [k, v] of failures) if (Date.now() > v.until) failures.delete(k)
}

export class LoginBlockedError extends Error {
  constructor(readonly retryAfterSec: number) {
    super('로그인 시도가 너무 많아요. 잠시 후 다시 해 주세요')
  }
}

/** 성공하면 사용자, 틀리면 null, 너무 많이 틀렸으면 LoginBlockedError */
export async function checkLogin(username: string, password: string, ip: string): Promise<User | null> {
  const id = username.trim().toLowerCase()
  const wait = Math.max(blockedFor(`u:${id}`, MAX_PER_USER), blockedFor(`ip:${ip}`, MAX_PER_IP))
  if (wait > 0) throw new LoginBlockedError(wait)
  const user = await loadUserByIdentity(id)
  const ok = user?.passwordHash ? await Bun.password.verify(password, user.passwordHash) : (await Bun.password.verify(password, await dummy()), false)
  if (!ok || !user) {
    fail(`u:${id}`)
    fail(`ip:${ip}`)
    return null
  }
  failures.delete(`u:${id}`)
  return user
}

// ---- 로그인 링크

/** 링크를 받고 바로 못 누를 수도 있으니 넉넉히 */
export const LOGIN_LINK_TTL = 7 * 24 * 60 * 60_000

/**
 * 계정 발급·비밀번호 재발급 때 같이: 누르면 바로 로그인되는 1회용 링크의 토큰.
 * 사람마다 하나만 (예전 링크는 지운다). 비밀번호를 바꾸면(setPassword) 지워지므로 그 뒤에 만든다
 */
export async function createLoginLink(userId: number): Promise<string> {
  const token = randomToken()
  await db.delete(loginLinks).where(or(eq(loginLinks.userId, userId), lt(loginLinks.expiresAt, new Date())))
  await db.insert(loginLinks).values({ tokenHash: sha256(token), userId, expiresAt: new Date(Date.now() + LOGIN_LINK_TTL) })
  return token
}

/**
 * 링크로 로그인: 맞으면 그 자리에서 지우고(한 번만) 사용자, 만료·이미 씀·없음이면 null.
 * 지우면서 꺼내므로 같은 링크를 동시에 눌러도 한쪽만 성공한다. 틀린 토큰은 IP별 실패로 센다
 */
export async function consumeLoginLink(token: string, ip: string): Promise<User | null> {
  const wait = blockedFor(`ip:${ip}`, MAX_PER_IP)
  if (wait > 0) throw new LoginBlockedError(wait)
  const [row] = plausible(token)
    ? await db
        .delete(loginLinks)
        .where(and(eq(loginLinks.tokenHash, sha256(token)), gt(loginLinks.expiresAt, new Date())))
        .returning({ userId: loginLinks.userId })
    : []
  const user = row ? await userById(row.userId) : null
  if (!user) {
    fail(`ip:${ip}`)
    return null
  }
  return user
}

// ---- 관리자

export async function adminCount(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(users.isAdmin, true)))
  return r?.n ?? 0
}

/** 테스트용: 실패 기록 초기화 */
export const resetLoginFailures = () => {
  failures.clear()
  _resetQrForTest()
}
