/**
 * iTunes Search API (키 없음). 공식 문서상 대략 분당 20회 제한이라 결과를 캐시하고 요청을 줄 세운다.
 * https://performance-partners.apple.com/search-api
 *
 * 한국 스토어프런트는 음원을 팔지 않아 search(entity=song) 결과가 0개다 (2026-12 확인).
 * 그래서 검색·카탈로그는 US(ITUNES_COUNTRY)에서 하고 — US 검색도 한글 검색어를 잘 찾는다 —
 * 같은 id를 KR(ITUNES_LOCALE_COUNTRY)에서 lookup하면 한글 표기('라일락', '아이유')가 나오므로 그걸 표시명으로 쓴다.
 * US 표기는 alt로 남겨서 YouTube 매칭·가사 검색에 같이 쓴다.
 */
import { env } from '../env.ts'
import { getJson, RateLimiter, TtlCache, type TakeOptions } from './http.ts'

export interface ItunesTrack {
  itunesId: number
  artistId: number | null
  /** 표시용 (현지화) */
  title: string
  artist: string
  album: string | null
  genre: string | null
  durationMs: number | null
  artworkUrl: string | null
  releaseDate: string | null
  /** 카탈로그 스토어 표기. 현지화 표기와 같으면 null */
  altTitle: string | null
  altArtist: string | null
}

interface RawResult {
  wrapperType?: string
  kind?: string
  trackId?: number
  artistId?: number
  trackName?: string
  artistName?: string
  collectionName?: string
  primaryGenreName?: string
  trackTimeMillis?: number
  artworkUrl100?: string
  releaseDate?: string
}

type Raw = Required<Pick<RawResult, 'trackId' | 'trackName' | 'artistName'>> & RawResult

const limiter = new RateLimiter(env.itunesPerMinute, 60_000)
const searchCache = new TtlCache<ItunesTrack[]>(60 * 60_000)
const trackCache = new TtlCache<ItunesTrack>(24 * 60 * 60_000, 5000)
const artistCache = new TtlCache<ItunesTrack[]>(24 * 60 * 60_000, 500)
/** 같은 요청이 동시에 여러 번 오면(여러 친구가 같은 검색) 한 번만 나간다 */
const inflight = new Map<string, Promise<unknown>>()

function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = inflight.get(key)
  if (hit) return hit as Promise<T>
  const p = fn().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** 100x100 → 큰 아트워크. iTunes CDN은 경로의 크기 지정만 바꾸면 된다. */
export const artwork = (url: string | undefined, size = 600) =>
  url ? url.replace(/\/\d+x\d+(bb)?\.(jpg|png|webp)$/, `/${size}x${size}bb.jpg`) : null

const isSong = (r: RawResult): r is Raw =>
  r.wrapperType === 'track' && r.kind === 'song' && !!r.trackId && !!r.trackName && !!r.artistName

/**
 * 사람이 기다리는 요청(검색, 큐에 넣기)이 먼저, 추천용 조회는 뒤로. 오래 기다려야 하면 매달리지 않고 실패한다
 * (검색은 429 → 화면에서 잠시 후 재시도, 추천은 그 재료만 빼고 계산).
 */
export const URGENT: TakeOptions = { priority: 0, maxWaitMs: 5_000 }
const SOFT: TakeOptions = { priority: 0, maxWaitMs: 1_500 }
const BACKGROUND: TakeOptions = { priority: 10, maxWaitMs: 2_000 }

async function call(path: 'search' | 'lookup', params: Record<string, string>, want: TakeOptions): Promise<Raw[]> {
  const url = new URL(`https://itunes.apple.com/${path}`)
  url.search = new URLSearchParams(params).toString()
  await limiter.take(want)
  const json = await getJson<{ results: RawResult[] }>(url)
  return json.results.filter(isSong)
}

/**
 * 카탈로그 결과에 현지화 표기를 입힌다 (id 묶어서 lookup 1회). 붐비거나 실패하면 카탈로그 표기 그대로 주되
 * 그 결과는 오래 캐시하지 않는다 (localized=false).
 */
async function localize(raws: Raw[], want: TakeOptions = SOFT): Promise<{ tracks: ItunesTrack[]; localized: boolean }> {
  const local = new Map<number, Raw>()
  let localized = true
  if (raws.length && env.itunesLocaleCountry !== env.itunesCountry) {
    localized = false
    try {
      const ids = [...new Set(raws.map((r) => r.trackId))]
      // 표시명 현지화는 있으면 좋은 것: 붐비면 기다리지 않고 카탈로그 표기로
      for (const r of await call('lookup', { id: ids.join(','), country: env.itunesLocaleCountry }, want)) {
        local.set(r.trackId, r)
      }
      localized = true
    } catch (e) {
      console.warn('[itunes] localize failed:', e instanceof Error ? e.message : e)
    }
  }
  return { tracks: raws.map((r) => fromRaw(r, local.get(r.trackId), localized)), localized }
}

