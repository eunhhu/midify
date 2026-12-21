import { and, eq, inArray, ne, notInArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, jobs, queues, tracks } from '../db/schema.ts'

/** offline: 기기에 저장하려고 미리 받는 곡 (routes/offline.ts). 재생에 필요한 곡이 늘 먼저 */
export const PRIORITY = { now: 0, next: 10, normal: 100, offline: 200 } as const

/** 커서(지금 곡)부터 이만큼만 미리 받는다. 200곡짜리 플레이리스트를 넣어도 한꺼번에 다 받지 않음 */
export const PREFETCH_AHEAD = 4

/** 아직 준비 안 된 트랙만 작업 큐에 넣는다. 이미 대기 중이면 우선순위만 올린다. 실패한 곡은 수동 재시도만. 올린 곡은 받을 곳이 없다 (변환 중이어도 넣지 않는다) */
export async function enqueueIngest(trackIds: number[], priority: number = PRIORITY.normal) {
  const ids = [...new Set(trackIds)]
  if (ids.length === 0) return
  await db
    .insert(assets)
    .values(ids.map((trackId) => ({ trackId })))
    .onConflictDoNothing()

  const notReady = await db
    .select({ trackId: assets.trackId })
    .from(assets)
    .innerJoin(tracks, eq(tracks.id, assets.trackId))
    .where(and(inArray(assets.trackId, ids), notInArray(assets.status, ['ready', 'failed']), ne(tracks.source, 'upload')))
  const todo = notReady.map((r) => r.trackId)
  if (todo.length === 0) return

  await db
    .insert(jobs)
    .values(todo.map((trackId) => ({ trackId, priority })))
    .onConflictDoNothing()
  await db
    .update(jobs)
    .set({ priority: sql`least(${jobs.priority}, ${priority})` })
    .where(and(inArray(jobs.trackId, todo), eq(jobs.status, 'queued')))
}

/** 큐의 커서 주변(지금 곡 + 다음 몇 곡)을 받게 한다 */
export async function ensureWindow(trackIds: number[], cursor: number) {
  const at = Math.max(0, Math.min(cursor, trackIds.length - 1))
  const now = trackIds[at]
  if (now !== undefined) await enqueueIngest([now], PRIORITY.now)
  await enqueueIngest(trackIds.slice(at + 1, at + 1 + PREFETCH_AHEAD), PRIORITY.next)
}

/** 누군가의 큐에서 지금 곡 근처(바로 앞 곡 ~ 미리 받는 곡)에 있는 곡: 지우거나 바꿔 끼우지 않는다 */
export async function nearCursorTrackIds(): Promise<Set<number>> {
  const ids = new Set<number>()
  for (const q of await db.select({ ids: queues.trackIds, cursor: queues.cursorIndex }).from(queues)) {
    for (const id of q.ids.slice(Math.max(0, q.cursor - 1), q.cursor + 1 + PREFETCH_AHEAD)) ids.add(id)
  }
  return ids
}

/** 실패한 트랙을 다시 시도 (수동 재시도, 소스 수동 지정 후) */
export async function requeue(trackId: number, priority: number = PRIORITY.now) {
  // 올린 곡은 다시 받을 곳이 없다: 지운 곡·변환 실패한 곡에 '다시 시도'를 눌러도 그대로
  const [t] = await db.select({ source: tracks.source }).from(tracks).where(eq(tracks.id, trackId))
  if (t?.source === 'upload') return
  await db
    .insert(assets)
    .values({ trackId, status: 'pending' })
    .onConflictDoUpdate({ target: assets.trackId, set: { status: 'pending', error: null, updatedAt: new Date() } })
  await db.insert(jobs).values({ trackId, priority }).onConflictDoNothing()
}
