/**
 * LRCLIB (키 없음) 가사 조회. https://lrclib.net/docs
 * 1) /api/get 정확 조회(제목·아티스트·앨범·길이) → 2) /api/search 후 길이가 가장 가까운 것.
 */
import { getJson, HttpError } from './http.ts'

export interface Lyrics {
  synced: string | null
  plain: string | null
  instrumental: boolean
}

interface LrcRecord {
  id: number
  trackName: string
  artistName: string
  albumName: string | null
  duration: number
  instrumental: boolean
  plainLyrics: string | null
  syncedLyrics: string | null
}

const BASE = 'https://lrclib.net/api'

const toLyrics = (r: LrcRecord): Lyrics => ({
  synced: r.syncedLyrics,
  plain: r.plainLyrics,
  instrumental: r.instrumental,
})

export interface LyricsQuery {
  title: string
  artist: string
  album?: string | null
  durationSec?: number | null
}

/**
 * 여러 표기(한글 → 영문)로 차례로 찾는다. 싱크 가사(또는 연주곡 표시)를 찾으면 바로 끝,
 * 일반 가사만 나오면 기억해 두고 다른 표기로 싱크 가사를 더 찾아본다.
 * (예: '라일락/아이유'는 일반 가사만 있고 'LILAC/IU'에 싱크 가사가 있음)
 */
export async function findLyrics(queries: LyricsQuery[]): Promise<Lyrics | null> {
  let fallback: Lyrics | null = null
  /** 끝낼 만한 결과면 true */
  const take = (r: LrcRecord | undefined): boolean => {
    if (!r) return false
    if (r.syncedLyrics || r.instrumental) return true
    if (r.plainLyrics) fallback ??= toLyrics(r)
    return false
  }

  for (const q of queries) {
    if (q.album && q.durationSec) {
      const url = new URL(`${BASE}/get`)
      url.search = new URLSearchParams({
        track_name: q.title,
        artist_name: q.artist,
        album_name: q.album,
        duration: String(Math.round(q.durationSec)),
      }).toString()
      try {
        const r = await getJson<LrcRecord>(url)
        if (take(r)) return toLyrics(r)
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 404)) throw e
      }
    }

    const url = new URL(`${BASE}/search`)
    url.search = new URLSearchParams({ track_name: q.title, artist_name: q.artist }).toString()
    const results = await getJson<LrcRecord[]>(url)
    const target = q.durationSec
    // 길이가 ±3초 안인 것 중 싱크 가사 우선, 그다음 길이가 가까운 순
    const best = results
      .filter((r) => (r.syncedLyrics || r.plainLyrics || r.instrumental) && (!target || Math.abs(r.duration - target) <= 3))
      .sort(
        (a, b) =>
          Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) ||
          (target ? Math.abs(a.duration - target) - Math.abs(b.duration - target) : 0),
      )[0]
    if (take(best)) return toLyrics(best!)
  }
  return fallback
}
