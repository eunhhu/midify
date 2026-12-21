/**
 * QR로 PC 로그인 (Steam처럼): 로그인 안 한 PC가 요청을 만들고 QR·짧은 코드를 띄운다 → 로그인한 휴대폰 앱이
 * 그 코드를 찍거나 입력해서 확인 → PC가 기다리다(폴링) 세션을 받는다.
 *
 * - QR·코드는 요청을 가리키기만 한다. 세션을 받는 열쇠(secret)는 PC만 갖고 있고 QR에 실리지 않는다
 *   → 코드를 엿본 사람이 대신 로그인할 수 없다.
 * - 휴대폰은 승인 표시만 남긴다. 세션은 PC가 secret으로 가져갈 때(claim) 만든다: 지우면서 꺼내서 한 번만.
 * - 짧게(3분) 살고, 서버 메모리에만 있다 (서버를 다시 켜면 PC에서 새 QR을 띄우면 된다).
 * - 피싱: 남이 보낸 QR·코드를 승인하면 그 사람 PC가 내 계정으로 들어간다. 그래서 휴대폰은 어떤 기기가
 *   요청했는지(서버가 본 User-Agent로만, 요청한 쪽이 적어 보낸 글은 믿지 않는다) 보여 주고 다시 묻는다.
 */
import { createSession, deleteSession } from './auth.ts'
import { type User, userById } from './users.ts'

/** Crockford base32: 헷갈리는 I·L·O·U를 뺀 32글자 → 8글자면 40비트. 입력의 O는 0, I·L은 1로 읽는다 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
export const QR_CODE_LEN = 8
export const QR_TTL_MS = 3 * 60_000
/** IP 하나가 동시에 띄워 둘 수 있는 요청 수 (로그인 안 한 쪽이 서버에 쓰는 거라 작게) */
const MAX_LIVE_PER_IP = 10
const MAX_LIVE = 2000
/** 로그인한 사람이 엉뚱한 코드를 넣는 횟수 (15분에) */
const MAX_WRONG_PER_USER = 10
const WRONG_WINDOW = 15 * 60_000

export type QrDevice = { os: 'mac' | 'windows' | 'linux' | 'chromeos' | 'ios' | 'android' | 'other'; app: 'mac-app' | 'desktop-app' | 'chrome' | 'edge' | 'firefox' | 'safari' | 'whale' | 'samsung' | 'opera' | 'other' }

interface Pending {
  codeHash: string
  secretHash: string
  ip: string
  device: QrDevice
  createdAt: number
  expiresAt: number
  /** 휴대폰에서 승인한 사람. 세션은 PC가 가져갈 때 만든다 */
  approvedBy: number | null
  denied: boolean
}

const sha256 = (s: string) => new Bun.CryptoHasher('sha256').update(s).digest('hex')
const byCode = new Map<string, Pending>()
const bySecret = new Map<string, Pending>()
const wrong = new Map<string, { count: number; until: number }>()
/** 사람마다 마지막으로 세션을 모두 끊은 때 (revokeQr): 가져가는 도중에 끊겼으면 막 만든 세션도 지운다 */
const revokedAt = new Map<number, number>()

/** IP 한도의 단위: IPv6는 주소를 쉽게 바꿀 수 있어 앞 64비트로 묶는다 */
const ipKey = (ip: string) => (ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip)

/** 사람이 입력한 코드 → 표준형 (대문자, 하이픈·공백 없이). 모양이 틀리면 null */
export function normalizeCode(input: string): string | null {
  const c = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return c.length === QR_CODE_LEN && [...c].every((ch) => ALPHABET.includes(ch)) ? c : null
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(QR_CODE_LEN))
  // 32글자에서 고르므로 바이트 % 32는 치우치지 않는다
  return [...bytes].map((b) => ALPHABET[b % 32]!).join('')
}

function drop(p: Pending) {
  byCode.delete(p.codeHash)
  bySecret.delete(p.secretHash)
}

function sweep() {
  const now = Date.now()
  for (const p of byCode.values()) if (now > p.expiresAt) drop(p)
}

/** 서버가 본 User-Agent로만 기기 이름을 정한다 (정해진 말 중에서) */
export function deviceOf(ua: string | null): QrDevice {
  const u = ua ?? ''
  const os: QrDevice['os'] = /iPhone|iPad|iPod/.test(u)
    ? 'ios'
    : /Android/.test(u)
      ? 'android'
      : /CrOS/.test(u)
        ? 'chromeos'
        : /Mac OS X|Macintosh|Darwin/.test(u)
          ? 'mac'
          : /Windows/.test(u)
            ? 'windows'
            : /Linux|X11/.test(u)
              ? 'linux'
              : 'other'
  const app: QrDevice['app'] = /CFNetwork|midify for Mac|Midify\//.test(u)
    ? 'mac-app'
    : /midify-desktop|Tauri/i.test(u)
      ? 'desktop-app'
      : /Whale\//.test(u)
        ? 'whale'
        : /SamsungBrowser\//.test(u)
          ? 'samsung'
          : /Edg(e|A|iOS)?\//.test(u)
            ? 'edge'
            : /OPR\//.test(u)
              ? 'opera'
              : /Firefox\/|FxiOS\//.test(u)
                ? 'firefox'
                : /Chrome\/|CriOS\//.test(u)
                  ? 'chrome'
                  : /Safari\//.test(u)
                    ? 'safari'
                    : 'other'
  return { os, app }
}

export class QrBusyError extends Error {
  constructor() {
    super('QR 로그인 요청이 너무 많아요. 잠시 후 다시 해 주세요')
  }
}

