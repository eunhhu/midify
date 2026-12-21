/** 로그인·관리자 (운영 모드): 관리자가 발급한 아이디·비밀번호로만 들어오고, 재발급·삭제하면 바로 끊긴다 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { app } from '../../src/app.ts'
import { generatePassword, hashPassword, resetLoginFailures, setPassword } from '../../src/auth.ts'
import { _expireQrForTest } from '../../src/qrLogin.ts'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { jobs, loginLinks, users } from '../../src/db/schema.ts'
import { env } from '../../src/env.ts'
import { addToQueue, stateFor } from '../../src/queue/service.ts'
import { userById } from '../../src/users.ts'
import { workOnce } from '../../src/ingest/worker.ts'

let base = ''
beforeAll(() => {
  app.listen({ port: 0, hostname: '127.0.0.1' })
  base = `http://127.0.0.1:${app.server!.port}`
  env.dev = false
})
afterAll(() => {
  env.dev = true
  app.stop(true)
})
beforeEach(() => resetLoginFailures())

const suffix = crypto.randomUUID().slice(0, 6)

/** 쿠키를 기억하는 간단한 클라이언트 (브라우저처럼) */
function client(extra: Record<string, string> = {}) {
  let cookie = ''
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...extra, ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const set = res.headers.get('set-cookie')
    const m = set?.match(/midify_session=([^;]*)/)
    if (m) cookie = m[1] ? `midify_session=${m[1]}` : ''
    const text = await res.text()
    let data: any = text
    try {
      data = JSON.parse(text)
    } catch {}
    return { status: res.status, data, setCookie: set }
  }
  return {
    get: (p: string, h?: Record<string, string>) => call('GET', p, undefined, h),
    post: (p: string, b: unknown = {}) => call('POST', p, b),
    put: (p: string, b: unknown = {}) => call('PUT', p, b),
    del: (p: string) => call('DELETE', p),
    login: (username: string, password: string) => call('POST', '/api/auth/login', { username, password }),
    get cookie() {
      return cookie
    },
  }
}

async function makeAdmin(username: string) {
  const [u] = await db.insert(users).values({ identity: username, name: username, isAdmin: true }).returning()
  const password = generatePassword()
  await setPassword(u!, password)
  return { user: u!, password }
}

let admin: ReturnType<typeof client>
let adminUser: { id: number }
beforeAll(async () => {
  const a = await makeAdmin(`boss-${suffix}`)
  adminUser = a.user
  admin = client()
  expect((await admin.login(`boss-${suffix}`, a.password)).status).toBe(200)
})

