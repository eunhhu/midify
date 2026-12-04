/** 좋아요 · 플레이리스트 · 재생 기록 (사용자별) */
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, likes, playlists, plays, tracks } from '../db/schema.ts'
import type { User } from '../users.ts'
import { ensureTracks, keyOf, summariesByTrackIds, type TrackSummary } from './tracks.ts'

// ---------------------------------------------------------------- 좋아요

/** 좋아요한 곡의 곡 키 (iTunes id, YouTube 곡은 -trackId: library/tracks.ts) */
export async function likedItunesIds(user: User): Promise<number[]> {
  const rows = await db
    .select({ id: tracks.id, itunesId: tracks.itunesId })
    .from(likes)
    .innerJoin(tracks, eq(tracks.id, likes.trackId))
    .where(eq(likes.userId, user.id))
  return rows.map(keyOf)
}

export async function likedTracks(user: User): Promise<TrackSummary[]> {
  const rows = await db
    .select({ trackId: likes.trackId })
    .from(likes)
    .where(eq(likes.userId, user.id))
    .orderBy(desc(likes.createdAt))
  return summariesByTrackIds(rows.map((r) => r.trackId))
}

export async function setLike(user: User, key: number, liked: boolean) {
  const [trackId] = await ensureTracks([key])
  if (trackId === undefined) return false
  if (liked) await db.insert(likes).values({ userId: user.id, trackId }).onConflictDoNothing()
  else await db.delete(likes).where(and(eq(likes.userId, user.id), eq(likes.trackId, trackId)))
  return true
}

// ---------------------------------------------------------------- 플레이리스트

export interface PlaylistInfo {
  id: number
  name: string
  count: number
  /** 커버 모자이크용: 앞쪽 곡들의 서로 다른 아트워크 최대 4개 (같은 앨범이 반복되지 않게) */
  artwork: string[]
  updatedAt: string
}

type PlaylistRow = typeof playlists.$inferSelect

async function infos(rows: PlaylistRow[]): Promise<PlaylistInfo[]> {
  const firstIds = [...new Set(rows.flatMap((r) => r.trackIds.slice(0, 16)))]
  const arts = firstIds.length
    ? await db.select({ id: tracks.id, art: tracks.artworkUrl }).from(tracks).where(inArray(tracks.id, firstIds))
    : []
  const artById = new Map(arts.map((a) => [a.id, a.art]))
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    count: r.trackIds.length,
    artwork: [
      ...new Set(
        r.trackIds
          .slice(0, 16)
          .map((id) => artById.get(id))
          .filter((a): a is string => !!a),
      ),
    ].slice(0, 4),
    updatedAt: r.updatedAt.toISOString(),
  }))
}

export async function listPlaylists(user: User): Promise<PlaylistInfo[]> {
  return infos(await db.select().from(playlists).where(eq(playlists.userId, user.id)).orderBy(desc(playlists.updatedAt)))
}

async function owned(user: User, id: number): Promise<PlaylistRow | null> {
  const [row] = await db
    .select()
    .from(playlists)
    .where(and(eq(playlists.id, id), eq(playlists.userId, user.id)))
  return row ?? null
}

export async function getPlaylist(user: User, id: number) {
  const row = await owned(user, id)
  if (!row) return null
  const [info] = await infos([row])
  return { ...info!, tracks: await summariesByTrackIds(row.trackIds), trackIds: row.trackIds }
}

export async function createPlaylist(user: User, name: string, trackIds: number[] = []) {
  const [row] = await db
    .insert(playlists)
    .values({ userId: user.id, name: name.trim().slice(0, 80) || '새 플레이리스트', trackIds })
    .returning()
  return (await infos([row!]))[0]!
}

export async function updatePlaylist(user: User, id: number, patch: { name?: string }) {
  const row = await owned(user, id)
  if (!row) return null
  await db
    .update(playlists)
    .set({ ...(patch.name ? { name: patch.name.trim().slice(0, 80) } : {}), updatedAt: new Date() })
    .where(eq(playlists.id, id))
  return true
}

export async function deletePlaylist(user: User, id: number) {
  const res = await db
    .delete(playlists)
    .where(and(eq(playlists.id, id), eq(playlists.userId, user.id)))
    .returning({ id: playlists.id })
  return res.length > 0
}

/** 맨 뒤에 (at을 주면 그 자리에: 빼기 되돌리기) */
export async function addToPlaylist(user: User, id: number, keys: number[], at?: number) {
  const row = await owned(user, id)
  if (!row) return null
  const ids = await ensureTracks(keys)
  const seen = new Set(row.trackIds)
  const fresh = ids.filter((t) => !seen.has(t) && (seen.add(t), true)) // 이미 있는 곡·입력 안 중복 모두 제거
  const pos = at === undefined ? row.trackIds.length : Math.min(Math.max(at, 0), row.trackIds.length)
  const next = [...row.trackIds.slice(0, pos), ...fresh, ...row.trackIds.slice(pos)]
  await db.update(playlists).set({ trackIds: next, updatedAt: new Date() }).where(eq(playlists.id, id))
  return next.length - row.trackIds.length
}

/** 끌어서 순서 바꾸기 */
export async function moveInPlaylist(user: User, id: number, from: number, to: number) {
  const row = await owned(user, id)
  if (!row) return null
  if (from >= row.trackIds.length || to >= row.trackIds.length) return false
  const next = [...row.trackIds]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  await db.update(playlists).set({ trackIds: next, updatedAt: new Date() }).where(eq(playlists.id, id))
  return true
}

export async function removeFromPlaylist(user: User, id: number, index: number) {
  const row = await owned(user, id)
  if (!row) return null
  const next = row.trackIds.filter((_, i) => i !== index)
  await db.update(playlists).set({ trackIds: next, updatedAt: new Date() }).where(eq(playlists.id, id))
  return true
}

// ---------------------------------------------------------------- 재생 기록

/** 30초 이상 들었거나 끝까지 들었을 때만 기록 (건너뛰기는 트렌딩·추천에 안 넣음) */
export const MIN_LISTEN_SEC = 30

export async function recordPlay(
  user: User,
  v: { trackId: number; prevTrackId?: number | null; listenedSec: number; completed: boolean },
) {
  await db.update(assets).set({ lastAccessAt: new Date() }).where(eq(assets.trackId, v.trackId))
  if (v.listenedSec < MIN_LISTEN_SEC && !v.completed) return false
  await db.insert(plays).values({
    userId: user.id,
    trackId: v.trackId,
    prevTrackId: v.prevTrackId ?? null,
    listenedSec: v.listenedSec,
    completed: v.completed,
  })
  return true
}

export async function recentTracks(user: User, limit = 20): Promise<TrackSummary[]> {
  const rows = await db
    .select({ trackId: plays.trackId, last: sql<string>`max(${plays.playedAt})` })
    .from(plays)
    .where(eq(plays.userId, user.id))
    .groupBy(plays.trackId)
    .orderBy(desc(sql`max(${plays.playedAt})`))
    .limit(limit)
  return summariesByTrackIds(rows.map((r) => r.trackId))
}
