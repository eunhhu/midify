/**
 * 추천 평가: 내 기록을 시간순으로 되짚으며, 한 곡을 가리고 '그 직전까지의 기록'만으로 추천했을 때
 * 실제로 다음에 들은 곡이 추천 상위 10곡 안에 있었나 (leave-one-out, 자동 재생과 같은 모양으로).
 *
 *  - 세션: 앞 곡과 30분 넘게 떨어지면 새 세션
 *  - 정답: 세션의 두 번째 곡부터, 실제로 들은 곡 (끝까지 들었거나 절반 넘게)
 *  - 시드: 같은 세션에서 바로 앞 곡들 (최근 3곡, 최근 것부터) — 자동 재생이 큐 끝 3곡을 시드로 쓰는 것처럼
 *  - 제외: 같은 세션에서 앞서 들은 곡 (큐에 있던 곡)
 *  - asOf: 바로 앞 곡이 기록된 직후. 추천은 그 전 기록만 본다
 *
 * 읽기만 한다 (plays를 고치지 않는다).
 */
import { asc, eq } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { plays, tracks } from '../../src/db/schema.ts'
import { keyOf } from '../../src/library/tracks.ts'
import { recommend } from '../../src/discover/recommend.ts'
import type { User } from '../../src/users.ts'

const SESSION_GAP_MS = 30 * 60_000
const RECENT_MS = 3 * 3_600_000

interface Row {
  trackId: number
  key: number
  artist: string
  at: Date
  listenedSec: number
  completed: boolean
  durationMs: number | null
}

export interface Holdout {
  /** 정답 곡 키 */
  target: number
  seeds: number[]
  exclude: number[]
  asOf: Date
  /** 추천이 원래 낼 수 없는 정답 (세션 안에서 이미 들었거나 3시간 안에 들은 곡: 일부러 빼는 곡) */
  reachable: boolean
  /** asOf 전에 들은 적 있는 곡 (trackId) */
  known: Set<number>
  /** 정답이 처음 듣는 곡 */
  targetNew: boolean
}

const listened = (r: Row) => r.completed || (r.durationMs ? r.listenedSec >= r.durationMs / 2000 : r.listenedSec >= 90)

export async function holdouts(userId: number, opts: { from?: Date; max?: number } = {}): Promise<Holdout[]> {
  const rows: Row[] = await db
    .select({
      trackId: plays.trackId,
      itunesId: tracks.itunesId,
      id: tracks.id,
      artist: tracks.artist,
      at: plays.playedAt,
      listenedSec: plays.listenedSec,
      completed: plays.completed,
      durationMs: tracks.durationMs,
    })
    .from(plays)
    .innerJoin(tracks, eq(tracks.id, plays.trackId))
    .where(eq(plays.userId, userId))
    .orderBy(asc(plays.playedAt), asc(plays.id))
    .then((rs) => rs.map((r) => ({ ...r, key: keyOf(r) })))

  const out: Holdout[] = []
  const known = new Set<number>()
  let session: Row[] = []
  for (const [i, r] of rows.entries()) {
    const prev = rows[i - 1]
    if (!prev || r.at.getTime() - prev.at.getTime() > SESSION_GAP_MS) session = []
    if (prev) known.add(prev.trackId)
    if (session.length && listened(r) && (!opts.from || r.at >= opts.from)) {
      const asOf = new Date(prev!.at.getTime() + 1)
      const inSession = new Set(session.map((s) => s.trackId))
      let recent = false
      for (let j = i - 1; j >= 0 && asOf.getTime() - rows[j]!.at.getTime() < RECENT_MS; j--) if (rows[j]!.trackId === r.trackId) recent = true
      out.push({
        target: r.key,
        seeds: session.slice(-3).reverse().map((s) => s.trackId),
        exclude: session.map((s) => s.trackId),
        asOf,
        reachable: !inSession.has(r.trackId) && !recent,
        known: new Set(known),
        targetNew: !known.has(r.trackId),
      })
    }
    session.push(r)
  }
  if (opts.max && out.length > opts.max) {
    // 기간 전체에서 고르게
    const step = out.length / opts.max
    return Array.from({ length: opts.max }, (_, k) => out[Math.floor(k * step)]!)
  }
  return out
}