describe('로그인', () => {
  test('로그인 안 하면 API·HLS 모두 401 (health만 열려 있음)', async () => {
    const anon = client()
    expect((await anon.get('/api/me')).status).toBe(401)
    expect((await anon.get('/api/queue')).status).toBe(401)
    expect((await anon.get('/api/admin/users')).status).toBe(401)
    expect((await anon.get('/hls/tracks/1/init.mp4')).status).toBe(401)
    expect((await anon.get('/hls/queue/abcdefghijkl/1/0/1/index.m3u8')).status).toBe(401)
    expect((await anon.get('/api/health')).status).toBe(200)
    // 운영 모드에선 개발 쿠키도 안 통한다
    expect((await anon.get('/api/me', { cookie: 'midify_dev_user=local' })).status).toBe(401)
  })

  test('틀린 비밀번호·없는 아이디는 401, 맞으면 HttpOnly 쿠키 + 토큰', async () => {
    const c = client()
    expect((await c.login(`boss-${suffix}`, 'wrong-pass')).status).toBe(401)
    expect((await c.login(`nobody-${suffix}`, 'whatever')).status).toBe(401)
    const me = await admin.get('/api/me')
    expect(me.data).toMatchObject({ identity: `boss-${suffix}`, admin: true })
    expect(admin.cookie).toStartWith('midify_session=')
  })

  test('쿠키: http(127.0.0.1)면 Secure 없이, 터널(https)로 오면 Secure', async () => {
    const { password } = await makeAdmin(`sec-${suffix}`)
    const plain = await client().login(`sec-${suffix}`, password)
    expect(plain.setCookie).toContain('HttpOnly')
    expect(plain.setCookie).not.toContain('Secure')
    const tunneled = await client({ 'x-forwarded-proto': 'https' }).login(`sec-${suffix}`, password)
    expect(tunneled.setCookie).toContain('Secure')
  })

  test('맥 앱처럼 Bearer 토큰으로도', async () => {
    const { password } = await makeAdmin(`bearer-${suffix}`)
    const r = await client().login(`BEARER-${suffix}`, password) // 아이디는 대소문자 무시
    expect(r.status).toBe(200)
    const me = await client().get('/api/me', { authorization: `Bearer ${r.data.token}` })
    expect(me.data.identity).toBe(`bearer-${suffix}`)
  })

  test('로그아웃하면 그 세션은 끝', async () => {
    const { password } = await makeAdmin(`out-${suffix}`)
    const c = client()
    await c.login(`out-${suffix}`, password)
    const saved = c.cookie
    expect((await c.get('/api/me')).status).toBe(200)
    expect((await c.post('/api/auth/logout')).status).toBe(200)
    expect(c.cookie).toBe('')
    expect((await client().get('/api/me', { cookie: saved })).status).toBe(401)
  })

  test('계속 틀리면 429로 잠시 막는다 (맞는 비밀번호여도)', async () => {
    const { password } = await makeAdmin(`brute-${suffix}`)
    const c = client({ 'cf-connecting-ip': '203.0.113.7' })
    for (let i = 0; i < 10; i++) expect((await c.login(`brute-${suffix}`, `nope-${i}`)).status).toBe(401)
    const blocked = await c.login(`brute-${suffix}`, password)
    expect(blocked.status).toBe(429)
    expect(blocked.data.retryAfterSec).toBeGreaterThan(0)
  })
})

