/**
 * 국가별 인기 차트: Apple Marketing Tools RSS (키 없음).
 * https://rss.marketingtools.apple.com/api/v2/{country}/music/most-played/{n}/songs.json
 * 곡 id가 iTunes id라서 그대로 큐·좋아요에 쓸 수 있다.
 */
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { env } from '../env.ts'
import { attachKnown, type TrackSummary } from '../library/tracks.ts'
import { artwork } from '../sources/itunes.ts'
import { getJson } from '../sources/http.ts'

export const CHART_COUNTRIES = ['kr', 'us', 'jp', 'gb', 'tw', 'de', 'fr', 'br', 'in', 'au', 'ca', 'mx'] as const
export type ChartCountry = (typeof CHART_COUNTRIES)[number]

export interface ChartEntry extends TrackSummary {
  rank: number
  genre: string | null
  releaseDate: string | null
}

interface RssSong {
  id: string
  name: string
  artistName: string
  artworkUrl100?: string
  releaseDate?: string
  genres?: { name: string }[]
}

type Stored = { at: number; entries: Omit<ChartEntry, 'trackId' | 'status' | 'source'>[] }

/** 1시간마다 새로 받되, 실패하면 마지막으로 받은 것을 쓴다 (RSS가 가끔 502·타임아웃). 디스크에도 둬서 재시작해도 남음 */
const FRESH_MS = 60 * 60_000
const BACKGROUND_WAIT_MS = 2500
const memory = new Map<ChartCountry, Stored>()
const refreshing = new Map<ChartCountry, Promise<Stored>>()
const fileOf = (country: ChartCountry) => join(env.mediaDir, 'cache', 'charts', `${country}.json`)

async function stored(country: ChartCountry): Promise<Stored | null> {
  const hit = memory.get(country)
  if (hit) return hit
  try {
    const disk = (await Bun.file(fileOf(country)).json()) as Stored
    memory.set(country, disk)
    return disk
  } catch {
    return null
  }
}

function refresh(country: ChartCountry): Promise<Stored> {
  const running = refreshing.get(country)
  if (running) return running
  const p = (async () => {
    const json = await getJson<{ feed: { results: RssSong[] } }>(
      `https://rss.marketingtools.apple.com/api/v2/${country}/music/most-played/100/songs.json`,
    )
    const value: Stored = {
      at: Date.now(),
      entries: json.feed.results.map((r, i) => ({
        rank: i + 1,
        itunesId: Number(r.id),
        title: r.name,
        artist: r.artistName,
        album: null,
        durationMs: null,
        artworkUrl: artwork(r.artworkUrl100),
        genre: r.genres?.[0]?.name ?? null,
        releaseDate: r.releaseDate ?? null,
      })),
    }
    memory.set(country, value)
    await mkdir(dirname(fileOf(country)), { recursive: true })
    await Bun.write(fileOf(country), JSON.stringify(value))
    return value
  })().finally(() => refreshing.delete(country))
  refreshing.set(country, p)
  return p
}

/**
 * fresh: 1시간 안 → 그대로. 오래됐으면 새로 받아보고 실패하면 옛것.
 * background: 옛것이라도 있으면 바로 주고 갱신은 뒤에서 (추천처럼 차트가 보조 재료일 때 응답을 막지 않게)
 */
async function load(country: ChartCountry, background: boolean): Promise<Stored> {
  const old = await stored(country)
  if (old && Date.now() - old.at < FRESH_MS) return old
  if (background) {
    const p = refresh(country)
    p.catch((e) => console.warn(`[charts] ${country} refresh failed:`, e instanceof Error ? e.message : e))
    if (old) return old
    // 처음이라 받아둔 게 없으면 잠깐만 기다리고, 늦으면 빈 차트 (받는 건 계속 진행 → 다음 요청부터 있음)
    const empty: Stored = { at: 0, entries: [] }
    return Promise.race([p.catch(() => empty), Bun.sleep(BACKGROUND_WAIT_MS).then(() => empty)])
  }
  try {
    return await refresh(country)
  } catch (e) {
    if (old) {
      console.warn(`[charts] ${country} refresh failed, serving stale:`, e instanceof Error ? e.message : e)
      return old
    }
    throw e
  }
}

export async function chart(
  country: ChartCountry,
  limit = 100,
  opts: { background?: boolean } = {},
): Promise<{ country: ChartCountry; updatedAt: string; entries: ChartEntry[] }> {
  const { at, entries } = await load(country, opts.background ?? false)
  const slice = entries.slice(0, limit)
  const known = await attachKnown(slice)
  return {
    country,
    updatedAt: new Date(at).toISOString(),
    entries: slice.map((e, i) => ({ ...e, trackId: known[i]!.trackId, source: 'itunes' as const, status: known[i]!.status })),
  }
}
