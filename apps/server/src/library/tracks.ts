/**
 * 곡 = iTunes id 기준. 클라이언트는 항상 iTunesId로 말하고, 서버가 tracks 행(trackId)으로 바꾼다.
 * 이미 DB에 있는 곡은 iTunes를 다시 부르지 않는다 (레이트 리밋 절약).
 */
import { inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, tracks } from '../db/schema.ts'
import { lookup, type ItunesTrack } from '../sources/itunes.ts'

export type ItemStatus = 'pending' | 'matching' | 'downloading' | 'processing' | 'ready' | 'failed'

export interface TrackSummary {
  /** DB에 아직 없으면 null (검색·차트 결과) */
  trackId: number | null
  itunesId: number
  title: string
  artist: string
  album: string | null
  durationMs: number | null
  artworkUrl: string | null
  /** 서버 캐시 상태. null = 한 번도 요청 안 됨 */
  status: ItemStatus | null
}

type TrackRow = typeof tracks.$inferSelect

export const summaryOf = (t: TrackRow, status: ItemStatus | null): TrackSummary => ({
  trackId: t.id,
  itunesId: t.itunesId,
  title: t.title,
  artist: t.artist,
  album: t.album,
  durationMs: t.durationMs,
  artworkUrl: t.artworkUrl,
  status,
})

/** iTunes 결과 → 요약. DB에 이미 있는 곡이면 trackId·캐시 상태를 붙인다 */
export async function attachKnown(list: Pick<ItunesTrack, 'itunesId' | 'title' | 'artist' | 'album' | 'durationMs' | 'artworkUrl'>[]): Promise<TrackSummary[]> {
  const ids = [...new Set(list.map((t) => t.itunesId))]
  const known = ids.length
    ? await db
        .select({ id: tracks.id, itunesId: tracks.itunesId, status: assets.status })
        .from(tracks)
        .leftJoin(assets, sql`${assets.trackId} = ${tracks.id}`)
        .where(inArray(tracks.itunesId, ids))
    : []
  const byItunes = new Map(known.map((k) => [k.itunesId, k]))
  return list.map((t) => {
    const k = byItunes.get(t.itunesId)
    return {
      trackId: k?.id ?? null,
      itunesId: t.itunesId,
      title: t.title,
      artist: t.artist,
      album: t.album,
      durationMs: t.durationMs,
      artworkUrl: t.artworkUrl,
      status: k ? (k.status ?? 'pending') : null,
    }
  })
}

export async function upsertItunes(items: ItunesTrack[]): Promise<Map<number, number>> {
  if (items.length === 0) return new Map()
  const saved = await db
    .insert(tracks)
    .values(items)
    .onConflictDoUpdate({
      target: tracks.itunesId,
      set: {
        title: sql`excluded.title`,
        artist: sql`excluded.artist`,
        album: sql`excluded.album`,
        genre: sql`excluded.genre`,
        artistId: sql`excluded.artist_id`,
        durationMs: sql`excluded.duration_ms`,
        artworkUrl: sql`excluded.artwork_url`,
        altTitle: sql`excluded.alt_title`,
        altArtist: sql`excluded.alt_artist`,
      },
    })
    .returning({ id: tracks.id, itunesId: tracks.itunesId })
  return new Map(saved.map((r) => [r.itunesId, r.id]))
}

/** iTunes id들 → trackId들 (입력 순서 유지, 못 찾은 건 빠짐). DB에 없는 것만 iTunes 조회 */
export async function ensureTracks(itunesIds: number[]): Promise<number[]> {
  return (await resolveTracks(itunesIds)).filter((id): id is number => id !== undefined)
}

/** ensureTracks와 같지만 입력과 같은 길이로, 못 찾은 자리는 undefined (목록의 n번째 곡 → 큐 위치 계산용) */
export async function resolveTracks(itunesIds: number[]): Promise<(number | undefined)[]> {
  const unique = [...new Set(itunesIds)]
  if (unique.length === 0) return []
  const existing = await db.select({ id: tracks.id, itunesId: tracks.itunesId }).from(tracks).where(inArray(tracks.itunesId, unique))
  const map = new Map(existing.map((r) => [r.itunesId, r.id]))
  const missing = unique.filter((id) => !map.has(id))
  if (missing.length) {
    const meta = await lookup(missing)
    for (const [itunesId, id] of await upsertItunes([...meta.values()])) map.set(itunesId, id)
  }
  return itunesIds.map((id) => map.get(id))
}

/** trackId 목록 → 요약 (순서·중복 유지) */
export async function summariesByTrackIds(ids: number[]): Promise<TrackSummary[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const rows = await db
    .select({ t: tracks, status: assets.status })
    .from(tracks)
    .leftJoin(assets, sql`${assets.trackId} = ${tracks.id}`)
    .where(inArray(tracks.id, unique))
  const byId = new Map(rows.map((r) => [r.t.id, r]))
  return ids.flatMap((id) => {
    const r = byId.get(id)
    return r ? [summaryOf(r.t, r.status ?? null)] : []
  })
}