describe('관리자', () => {
  test('친구 계정 발급 → 친구가 그 비밀번호로 로그인, 친구는 관리자 API 403', async () => {
    const made = await admin.post('/api/admin/users', { username: `Friend-${suffix}`, name: '친구' })
    expect(made.status).toBe(200)
    expect(made.data.user).toMatchObject({ identity: `friend-${suffix}`, name: '친구', admin: false })
    expect(made.data.password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)

    const friend = client()
    expect((await friend.login(`friend-${suffix}`, made.data.password)).status).toBe(200)
    expect((await friend.get('/api/me')).data).toMatchObject({ name: '친구', admin: false })
    expect((await friend.get('/api/admin/users')).status).toBe(403)
    expect((await friend.post('/api/admin/users', { username: `x-${suffix}` })).status).toBe(403)

    const list = await admin.get('/api/admin/users')
    const row = list.data.find((u: any) => u.identity === `friend-${suffix}`)
    expect(row).toMatchObject({ hasPassword: true, devices: 1, admin: false })
    expect(row.lastSeenAt).toBeTruthy()
  })

  test('아이디 규칙과 중복', async () => {
    expect((await admin.post('/api/admin/users', { username: 'a' })).status).toBe(422)
    expect((await admin.post('/api/admin/users', { username: '한글아이디' })).status).toBe(422)
    expect((await admin.post('/api/admin/users', { username: `boss-${suffix}` })).status).toBe(409)
  })

  test('비밀번호 재발급: 로그인돼 있던 기기는 바로 끊기고, 새 비밀번호로만', async () => {
    const made = await admin.post('/api/admin/users', { username: `reset-${suffix}` })
    const friend = client()
    await friend.login(`reset-${suffix}`, made.data.password)
    expect((await friend.get('/api/me')).status).toBe(200)

    const r = await admin.post(`/api/admin/users/${made.data.user.id}/password`)
    expect(r.status).toBe(200)
    expect(r.data.password).not.toBe(made.data.password)
    expect((await friend.get('/api/me')).status).toBe(401) // 캐시에 남아 있지 않다
    expect((await client().login(`reset-${suffix}`, made.data.password)).status).toBe(401)
    expect((await client().login(`reset-${suffix}`, r.data.password)).status).toBe(200)

    // 서버가 떠 있는 동안 `bun run admin`(다른 프로세스)이 바꿔도 바로: 서버가 기억해 둔 사용자로 확인하지 않는다
    const fresh = generatePassword()
    await db.update(users).set({ passwordHash: await hashPassword(fresh) }).where(eq(users.id, made.data.user.id))
    expect((await client().login(`reset-${suffix}`, r.data.password)).status).toBe(401)
    expect((await client().login(`reset-${suffix}`, fresh)).status).toBe(200)
  })

  test('계정 삭제: 그 사람은 바로 끊기고 다시 못 들어온다. 내 계정은 못 지운다', async () => {
    const made = await admin.post('/api/admin/users', { username: `bye-${suffix}` })
    const friend = client()
    await friend.login(`bye-${suffix}`, made.data.password)
    await friend.get('/api/queue') // 큐가 생긴 상태로 지워도 된다 (같이 지워짐)
    expect((await admin.del(`/api/admin/users/${made.data.user.id}`)).status).toBe(200)
    expect((await friend.get('/api/me')).status).toBe(401)
    expect((await client().login(`bye-${suffix}`, made.data.password)).status).toBe(401)
    expect(await userById(made.data.user.id)).toBeNull()

    expect((await admin.del(`/api/admin/users/${adminUser.id}`)).status).toBe(400)
    expect((await admin.del('/api/admin/users/999999999')).status).toBe(404)
  })

  test('개발 모드에서도 개발 쿠키로는 관리자가 될 수 없다', async () => {
    env.dev = true
    try {
      const dev = client({ cookie: `midify_dev_user=devadmin-${suffix}` })
      expect((await dev.get('/api/me')).data).toMatchObject({ admin: false })
      expect((await dev.get('/api/admin/users')).status).toBe(403)
    } finally {
      env.dev = false
    }
  })
})

