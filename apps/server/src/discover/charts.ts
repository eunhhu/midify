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
import { getJson, HttpError } from '../sources/http.ts'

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

/** 1시간마다 새로 받되, 실패하면 마지막으로 받은 것을 쓴다. 디스크에도 둬서 재시작해도 남음 */
const FRESH_MS = 60 * 60_000
const BACKGROUND_WAIT_MS = 2500
/** 차트 화면: 옛것이 있으면 새로 받는 걸 이만큼만 기다리고, 늦으면 옛것부터 (받는 건 뒤에서 계속) */
const FOREGROUND_WAIT_MS = 4000
/** 다 실패하면 이만큼은 다시 안 받아본다 (요청마다 Apple을 두드리지 않게) */
const RETRY_AFTER_FAIL_MS = 2 * 60_000
/**
 * RSS는 가끔 응답에 30초 가까이 걸리거나(그래도 200) 30초에 504·가끔 502를 준다.
 * 그래서 한 번에 넉넉히 기다리고, 5xx·타임아웃이면 몇 번 더 받아본다. 테스트에서 delaysMs를 줄인다
 */
export const chartFetch = {
  attemptTimeoutMs: 35_000,
  delaysMs: [2000, 5000],
  /** 받아 둔 게 없는 나라를 차트 화면에서 처음 열 때: 이만큼만 기다리고 빈 차트 (받는 건 뒤에서 계속 → 다시 열면 있음) */
  firstWaitMs: 8000,
}
const memory = new Map<ChartCountry, Stored>()
const refreshing = new Map<ChartCountry, Promise<Stored>>()
const failedAt = new Map<ChartCountry, number>()
const fileOf = (country: ChartCountry) => join(env.mediaDir, 'cache', 'charts', `${country}.json`)

/** 4xx(429 빼고)는 다시 해도 같으니 그만, 나머지(5xx·타임아웃·연결 끊김)는 다시 */
const retryable = (e: unknown) => !(e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429)

async function fetchFeed(country: ChartCountry): Promise<RssSong[]> {
  const url = `https://rss.marketingtools.apple.com/api/v2/${country}/music/most-played/100/songs.json`
  for (let attempt = 0; ; attempt++) {
    try {
      const json = await getJson<{ feed: { results: RssSong[] } }>(url, { signal: AbortSignal.timeout(chartFetch.attemptTimeoutMs) })
      return json.feed.results
    } catch (e) {
      const wait = chartFetch.delaysMs[attempt]
      if (wait === undefined || !retryable(e)) throw e
      await Bun.sleep(wait)
    }
  }
}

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
    const results = await fetchFeed(country)
    const value: Stored = {
      at: Date.now(),
      entries: results.map((r, i) => ({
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
    failedAt.delete(country)
    await mkdir(dirname(fileOf(country)), { recursive: true })
    await Bun.write(fileOf(country), JSON.stringify(value))
    return value
  })()
    .catch((e) => {
      failedAt.set(country, Date.now())
      console.warn(`[charts] ${country} refresh failed:`, e instanceof Error ? e.message : e)
      throw e
    })
    .finally(() => refreshing.delete(country))
  refreshing.set(country, p)
  return p
}

/**
 * fresh: 1시간 안 → 그대로. 오래됐으면 새로 받아보되, 옛것이 있으면 오래 기다리지 않는다
 * (background는 바로, 차트 화면은 FOREGROUND_WAIT_MS까지). 받는 건 뒤에서 끝까지 해서 다음 요청부터 새것.
 * background는 추천처럼 차트가 보조 재료일 때 응답을 막지 않게
 */
async function load(country: ChartCountry, background: boolean): Promise<Stored> {
  const old = await stored(country)
  if (old && Date.now() - old.at < FRESH_MS) return old
  if (old && Date.now() - (failedAt.get(country) ?? 0) < RETRY_AFTER_FAIL_MS) return old
  const p = refresh(country)
  p.catch(() => {}) // 기록은 refresh에서
  if (old) {
    if (background) return old
    return Promise.race([p.catch(() => old), Bun.sleep(FOREGROUND_WAIT_MS).then(() => old)])
  }
  // 처음이라 받아둔 게 없으면 잠깐만 기다리고, 늦으면 빈 차트 (받는 건 계속 진행 → 다음 요청부터 있음).
  // 차트 화면은 금방 실패하면 실패를 그대로 보여주고, 추천의 보조 재료(background)는 실패도 빈 차트로
  const empty: Stored = { at: 0, entries: [] }
  if (!background) return Promise.race([p, Bun.sleep(chartFetch.firstWaitMs).then(() => empty)])
  return Promise.race([p.catch(() => empty), Bun.sleep(BACKGROUND_WAIT_MS).then(() => empty)])
}

/**
 * 요청이 없어도 차트를 새것으로 둔다: 기본 국가(kr)와 이번 실행에서 누가 본 국가를 주기적으로.
 * 오래됐고 방금 실패한 게 아닐 때만 받는다 (실패해도 다음 주기에 또)
 */
export function keepChartsFresh(everyMs = 15 * 60_000) {
  const tick = () => {
    for (const country of new Set<ChartCountry>(['kr', ...memory.keys()])) {
      void stored(country).then((old) => {
        if (old && Date.now() - old.at < FRESH_MS) return
        if (Date.now() - (failedAt.get(country) ?? 0) < RETRY_AFTER_FAIL_MS) return
        refresh(country).catch(() => {}) // 기록은 refresh에서
      })
    }
  }
  tick()
  return setInterval(tick, everyMs)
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