/** PC: 요청 만들기 → QR·화면에 띄울 code, 기다릴 때 쓸 secret (이건 PC만 갖는다) */
export function startQr(ip: string, ua: string | null): { code: string; secret: string; expiresInSec: number } {
  sweep()
  const key = ipKey(ip)
  let live = 0
  for (const p of byCode.values()) if (p.ip === key) live++
  if (live >= MAX_LIVE_PER_IP) throw new QrBusyError()
  // 전체가 가득 차면(여러 IP로 몰아 채우기) 막지 않고 아직 승인 안 된 가장 오래된 요청부터 밀어낸다: 남의 공격에 QR 로그인이 통째로 멈추지 않게
  if (byCode.size >= MAX_LIVE) {
    const oldest = [...byCode.values()].filter((p) => p.approvedBy === null).sort((a, b) => a.createdAt - b.createdAt)[0]
    if (!oldest) throw new QrBusyError()
    drop(oldest)
  }
  let code = randomCode()
  while (byCode.has(sha256(code))) code = randomCode()
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  const now = Date.now()
  const p: Pending = { codeHash: sha256(code), secretHash: sha256(secret), ip: key, device: deviceOf(ua), createdAt: now, expiresAt: now + QR_TTL_MS, approvedBy: null, denied: false }
  byCode.set(p.codeHash, p)
  bySecret.set(p.secretHash, p)
  return { code, secret, expiresInSec: QR_TTL_MS / 1000 }
}

export type PollResult = { status: 'pending' } | { status: 'gone' } | { status: 'approved'; token: string; user: User }

/**
 * PC: 기다리기. 승인됐으면 그 자리에서 지우면서 세션을 만든다 (같은 secret으로 동시에 물어도 한 번만).
 * 모름·만료·거절은 모두 'gone' (어느 쪽인지 알려 주지 않는다)
 */
export async function pollQr(secret: string, client: string | null): Promise<PollResult> {
  const p = bySecret.get(sha256(secret))
  if (!p || Date.now() > p.expiresAt || p.denied) {
    if (p) drop(p)
    return { status: 'gone' }
  }
  if (p.approvedBy === null) return { status: 'pending' }
  const userId = p.approvedBy
  const claimedAt = Date.now()
  drop(p) // 먼저 지운다: 기다리는 동안 들어온 다른 물음은 'gone'
  const user = await userById(userId)
  if (!user) return { status: 'gone' }
  const token = await createSession(user.id, client)
  // 지우고 세션을 만드는 사이에 비밀번호 재발급·계정 삭제가 끼었으면 (그쪽의 세션 지우기가 이 세션보다 먼저 돌았을 수 있다)
  if ((revokedAt.get(user.id) ?? 0) >= claimedAt) {
    await deleteSession(token)
    return { status: 'gone' }
  }
  return { status: 'approved', token, user }
}

function wrongFor(user: User): number {
  const w = wrong.get(`u:${user.id}`)
  if (!w || Date.now() > w.until) return 0
  return w.count >= MAX_WRONG_PER_USER ? Math.ceil((w.until - Date.now()) / 1000) : 0
}

function countWrong(user: User) {
  const k = `u:${user.id}`
  const w = wrong.get(k)
  if (!w || Date.now() > w.until) wrong.set(k, { count: 1, until: Date.now() + WRONG_WINDOW })
  else w.count++
}

export class QrTooManyError extends Error {
  constructor(readonly retryAfterSec: number) {
    super('코드를 너무 많이 틀렸어요. 잠시 후 다시 해 주세요')
  }
}

/** 휴대폰: 코드로 찾기 (아직 기다리는 요청만). 틀린 코드는 사람마다 세서 막는다 */
function find(user: User, input: string): Pending | null {
  const wait = wrongFor(user)
  if (wait > 0) throw new QrTooManyError(wait)
  const code = normalizeCode(input)
  const p = code ? byCode.get(sha256(code)) : undefined
  if (!p || Date.now() > p.expiresAt || p.denied || p.approvedBy !== null) {
    countWrong(user)
    return null
  }
  return p
}

/** 휴대폰: 무엇을 승인하는지 보여 주기 */
export function peekQr(user: User, code: string): { device: QrDevice; ageSec: number; expiresInSec: number } | null {
  const p = find(user, code)
  if (!p) return null
  const now = Date.now()
  return { device: p.device, ageSec: Math.round((now - p.createdAt) / 1000), expiresInSec: Math.max(0, Math.round((p.expiresAt - now) / 1000)) }
}

/** 휴대폰: 승인 (한 번만. 이미 누가 승인했거나 거절·만료면 false) */
export function approveQr(user: User, code: string): boolean {
  const p = find(user, code)
  if (!p) return false
  p.approvedBy = user.id
  return true
}

/** 휴대폰: 거절 → PC는 'gone'을 보고 새 QR을 띄운다 */
export function denyQr(user: User, code: string): boolean {
  const p = find(user, code)
  if (!p) return false
  p.denied = true
  return true
}

/** 비밀번호 재발급·계정 삭제: 승인만 하고 아직 PC가 가져가지 않은 요청도 무효 (auth.ts revokeSessions) */
export function revokeQr(userId: number) {
  revokedAt.set(userId, Date.now())
  for (const p of byCode.values()) if (p.approvedBy === userId) drop(p)
}

/** 테스트용 */
export function _resetQrForTest() {
  byCode.clear()
  bySecret.clear()
  wrong.clear()
  revokedAt.clear()
}
export function _expireQrForTest() {
  for (const p of byCode.values()) p.expiresAt = Date.now() - 1
}