describe('아이디 바꾸기', () => {
  const rename = (c: ReturnType<typeof client>, id: number, username: string) => c.post(`/api/admin/users/${id}/username`, { username })

  test('바꾸면 새 아이디로 로그인되고, 이미 로그인된 기기·안 쓴 로그인 링크는 그대로', async () => {
    const made = await admin.post('/api/admin/users', { username: `before-${suffix}`, name: '바뀔 친구' })
    const id = made.data.user.id as number
    const phone = client()
    await phone.login(`before-${suffix}`, made.data.password)
    expect((await phone.get('/api/me')).data.identity).toBe(`before-${suffix}`) // 캐시에 예전 아이디로 남은 상태
    const mac = await client().login(`before-${suffix}`, made.data.password)
    const bearer = { authorization: `Bearer ${mac.data.token}` }

    const r = await rename(admin, id, `  After-${suffix} `) // 발급처럼 공백을 빼고 소문자로
    expect(r.status).toBe(200)
    expect(r.data.user).toMatchObject({ id, identity: `after-${suffix}`, name: '바뀔 친구' })

    // 로그인된 기기(쿠키·맥 앱 토큰)는 끊기지 않고 바로 새 아이디로 보인다
    expect((await phone.get('/api/me')).data).toMatchObject({ id, identity: `after-${suffix}` })
    expect((await client().get('/api/me', bearer)).data).toMatchObject({ id, identity: `after-${suffix}` })
    // 예전 아이디로는 못 들어오고, 새 아이디 + 같은 비밀번호로 들어온다
    expect((await client().login(`before-${suffix}`, made.data.password)).status).toBe(401)
    expect((await client().login(`AFTER-${suffix}`, made.data.password)).status).toBe(200)
    // 발급 때 받은 1회용 링크도 아직 쓸 수 있다
    const link = await client().post('/api/auth/link', { token: made.data.loginToken })
    expect(link.status).toBe(200)
    expect(link.data.user.identity).toBe(`after-${suffix}`)

    const list = await admin.get('/api/admin/users')
    expect(list.data.find((u: any) => u.id === id)).toMatchObject({ identity: `after-${suffix}`, devices: 4 })
    // 예전 아이디는 비었으니 새 계정에 쓸 수 있다
    expect((await admin.post('/api/admin/users', { username: `before-${suffix}` })).status).toBe(200)
  })

  test('같은 아이디(대소문자만 다름)면 그대로 200', async () => {
    const made = await admin.post('/api/admin/users', { username: `same-${suffix}` })
    const r = await rename(admin, made.data.user.id, `SAME-${suffix}`)
    expect(r.status).toBe(200)
    expect(r.data.user.identity).toBe(`same-${suffix}`)
  })

  test('중복이면 409 (대소문자 무시), 아이디는 그대로', async () => {
    const made = await admin.post('/api/admin/users', { username: `dup-${suffix}` })
    const id = made.data.user.id as number
    const r = await rename(admin, id, `boss-${suffix}`)
    expect(r.status).toBe(409)
    expect(r.data).toMatchObject({ error: 'exists', message: '이미 있는 아이디예요' })
    expect((await rename(admin, id, `BOSS-${suffix}`)).status).toBe(409)
    expect((await admin.get('/api/admin/users')).data.find((u: any) => u.id === id).identity).toBe(`dup-${suffix}`)
    expect((await client().login(`dup-${suffix}`, made.data.password)).status).toBe(200)
  })

  test('두 사람을 동시에 같은 아이디로 바꿔도 한 명만', async () => {
    const a = await admin.post('/api/admin/users', { username: `racea-${suffix}` })
    const b = await admin.post('/api/admin/users', { username: `raceb-${suffix}` })
    const c = await admin.post('/api/admin/users', { username: `racec-${suffix}` })
    const results = await Promise.all([a, b, c].map((m) => rename(admin, m.data.user.id, `winner-${suffix}`)))
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409])
  })

  test('규칙에 안 맞으면 422와 이유', async () => {
    const made = await admin.post('/api/admin/users', { username: `rule-${suffix}` })
    const id = made.data.user.id as number
    for (const bad of ['a', '한글아이디', '-dash', 'has space', 'x'.repeat(33), 'x'.repeat(100), '   ', '']) {
      const r = await rename(admin, id, bad)
      expect(r.status).toBe(422)
      expect(r.data).toMatchObject({ error: 'bad_username', message: '아이디는 영문 소문자·숫자·. _ - 로 2~32자' })
    }
    expect((await admin.get('/api/admin/users')).data.find((u: any) => u.id === id).identity).toBe(`rule-${suffix}`)
  })

  test('없는 계정은 404', async () => {
    expect((await rename(admin, 999999999, `ghost-${suffix}`)).status).toBe(404)
  })

  test('관리자가 아니면 403 (자기 아이디도 못 바꾼다)', async () => {
    const made = await admin.post('/api/admin/users', { username: `plain-${suffix}` })
    const friend = client()
    await friend.login(`plain-${suffix}`, made.data.password)
    expect((await rename(friend, made.data.user.id, `sneaky-${suffix}`)).status).toBe(403)
    expect((await rename(friend, adminUser.id, `sneaky-${suffix}`)).status).toBe(403)
    expect((await friend.get('/api/me')).data.identity).toBe(`plain-${suffix}`)
    expect((await rename(client(), made.data.user.id, `sneaky-${suffix}`)).status).toBe(401)
  })

  test('관리자가 자기 아이디를 바꿔도 로그인은 이어진다', async () => {
    const { user, password } = await makeAdmin(`selfadmin-${suffix}`)
    const me = client()
    await me.login(`selfadmin-${suffix}`, password)
    expect((await rename(me, user.id, `renamedadmin-${suffix}`)).status).toBe(200)
    expect((await me.get('/api/me')).data).toMatchObject({ identity: `renamedadmin-${suffix}`, admin: true })
    expect((await me.get('/api/admin/users')).status).toBe(200)
  })
})

