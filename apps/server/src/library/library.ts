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

/** 나중에 보낸 기록(오프라인)은 이만큼 지난 것까지만 받는다 */
export const PLAY_BACKFILL_DAYS = 60

export async function recordPlay(
  user: User,
  v: { trackId: number; prevTrackId?: number | null; listenedSec: number; completed: boolean; playedAt?: string },
) {
  await db.update(assets).set({ lastAccessAt: new Date() }).where(eq(assets.trackId, v.trackId))
  if (v.listenedSec < MIN_LISTEN_SEC && !v.completed) return false
  // 기기 시계가 조금 빠르면 지금으로. 너무 오래된 건 버린다
  const now = Date.now()
  const at = v.playedAt === undefined ? null : Date.parse(v.playedAt)
  if (at !== null && (!Number.isFinite(at) || at < now - PLAY_BACKFILL_DAYS * 86_400_000)) return false
  const playedAt = at === null ? undefined : new Date(Math.min(at, now))
  if (playedAt) {
    // 오프라인 기록을 보내다 응답만 놓쳐 다시 보낸 것: 같은 곡·같은 때면 한 번만
    const [dup] = await db
      .select({ id: plays.id })
      .from(plays)
      .where(and(eq(plays.userId, user.id), eq(plays.trackId, v.trackId), eq(plays.playedAt, playedAt)))
      .limit(1)
    if (dup) return true
  }
  await db.insert(plays).values({
    userId: user.id,
    trackId: v.trackId,
    prevTrackId: v.prevTrackId ?? null,
    listenedSec: v.listenedSec,
    completed: v.completed,
    ...(playedAt ? { playedAt } : {}),
  })
  return true
}

export interface HistoryItem extends TrackSummary {
  /** 마지막으로 들은 때 (ISO) */
  playedAt: string
  /** 들은 횟수 */
  plays: number
}

/** 재생 기록 다음 쪽 커서 모양: Postgres timestamptz 글자 그대로 ('2026-12-07 03:12:45.123456+00') */
export const HISTORY_CURSOR = '^\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,6})?([+-]\\d{2}(:?\\d{2})?|Z)?$'

/**
 * 재생 기록 (보관함 › 재생 기록, 검색 탭의 '최근 재생'): 곡마다 한 줄, 마지막으로 들은 순.
 * before(앞 쪽의 next)보다 먼저 들은 곡부터 limit개. next는 커서를 µs까지 그대로 돌려준다
 * (JS Date로 바꾸면 ms에서 잘려 쪽 경계의 곡이 두 번 나올 수 있다)
 */
export async function playHistory(user: User, opts: { before?: string; limit?: number } = {}): Promise<{ items: HistoryItem[]; next: string | null }> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 100)
  const rows = [
    ...(await db.execute<{ track_id: number; last: string; n: number }>(sql`
      select track_id, max(played_at)::text as last, count(*)::int as n from plays
      where user_id = ${user.id}
      group by track_id
      ${opts.before ? sql`having max(played_at) < ${opts.before}::timestamptz` : sql``}
      order by max(played_at) desc, track_id desc
      limit ${limit + 1}`)),
  ]
  const page = rows.slice(0, limit)
  const byId = new Map((await summariesByTrackIds(page.map((r) => r.track_id))).map((s) => [s.trackId!, s]))
  const items = page.flatMap((r) => {
    const s = byId.get(r.track_id)
    return s ? [{ ...s, playedAt: new Date(r.last).toISOString(), plays: r.n }] : []
  })
  return { items, next: rows.length > limit ? page[page.length - 1]!.last : null }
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
