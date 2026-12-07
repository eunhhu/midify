/**
 * 추천 평가 (실제 기록, 읽기만): 한 사용자의 재생 기록으로 leave-one-out (test/eval/harness.ts).
 *
 *   DATABASE_URL=… bun scripts/eval-recommend.ts <사용자 id 또는 identity> [--days 30] [--max 300]
 *
 * 외부망은 막는다: iTunes·YouTube Music·차트 재료는 실패로 빠지고, 내 기록에서 나오는 신호만 잰다
 * (추천을 수백 번 부르면 iTunes 분당 한도를 금방 넘고, 캐시가 데워진 뒤에 도는 변형이 유리해지므로).
 * plays를 고치지 않지만, 운영 DB엔 붙이지 말고 사본에 쓸 것. 결과는 숫자(비율)만 찍는다.
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const who = args.find((a) => !a.startsWith('--'))
const flag = (name: string, fallback: number) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? Number(args[i + 1]) : fallback
}
if (!who) {
  console.error('사용: bun scripts/eval-recommend.ts <사용자 id 또는 identity> [--days 30] [--max 300]')
  process.exit(2)
}

// src 모듈은 import할 때 env를 읽으므로 먼저 정한다
process.env.MEDIA_DIR = await mkdtemp(join(tmpdir(), 'midify-eval-'))
const realFetch = globalThis.fetch
globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init)
    throw new Error(`[eval] 외부망 막음: ${url.host}`)
  },
  { preconnect: realFetch.preconnect },
) as typeof fetch
console.warn = () => {} // 막힌 외부망 경고는 생략

const { pg } = await import('../src/db/client.ts')
const { userById, userByIdentity } = await import('../src/users.ts')
const { compare, holdouts } = await import('../test/eval/harness.ts')
const { variants } = await import('../test/eval/variants.ts')

const user = /^\d+$/.test(who) ? await userById(Number(who)) : await userByIdentity(who)
if (!user) {
  console.error('그런 사용자가 없다')
  process.exit(1)
}
const [row] = await pg`select max(played_at) as last from plays where user_id = ${user.id}`
const last = row?.last as Date | null | undefined
if (!last) {
  console.error('재생 기록이 없다')
  process.exit(1)
}
const from = new Date(new Date(last).getTime() - flag('days', 30) * 86_400_000)
const hs = await holdouts(user.id, { from, max: flag('max', 300) })
console.log(`정답 ${hs.length} (낼 수 있는 정답 ${hs.filter((h) => h.reachable).length}), 최근 ${flag('days', 30)}일`)
if (hs.length) console.table(await compare([{ user, holdouts: hs }], variants()))
await pg.end({ timeout: 5 })
process.exit(0)