describe('내 비밀번호 바꾸기', () => {
  test('지금 비밀번호가 맞아야 바뀌고, 다른 기기는 끊기고 이 기기는 이어진다', async () => {
    const made = await admin.post('/api/admin/users', { username: `self-${suffix}` })
    const old = made.data.password as string
    const phone = client()
    const laptop = client()
    await phone.login(`self-${suffix}`, old)
    await laptop.login(`self-${suffix}`, old)

    const wrong = await phone.post('/api/me/password', { current: 'not-my-password', next: 'brand-new-pass' })
    expect(wrong.status).toBe(403) // 401이면 웹이 로그인 풀림으로 착각한다
    expect((await phone.get('/api/me')).status).toBe(200)
    expect((await phone.post('/api/me/password', { current: old, next: 'short' })).status).toBe(422)
    expect((await phone.post('/api/me/password', { current: old, next: old })).status).toBe(400)

    const ok = await phone.post('/api/me/password', { current: old, next: 'brand-new-pass' })
    expect(ok.status).toBe(200)
    expect((await phone.get('/api/me')).status).toBe(200) // 새 쿠키로 이어감
    expect((await client({ authorization: `Bearer ${ok.data.token}` }).get('/api/me')).status).toBe(200) // 맥 앱은 새 토큰으로
    expect((await laptop.get('/api/me')).status).toBe(401)
    expect((await client().login(`self-${suffix}`, old)).status).toBe(401)
    expect((await client().login(`self-${suffix}`, 'brand-new-pass')).status).toBe(200)
  })

  test('지금 비밀번호를 계속 틀리면 로그인처럼 막힌다', async () => {
    const made = await admin.post('/api/admin/users', { username: `guess-${suffix}` })
    const c = client()
    await c.login(`guess-${suffix}`, made.data.password)
    for (let i = 0; i < 10; i++) await c.post('/api/me/password', { current: `guess-${i}`, next: 'brand-new-pass' })
    expect((await c.post('/api/me/password', { current: made.data.password, next: 'brand-new-pass' })).status).toBe(429)
  })
})

describe('로그인 링크', () => {
  const useLink = (c: ReturnType<typeof client>, token: string) => c.post('/api/auth/link', { token })

  test('발급하면 링크 토큰도 온다 → 누르면 그 사람으로 로그인(쿠키), 두 번째는 401', async () => {
    const made = await admin.post('/api/admin/users', { username: `link-${suffix}` })
    expect(made.data.loginToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const phone = client()
    const r = await useLink(phone, made.data.loginToken)
    expect(r.status).toBe(200)
    expect(r.setCookie).toContain('HttpOnly')
    expect(r.data.user.identity).toBe(`link-${suffix}`)
    expect((await phone.get('/api/me')).data.identity).toBe(`link-${suffix}`)
    // 비밀번호는 그대로 쓸 수 있다
    expect((await client().login(`link-${suffix}`, made.data.password)).status).toBe(200)

    const again = await useLink(client(), made.data.loginToken)
    expect(again.status).toBe(401)
    expect(again.data.error).toBe('bad_link')
  })

  test('비밀번호 재발급: 예전 링크는 무효, 새 링크만', async () => {
    const made = await admin.post('/api/admin/users', { username: `relink-${suffix}` })
    const r = await admin.post(`/api/admin/users/${made.data.user.id}/password`)
    expect(r.data.loginToken).toBeTruthy()
    expect(r.data.loginToken).not.toBe(made.data.loginToken)
    expect((await useLink(client(), made.data.loginToken)).status).toBe(401)
    expect((await useLink(client(), r.data.loginToken)).status).toBe(200)
  })

  test('만료된 링크·지운 계정의 링크·엉뚱한 토큰은 401', async () => {
    const old = await admin.post('/api/admin/users', { username: `stale-${suffix}` })
    await db.update(loginLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(loginLinks.userId, old.data.user.id))
    expect((await useLink(client(), old.data.loginToken)).status).toBe(401)

    const gone = await admin.post('/api/admin/users', { username: `gone-${suffix}` })
    expect((await admin.del(`/api/admin/users/${gone.data.user.id}`)).status).toBe(200)
    expect((await useLink(client(), gone.data.loginToken)).status).toBe(401)

    expect((await useLink(client(), 'short')).status).toBe(401)
    expect((await useLink(client(), 'x'.repeat(43))).status).toBe(401)
  })

  test('같은 링크를 동시에 눌러도 한쪽만 로그인된다', async () => {
    const made = await admin.post('/api/admin/users', { username: `race-${suffix}` })
    const results = await Promise.all([1, 2, 3, 4].map(() => useLink(client(), made.data.loginToken)))
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401, 401])
  })

  test('엉뚱한 토큰을 계속 넣으면 그 IP는 잠시 막힌다 (맞는 링크여도)', async () => {
    const made = await admin.post('/api/admin/users', { username: `guesslink-${suffix}` })
    for (let i = 0; i < 30; i++) await useLink(client(), `${'g'.repeat(40)}${i}`)
    const blocked = await useLink(client(), made.data.loginToken)
    expect(blocked.status).toBe(429)
    resetLoginFailures()
    expect((await useLink(client(), made.data.loginToken)).status).toBe(200) // 막혀 있는 동안 쓰이지 않았다
  })
})

