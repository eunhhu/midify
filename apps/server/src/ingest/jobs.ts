import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, jobs } from '../db/schema.ts'

export const PRIORITY = { now: 0, next: 10, normal: 100 } as const

/** 커서(지금 곡)부터 이만큼만 미리 받는다. 200곡짜리 플레이리스트를 넣어도 한꺼번에 다 받지 않음 */
export const PREFETCH_AHEAD = 4

/** 아직 준비 안 된 트랙만 작업 큐에 넣는다. 이미 대기 중이면 우선순위만 올린다. 실패한 곡은 수동 재시도만. */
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
    .where(and(inArray(assets.trackId, ids), notInArray(assets.status, ['ready', 'failed'])))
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

/** 실패한 트랙을 다시 시도 (수동 재시도, 소스 수동 지정 후) */
export async function requeue(trackId: number, priority: number = PRIORITY.now) {
  await db
    .insert(assets)
    .values({ trackId, status: 'pending' })
    .onConflictDoUpdate({ target: assets.trackId, set: { status: 'pending', error: null, updatedAt: new Date() } })
  await db.insert(jobs).values({ trackId, priority }).onConflictDoNothing()
}