export interface Metrics {
  n: number
  nReachable: number
  nNew: number
  /** 정답이 처음 듣는 곡일 때 상위 10곡 안 (새 곡을 맞혔나) */
  hit10New: number
  /** 정답이 들어 본 곡일 때 상위 10곡 안 */
  hit10Known: number
  /** 정답이 상위 10곡 안 */
  hit10: number
  /** 원래 낼 수 있는 정답만 셌을 때 */
  hit10Reachable: number
  mrr: number
  /** 추천 10곡 중 처음 듣는 곡 비율 */
  newShare: number
  /** 추천 10곡의 서로 다른 아티스트 수 (평균) */
  artists: number
  /** 추천 목록 길이 (평균) */
  len: number
}

export async function evaluate(user: User, hs: Holdout[], limit = 10): Promise<Metrics> {
  let hit = 0
  let hitR = 0
  let nR = 0
  let hitNew = 0
  let nNew = 0
  let hitKnown = 0
  let rr = 0
  let fresh = 0
  let artistSum = 0
  let lenSum = 0
  for (const h of hs) {
    // 자동 재생처럼: 큐(같은 세션에서 앞서 들은 곡)는 제외하고, 큐 끝 아티스트는 덜
    const recs = await recommend(user, { seeds: h.seeds, exclude: h.exclude, recent: h.exclude.slice(-10), limit, asOf: h.asOf })
    const rank = recs.findIndex((r) => r.itunesId === h.target)
    if (rank >= 0) {
      hit++
      rr += 1 / (rank + 1)
    }
    if (h.reachable) {
      nR++
      if (rank >= 0) hitR++
    }
    if (h.targetNew) {
      nNew++
      if (rank >= 0) hitNew++
    } else if (rank >= 0) hitKnown++
    if (recs.length) fresh += recs.filter((r) => r.trackId === null || !h.known.has(r.trackId)).length / recs.length
    artistSum += new Set(recs.map((r) => r.artist)).size
    lenSum += recs.length
  }
  const n = hs.length || 1
  return {
    n: hs.length,
    nReachable: nR,
    nNew,
    hit10New: nNew ? hitNew / nNew : 0,
    hit10Known: hs.length - nNew ? hitKnown / (hs.length - nNew) : 0,
    hit10: hit / n,
    hit10Reachable: nR ? hitR / nR : 0,
    mrr: rr / n,
    newShare: fresh / n,
    artists: artistSum / n,
    len: lenSum / n,
  }
}

export interface Variant {
  name: string
  /** 이 변형으로 바꾼다 (추천 모듈의 스위치) */
  apply: () => void
}

/** 변형마다 같은 정답 묶음으로 잰다. 표 한 줄 = 변형 하나 (여러 사용자를 정답 수로 가중 평균) */
export async function compare(cases: { user: User; holdouts: Holdout[] }[], variants: Variant[]) {
  const table: Record<string, Record<string, string | number>> = {}
  for (const v of variants) {
    v.apply()
    const all: Metrics[] = []
    for (const c of cases) all.push(await evaluate(c.user, c.holdouts))
    const n = all.reduce((a, m) => a + m.n, 0) || 1
    const avg = (k: keyof Metrics) => all.reduce((a, m) => a + m[k] * m.n, 0) / n
    const nR = all.reduce((a, m) => a + m.nReachable, 0) || 1
    const nNew = all.reduce((a, m) => a + m.nNew, 0)
    table[v.name] = {
      정답수: n,
      'hit@10': pct(avg('hit10')),
      'hit@10 (낼 수 있는 정답)': pct(all.reduce((a, m) => a + m.hit10Reachable * m.nReachable, 0) / nR),
      'hit@10 들어 본 정답': pct(all.reduce((a, m) => a + m.hit10Known * (m.n - m.nNew), 0) / (n - nNew || 1)),
      'hit@10 새 정답': pct(all.reduce((a, m) => a + m.hit10New * m.nNew, 0) / (nNew || 1)),
      MRR: avg('mrr').toFixed(3),
      '처음 듣는 곡': pct(avg('newShare')),
      '아티스트 수': avg('artists').toFixed(1),
      '목록 길이': avg('len').toFixed(1),
    }
  }
  return table
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`