describe('QR로 PC 로그인', () => {
  const PC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'
  const pc = () => client({ 'user-agent': PC_UA })
  async function phone(name: string) {
    const { user, password } = await makeAdmin(`${name}-${suffix}`)
    const c = client()
    expect((await c.login(`${name}-${suffix}`, password)).status).toBe(200)
    return { c, user, password }
  }

  test('PC가 띄운 코드를 휴대폰이 승인하면 PC가 (한 번만) 세션을 받는다', async () => {
    const { c: ph, user } = await phone('qrok')
    const p = pc()
    const made = await p.post('/api/auth/qr')
    expect(made.status).toBe(200)
    expect(made.data.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
    expect((await p.post('/api/auth/qr/poll', { secret: made.data.secret })).data).toEqual({ status: 'pending' })

    // 휴대폰: 무엇을 승인하는지 (서버가 본 기기), 사람이 입력하는 모양(소문자·하이픈)도 받는다
    const typed = `${made.data.code.slice(0, 4).toLowerCase()}-${made.data.code.slice(4)}`
    const seen = await ph.get(`/api/qr/${typed}`)
    expect(seen.status).toBe(200)
    expect(seen.data.device).toEqual({ os: 'mac', app: 'chrome' })
    expect((await ph.post(`/api/qr/${typed}/approve`)).status).toBe(200)
    // 두 번째 승인(다른 사람이어도)은 안 된다
    const { c: other } = await phone('qrother')
    expect((await other.post(`/api/qr/${made.data.code}/approve`)).status).toBe(404)

    // PC가 동시에 여러 번 물어도 세션은 하나
    const polls = await Promise.all([1, 2, 3, 4].map(() => client().post('/api/auth/qr/poll', { secret: made.data.secret })))
    const won = polls.filter((r) => r.data.status === 'approved')
    expect(won).toHaveLength(1)
    expect(polls.filter((r) => r.data.status === 'gone')).toHaveLength(3)
    expect(won[0]!.data.user.id).toBe(user.id)
    expect(won[0]!.setCookie).toContain('midify_session=')
    // 받은 토큰으로 들어가진다
    const me = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${won[0]!.data.token}` } })
    expect(((await me.json()) as { id: number }).id).toBe(user.id)
  })

  test('코드만으로는 세션을 못 받고, 틀린 secret·만료·거절은 모두 gone', async () => {
    const { c: ph } = await phone('qrsecret')
    const p = pc()
    const made = await p.post('/api/auth/qr')
    await ph.post(`/api/qr/${made.data.code}/approve`)
    // QR에 실린 코드를 secret처럼 써 봐도
    expect((await client().post('/api/auth/qr/poll', { secret: `${made.data.code}${'x'.repeat(20)}` })).data).toEqual({ status: 'gone' })
    expect((await client().post('/api/auth/qr/poll', { secret: 'y'.repeat(43) })).data).toEqual({ status: 'gone' })

    const denied = await p.post('/api/auth/qr')
    expect((await ph.post(`/api/qr/${denied.data.code}/deny`)).status).toBe(200)
    expect((await p.post('/api/auth/qr/poll', { secret: denied.data.secret })).data).toEqual({ status: 'gone' })

    const old = await p.post('/api/auth/qr')
    _expireQrForTest()
    expect((await ph.get(`/api/qr/${old.data.code}`)).status).toBe(404)
    expect((await p.post('/api/auth/qr/poll', { secret: old.data.secret })).data).toEqual({ status: 'gone' })
  })

  test('승인은 로그인해야 하고, 엉뚱한 코드를 계속 넣으면 막힌다', async () => {
    const made = await pc().post('/api/auth/qr')
    expect((await client().post(`/api/qr/${made.data.code}/approve`)).status).toBe(401)
    expect((await client().get(`/api/qr/${made.data.code}`)).status).toBe(401)
    const { c: ph } = await phone('qrguess')
    for (let i = 0; i < 10; i++) expect((await ph.get(`/api/qr/ZZZZ${String(i).padStart(4, '0')}`)).status).toBe(404)
    expect((await ph.get(`/api/qr/${made.data.code}`)).status).toBe(429)
  })

  test('승인 뒤 PC가 가져가기 전에 비밀번호를 재발급하면 세션을 못 받는다', async () => {
    const { c: ph, user } = await phone('qrreset')
    const p = pc()
    const made = await p.post('/api/auth/qr')
    await ph.post(`/api/qr/${made.data.code}/approve`)
    expect((await admin.post(`/api/admin/users/${user.id}/password`)).status).toBe(200)
    expect((await p.post('/api/auth/qr/poll', { secret: made.data.secret })).data).toEqual({ status: 'gone' })
  })

  test('한 IP가 띄워 둘 수 있는 요청은 몇 개까지', async () => {
    const ip = { 'cf-connecting-ip': '203.0.113.7' }
    const results = []
    for (let i = 0; i < 11; i++) results.push((await client(ip).post('/api/auth/qr')).status)
    expect(results).toEqual([...Array(10).fill(200), 429])
    // IPv6는 앞 64비트가 같으면 한 곳으로 센다
    const v6 = (n: number) => ({ 'cf-connecting-ip': `2001:db8:1:2::${n.toString(16)}` })
    const six = []
    for (let i = 0; i < 11; i++) six.push((await client(v6(i + 1)).post('/api/auth/qr')).status)
    expect(six.at(-1)).toBe(429)
  })
})

describe('모든 경로', () => {
  test('로그인 안 하면 health·login·logout·QR 로그인(만들기·기다리기)·데스크톱 앱 받기·업데이트 말고는 전부 401 (새로 추가한 경로가 열린 채로 나가지 않게)', async () => {
    const open = new Set([
      'GET /api/health',
      'POST /api/auth/login',
      'POST /api/auth/link',
      'POST /api/auth/logout',
      'POST /api/auth/qr',
      'POST /api/auth/qr/poll',
      'GET /api/app/mac',
      'GET /api/download/mac',
      'GET /api/download/mac-update',
      'GET /api/app/windows',
      'GET /api/download/windows',
      'GET /api/app/linux',
      'GET /api/download/linux',
    ])
    const holes: string[] = []
    let checked = 0
    for (const r of app.routes) {
      if (!r.path.startsWith('/api/') && !r.path.startsWith('/hls/')) continue
      const key = `${r.method} ${r.path}`
      if (open.has(key)) continue
      const path = r.path.replace(/:[^/]+/g, '1').replace(/\*/g, 'x')
      const hasBody = r.method !== 'GET' && r.method !== 'HEAD'
      const res = await fetch(base + path, {
        method: r.method,
        headers: hasBody ? { 'content-type': 'application/json' } : {},
        body: hasBody ? '{}' : undefined,
      })
      checked++
      if (res.status !== 401) holes.push(`${key} → ${res.status}`)
    }
    expect(holes).toEqual([])
    expect(checked).toBeGreaterThan(20)
  })
})

describe('HLS', () => {
  test('내 큐 스트림만 들을 수 있다 (남의 큐 id를 알아도 404)', async () => {
    const a = await admin.post('/api/admin/users', { username: `owner-${suffix}` })
    const b = await admin.post('/api/admin/users', { username: `other-${suffix}` })
    const owner = client()
    const other = client()
    await owner.login(`owner-${suffix}`, a.data.password)
    await other.login(`other-${suffix}`, b.data.password)

    const u = (await userById(a.data.user.id))!
    await addToQueue(u, [9001], 'replace')
    while (await workOnce()) {}
    const s = await stateFor(u)
    expect(s.playlistUrl).toBeTruthy()

    const mine = await owner.get(s.playlistUrl!)
    expect(mine.status).toBe(200)
    expect(mine.data).toContain('#EXTM3U')
    expect((await other.get(s.playlistUrl!)).status).toBe(404)
    expect((await client().get(s.playlistUrl!)).status).toBe(401)

    const seg = String(mine.data).split('\n').find((l: string) => l.includes('.m4s'))!
    const res = await fetch(base + seg, { headers: { cookie: owner.cookie } })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toStartWith('private') // 공유 캐시(Cloudflare)에 안 남게
    const plRes = await fetch(base + s.playlistUrl!, { headers: { cookie: owner.cookie } })
    expect(plRes.headers.get('cache-control')).toStartWith('private')
    const init = String(mine.data).match(/URI="([^"]+)"/)?.[1]
    if (init) expect((await fetch(base + init, { headers: { cookie: owner.cookie } })).headers.get('cache-control')).toStartWith('private')
  })
})

describe('곡 음원 고치기', () => {
  test('영상 직접 지정은 관리자만 (모두가 같이 듣는 음원), 다시 받기는 누구나 하되 받아 둔 곡은 그대로', async () => {
    const made = await admin.post('/api/admin/users', { username: `fixer-${suffix}` })
    const friend = client()
    await friend.login(`fixer-${suffix}`, made.data.password)
    const u = (await userById(made.data.user.id))!
    await addToQueue(u, [9001], 'replace')
    while (await workOnce()) {}
    const first = (await stateFor(u)).items[0]!
    expect(first.status).toBe('ready')
    const path = `/api/tracks/${first.trackId}`
    const activeJobs = () =>
      db.select().from(jobs).where(and(eq(jobs.trackId, first.trackId), inArray(jobs.status, ['queued', 'running'])))

    // 받아 둔 곡에 '다시 받기': 그대로 둔다 (다시 받으면 듣고 있는 사람의 스트림이 어긋난다)
    expect((await friend.post(`${path}/retry`)).status).toBe(200)
    expect((await stateFor(u)).items[0]).toMatchObject({ status: 'ready', rev: first.rev })
    expect(await activeJobs()).toHaveLength(0)

    const videoId = 'manualFix01'
    expect((await client().put(`${path}/source`, { videoId })).status).toBe(401)
    expect((await friend.put(`${path}/source`, { videoId })).status).toBe(403)
    expect(await activeJobs()).toHaveLength(0)

    expect((await admin.put(`${path}/source`, { videoId })).status).toBe(200)
    expect((await stateFor(u)).items[0]!.status).toBe('pending')
    while (await workOnce()) {}
    expect((await stateFor(u)).items[0]).toMatchObject({ status: 'ready', rev: first.rev + 1 })
  })
})
