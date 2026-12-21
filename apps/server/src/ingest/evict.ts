/**
 * 디스크 캐시 정리 (LRU). MEDIA_MAX_GB를 넘으면 가장 오래 안 들은 곡부터 지운다.
 * 누군가의 큐에서 지금 곡 근처(커서 ~ 커서+PREFETCH_AHEAD)에 있는 곡은 지우지 않는다.
 * 지운 곡은 매칭(sources)은 남기고 assets만 pending으로 돌려서, 다시 들을 때 매칭 없이 바로 받는다.
 */
import { rm } from 'node:fs/promises'
import { and, asc, eq, ne, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, tracks } from '../db/schema.ts'
import { env } from '../env.ts'
import { invalidateTrack, trackDir } from '../hls/store.ts'
import { nearCursorTrackIds } from './jobs.ts'

export async function evictIfNeeded(): Promise<number> {
  if (!env.mediaMaxBytes) return 0
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${assets.sizeBytes}), 0)::bigint` })
    .from(assets)
    .innerJoin(tracks, eq(tracks.id, assets.trackId))
    // 올린 곡은 캐시가 아니다 (지우면 되살릴 곳이 없다): 세지도 지우지도 않는다. 사람마다 총량으로 따로 막는다 (library/uploads.ts)
    .where(and(eq(assets.status, 'ready'), ne(tracks.source, 'upload')))
  let total = Number(row?.total ?? 0)
  if (total <= env.mediaMaxBytes) return 0

  const protectedIds = await nearCursorTrackIds()

  const candidates = await db
    .select({ trackId: assets.trackId, size: assets.sizeBytes })
    .from(assets)
    .innerJoin(tracks, eq(tracks.id, assets.trackId))
    .where(and(eq(assets.status, 'ready'), ne(tracks.source, 'upload')))
    .orderBy(asc(assets.lastAccessAt))
    .limit(500)

  let evicted = 0
  const target = env.mediaMaxBytes * 0.9
  for (const c of candidates) {
    if (total <= target) break
    if (protectedIds.has(c.trackId)) continue
    await rm(trackDir(c.trackId), { recursive: true, force: true })
    invalidateTrack(c.trackId)
    await db
      .update(assets)
      .set({ status: 'pending', sizeBytes: null, updatedAt: new Date() })
      .where(and(eq(assets.trackId, c.trackId), eq(assets.status, 'ready')))
    total -= c.size ?? 0
    evicted++
  }
  if (evicted) console.log(`[cache] evicted ${evicted} tracks, now ${(total / 1e9).toFixed(2)}GB`)
  return evicted
}
