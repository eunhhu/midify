import { desc, eq } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { likes, plays } from '../db/schema.ts'
import { recommend, type Recommendation } from '../discover/recommend.ts'
import type { User } from '../users.ts'
import { addToQueue, queueFor, stateFor } from './service.ts'

/** 남은 곡이 이보다 적으면 자동 재생이 추천곡을 붙인다 */
const LOW_WATER = 3

/**
 * 자동 재생: 큐 끝에 가까워지면 마지막 곡들을 시드로 추천곡 3개를 이어 붙인다.
 * 클라이언트가 곡 경계마다 부르지만, 서버가 남은 곡 수·설정을 보고 판단하므로 여러 번 불러도 안전.
 */
export async function autofill(user: User) {
  const q = await queueFor(user)
  const remaining = q.trackIds.length - 1 - q.cursorIndex
  // 반복 중엔 큐가 처음으로 돌아가니 붙이지 않는다 (자동 재생을 끄면 '큐만 재생')
  if (!user.settings.autoplay || user.settings.repeat !== 'off' || q.trackIds.length === 0 || remaining >= LOW_WATER) {
    return { added: 0, state: await stateFor(user) }
  }
  const recs = await recommend(user, { seeds: q.trackIds.slice(-3).reverse(), exclude: q.trackIds, limit: 6 })
  const pick = recs.slice(0, LOW_WATER)
  if (pick.length === 0) return { added: 0, state: await stateFor(user) }
  return { added: pick.length, state: await addToQueue(user, pick.map((r) => r.itunesId), 'append') }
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
