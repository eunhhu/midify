import { desc, eq } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { likes, plays } from '../db/schema.ts'
import { recentlyAutoAdded, recommend, rememberAutoAdded, type Recommendation } from '../discover/recommend.ts'
import { RateLimitedError } from '../sources/http.ts'
import type { User } from '../users.ts'
import { addToQueue, queueFor, stateFor, type QueueState } from './service.ts'

/** 남은 곡이 이보다 적으면 자동 재생이 추천곡을 붙인다 */
const LOW_WATER = 3

/**
 * 자동 재생: 큐 끝에 가까워지면 마지막 곡들을 시드로 추천곡 3개를 이어 붙인다.
 * 클라이언트가 곡 경계마다 부르지만, 서버가 남은 곡 수·설정을 보고 판단하므로 여러 번 불러도 안전.
 */
export async function autofill(user: User) {
  const q = await queueFor(user)
  const remaining = q.trackIds.length - 1 - q.cursorIndex
  if (q.trackIds.length === 0 || remaining >= LOW_WATER) return { added: 0, state: await stateFor(user) }
  // 큐 끝이 가까운데 안 붙인 이유를 남긴다 (곡이 안 넘어간다는 제보를 볼 때)
  const why = (added: number, note = '') =>
    console.log(`[autofill] user=${user.id} remaining=${remaining} autoplay=${user.settings.autoplay} repeat=${user.settings.repeat} added=${added}${note}`)
  // 반복 중엔 큐가 처음으로 돌아가니 붙이지 않는다 (자동 재생을 끄면 '큐만 재생')
  if (!user.settings.autoplay || user.settings.repeat !== 'off') {
    why(0)
    return { added: 0, state: await stateFor(user) }
  }
  // 큐 끝 곡들의 아티스트와 최근에 자동 재생이 붙였던 곡은 덜 (한 아티스트로만 흘러가거나 날마다 같은 곡만 붙지 않게)
  const recs = await recommend(user, {
    seeds: q.trackIds.slice(-3).reverse(),
    exclude: q.trackIds,
    recent: q.trackIds.slice(-10),
    avoid: recentlyAutoAdded(user.id),
    limit: 6,
  })
  // 받기에 실패한 곡은 저절로 다시 받지 않는다: 붙이면 재생이 그 곡에서 멈춘다
  const usable = recs.filter((r) => r.status !== 'failed')
  const pick = usable.slice(0, LOW_WATER)
  if (pick.length === 0) {
    why(0, ` (추천 ${recs.length}곡 중 붙일 곡 없음)`)
    return { added: 0, state: await stateFor(user) }
  }
  let state: QueueState
  let added = pick
  try {
    state = await addToQueue(user, pick.map((r) => r.itunesId), 'append')
  } catch (e) {
    if (!(e instanceof RateLimitedError)) throw e
    // 처음 보는 곡은 iTunes에 물어봐야 붙일 수 있다: 검색 등으로 요청이 몰려 있으면 이미 아는 곡으로만 붙인다
    const known = usable.filter((r) => r.trackId !== null).slice(0, LOW_WATER)
    if (known.length === 0) {
      why(0, ' (iTunes 요청 몰림)')
      throw e // 429: 클라이언트가 조금 뒤 다시 묻는다
    }
    state = await addToQueue(user, known.map((r) => r.itunesId), 'append')
    added = known
  }
  rememberAutoAdded(user.id, added.map((r) => r.itunesId))
  // 못 찾은 곡은 addToQueue가 조용히 빼므로 실제로 늘어난 수를 센다
  const n = Math.max(0, state.items.length - q.trackIds.length)
  why(n)
  return { added: n, state }
}

/** 홈 추천: 최근 들은 곡 + 좋아요를 시드로 */
export async function homeRecommendations(user: User, limit = 12): Promise<Recommendation[]> {
  const recent = await db
    .select({ trackId: plays.trackId })
    .from(plays)
    .where(eq(plays.userId, user.id))
    .orderBy(desc(plays.playedAt))
    .limit(20)
  const liked = await db
    .select({ trackId: likes.trackId })
    .from(likes)
    .where(eq(likes.userId, user.id))
    .orderBy(desc(likes.createdAt))
    .limit(3)
  const seeds = [...new Set([...recent.map((r) => r.trackId).slice(0, 5), ...liked.map((l) => l.trackId)])]
  return recommend(user, { seeds, limit })
}
