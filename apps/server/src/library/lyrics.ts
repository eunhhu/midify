import { eq } from 'drizzle-orm'
import { db } from '../db/client.ts'
import { lyrics, tracks } from '../db/schema.ts'
import { findLyrics } from '../sources/lrclib.ts'

export interface LyricsResult {
  found: boolean
  synced: string | null
  plain: string | null
  instrumental: boolean
}

/** 싱크 가사가 없던 결과(못 찾음·일반 가사만)는 이 기간이 지나면 다시 찾아본다 (LRCLIB은 계속 늘어남) */
const RETRY_MS = 7 * 86_400_000

/** DB 캐시 → 없으면 LRCLIB. 없음도 캐시한다. 인제스트가 끝나면 미리 불러둔다(재생 화면에서 바로 보이게) */
export async function ensureLyrics(trackId: number): Promise<LyricsResult | null> {
  const [cached] = await db.select().from(lyrics).where(eq(lyrics.trackId, trackId))
  const complete = cached && (cached.synced || cached.instrumental)
  if (cached && (complete || Date.now() - cached.fetchedAt.getTime() < RETRY_MS)) {
    return { found: cached.found, synced: cached.synced, plain: cached.plain, instrumental: cached.instrumental }
  }

  const [tr] = await db.select().from(tracks).where(eq(tracks.id, trackId))
  if (!tr) return null
  const durationSec = tr.durationMs ? tr.durationMs / 1000 : null
  const found = await findLyrics([
    { title: tr.title, artist: tr.artist, album: tr.album, durationSec },
    ...(tr.altTitle || tr.altArtist ? [{ title: tr.altTitle ?? tr.title, artist: tr.altArtist ?? tr.artist, album: null, durationSec }] : []),
  ])
  const row = {
    trackId: tr.id,
    found: !!found,
    synced: found?.synced ?? null,
    plain: found?.plain ?? null,
    instrumental: found?.instrumental ?? false,
  }
  await db
    .insert(lyrics)
    .values(row)
    .onConflictDoUpdate({ target: lyrics.trackId, set: { ...row, fetchedAt: new Date() } })
  return { found: row.found, synced: row.synced, plain: row.plain, instrumental: row.instrumental }
}
