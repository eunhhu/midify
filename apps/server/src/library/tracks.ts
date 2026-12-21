/**
 * 곡 키: 클라이언트가 곡을 가리키는 숫자 (응답·요청의 itunesId 칸). 서버가 tracks 행(trackId)으로 바꾼다.
 * - iTunes 곡: iTunes id (양수). DB에 아직 없어도 된다 (검색·차트 결과) → 처음 쓸 때 iTunes에서 받아 넣는다
 * - YouTube 곡: -trackId (음수). YouTube 곡은 검색할 때 DB에 넣으므로 늘 trackId가 있다
 * - 올린 곡: 이것도 -trackId. 들을 수 있는 사람(library/uploads.ts)이 부를 때만 풀린다 (누구인지 안 주면 안 풀린다)
 * 필드 이름이 itunesId인 건 예전 클라이언트(특히 이미 깔린 맥 앱)와 그대로 맞물리게 하려고다. 출처는 source로 구분한다.
 * 이미 DB에 있는 곡은 iTunes를 다시 부르지 않는다 (레이트 리밋 절약).
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { assets, tracks, type TrackSource } from '../db/schema.ts'
import { lookup, type ItunesTrack } from '../sources/itunes.ts'
import type { YoutubeSong } from '../sources/youtube-song.ts'
import { blockedUploads } from './uploads.ts'

export type ItemStatus = 'pending' | 'matching' | 'downloading' | 'processing' | 'ready' | 'failed'
export type { TrackSource }

export interface TrackSummary {
  /** DB에 아직 없으면 null (검색·차트 결과) */
  trackId: number | null
  /** 곡 키 (위 설명): iTunes 곡은 iTunes id, YouTube 곡은 -trackId */
  itunesId: number
  /** 메타데이터 출처. youtube면 화면에 뱃지 (아티스트·앨범 화면이 없다) */
  source: TrackSource
  title: string
  artist: string
  album: string | null
  durationMs: number | null
  artworkUrl: string | null
  /** 서버 캐시 상태. null = 한 번도 요청 안 됨 */
  status: ItemStatus | null
}

type TrackRow = typeof tracks.$inferSelect

/** tracks 행 → 곡 키 */
export const keyOf = (t: Pick<TrackRow, 'id' | 'itunesId'>) => t.itunesId ?? -t.id

export const summaryOf = (t: TrackRow, status: ItemStatus | null): TrackSummary => ({
  trackId: t.id,
  itunesId: keyOf(t),
  source: t.source,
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
      source: 'itunes' as const,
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
  return new Map(saved.map((r) => [r.itunesId!, r.id]))
}

/** YouTube 검색 결과 → tracks (videoId 기준). 같은 영상이면 다듬은 이름·썸네일만 새로 */
export async function upsertYoutube(items: YoutubeSong[]): Promise<Map<string, number>> {
  if (items.length === 0) return new Map()
  // 같은 영상을 넣는 검색 둘이 겹쳐도 서로 기다리다 막히지(deadlock) 않게 늘 같은 순서로
  const unique = [...new Map(items.map((i) => [i.videoId, i])).values()].sort((a, b) => (a.videoId < b.videoId ? -1 : 1))
  const saved = await db
    .insert(tracks)
    .values(
      unique.map((i) => ({
        source: 'youtube' as const,
        videoId: i.videoId,
        title: i.title,
        artist: i.artist,
        durationMs: i.durationMs,
        artworkUrl: i.artworkUrl,
      })),
    )
    .onConflictDoUpdate({
      target: tracks.videoId,
      set: { title: sql`excluded.title`, artist: sql`excluded.artist`, durationMs: sql`excluded.duration_ms`, artworkUrl: sql`excluded.artwork_url` },
    })
    .returning({ id: tracks.id, videoId: tracks.videoId })
  return new Map(saved.map((r) => [r.videoId!, r.id]))
}

/** 곡 키들 → trackId들 (입력 순서 유지, 못 찾은 건 빠짐). DB에 없는 iTunes 곡만 iTunes 조회 */
export async function ensureTracks(keys: number[], user?: { id: number }): Promise<number[]> {
  return (await resolveTracks(keys, user)).filter((id): id is number => id !== undefined)
}

/** ensureTracks와 같지만 입력과 같은 길이로, 못 찾은 자리는 undefined (목록의 n번째 곡 → 큐 위치 계산용) */
export async function resolveTracks(keys: number[], user?: { id: number }): Promise<(number | undefined)[]> {
  const itunesIds = [...new Set(keys.filter((k) => k > 0))]
  const youtubeIds = [...new Set(keys.filter((k) => k < 0).map((k) => -k))]
  const map = new Map<number, number>() // 곡 키 → trackId
  if (itunesIds.length) {
    const existing = await db.select({ id: tracks.id, itunesId: tracks.itunesId }).from(tracks).where(inArray(tracks.itunesId, itunesIds))
    for (const r of existing) map.set(r.itunesId!, r.id)
    const missing = itunesIds.filter((id) => !map.has(id))
    if (missing.length) {
      const meta = await lookup(missing)
      for (const [itunesId, id] of await upsertItunes([...meta.values()])) map.set(itunesId, id)
    }
  }
  if (youtubeIds.length) {
    // 음수 키는 YouTube 곡과 올린 곡만 (iTunes 곡은 iTunes id 하나로만 가리킨다). 올린 곡은 그 사람이 들을 수 있을 때만
    const rows = await db
      .select({ id: tracks.id, source: tracks.source })
      .from(tracks)
      .where(and(inArray(tracks.id, youtubeIds), inArray(tracks.source, user ? ['youtube', 'upload'] : ['youtube'])))
    const blocked = user ? await blockedUploads(user.id, rows.filter((r) => r.source === 'upload').map((r) => r.id)) : new Set<number>()
    for (const r of rows) if (!blocked.has(r.id)) map.set(-r.id, r.id)
  }
  return keys.map((k) => map.get(k))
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