/** r: 카탈로그 스토어 결과, l: 같은 곡의 현지화 스토어 결과(있으면 표시명으로) */
function fromRaw(r: Raw, l?: Raw, cache = true): ItunesTrack {
  const title = l?.trackName ?? r.trackName
  const artist = l?.artistName ?? r.artistName
  const t: ItunesTrack = {
    itunesId: r.trackId,
    artistId: r.artistId ?? l?.artistId ?? null,
    title,
    artist,
    album: l?.collectionName ?? r.collectionName ?? null,
    genre: r.primaryGenreName ?? l?.primaryGenreName ?? null,
    durationMs: r.trackTimeMillis ?? l?.trackTimeMillis ?? null,
    artworkUrl: artwork(r.artworkUrl100 ?? l?.artworkUrl100),
    releaseDate: r.releaseDate ?? null,
    altTitle: r.trackName !== title ? r.trackName : null,
    altArtist: r.artistName !== artist ? r.artistName : null,
  }
  // 현지화 못 한 결과는 id 캐시에 넣지 않는다 → 큐에 넣을 때 lookup이 한글 표기로 다시 받음
  if (cache) trackCache.set(String(t.itunesId), t)
  return t
}

export function searchSongs(term: string, limit = 30, signal?: AbortSignal): Promise<ItunesTrack[]> {
  const q = term.trim()
  if (!q) return Promise.resolve([])
  const key = `${limit}:${q.toLowerCase()}`
  const hit = searchCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`search:${key}`, async () => {
    const raws = await call('search', { term: q, media: 'music', entity: 'song', country: env.itunesCountry, limit: String(limit) }, { ...URGENT, signal })
    const { tracks, localized } = await localize(raws)
    searchCache.set(key, tracks, localized ? undefined : 60_000)
    return tracks
  })
}

/** id 목록 조회. 캐시에 없는 것만 한 번에(최대 200개) 묻는다. */
export async function lookup(ids: number[]): Promise<Map<number, ItunesTrack>> {
  const out = new Map<number, ItunesTrack>()
  const missing: number[] = []
  for (const id of new Set(ids)) {
    const hit = trackCache.get(String(id))
    if (hit) out.set(id, hit)
    else missing.push(id)
  }
  for (let i = 0; i < missing.length; i += 200) {
    const chunk = missing.slice(i, i + 200)
    const tracks = await once(`lookup:${chunk.join(',')}`, async () =>
      // DB에 저장될 이름이라 현지화도 조금 더 기다려 준다
      localize(await call('lookup', { id: chunk.join(','), country: env.itunesCountry }, { ...URGENT, maxWaitMs: 15_000 }), URGENT).then((r) => r.tracks),
    )
    for (const t of tracks) out.set(t.itunesId, t)
  }
  // 한국 전용 발매곡(국내 차트에 꽤 있음)은 카탈로그(US)에 없다 → 현지화 스토어에서 직접
  const stillMissing = missing.filter((id) => !out.has(id))
  if (stillMissing.length && env.itunesLocaleCountry !== env.itunesCountry) {
    for (let i = 0; i < stillMissing.length; i += 200) {
      const chunk = stillMissing.slice(i, i + 200)
      const raws = await once(`lookup-local:${chunk.join(',')}`, () =>
        call('lookup', { id: chunk.join(','), country: env.itunesLocaleCountry }, { ...URGENT, maxWaitMs: 15_000 }),
      )
      for (const r of raws) out.set(r.trackId, fromRaw(r))
    }
  }
  return out
}

/** 아티스트의 곡들 (추천용). iTunes가 인기순에 가깝게 돌려준다. */
export function artistSongs(artistId: number, limit = 20): Promise<ItunesTrack[]> {
  const key = `${artistId}:${limit}`
  const hit = artistCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`artist:${key}`, async () => {
    const raws = await call('lookup', { id: String(artistId), entity: 'song', limit: String(limit), country: env.itunesCountry }, BACKGROUND)
    const { tracks, localized } = await localize(raws)
    artistCache.set(key, tracks, localized ? undefined : 60_000)
    return tracks
  })
}
