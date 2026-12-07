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
  collectionType?: string
  trackId?: number
  artistId?: number
  collectionId?: number
  trackName?: string
  artistName?: string
  collectionName?: string
  trackCount?: number
  discNumber?: number
  trackNumber?: number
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
/** 추천 재료: 창의 40%는 사람(검색·큐에 넣기) 몫으로 남기고, 모자라면 기다리지 않고 그 재료만 뺀다 */
const BACKGROUND: TakeOptions = { priority: 10, maxWaitMs: 2_000, reserve: Math.ceil(env.itunesPerMinute * 0.4) }

async function callAll(path: 'search' | 'lookup', params: Record<string, string>, want: TakeOptions): Promise<RawResult[]> {
  const url = new URL(`https://itunes.apple.com/${path}`)
  url.search = new URLSearchParams(params).toString()
  await limiter.take(want)
  return (await getJson<{ results: RawResult[] }>(url)).results
}

async function call(path: 'search' | 'lookup', params: Record<string, string>, want: TakeOptions): Promise<Raw[]> {
  return (await callAll(path, params, want)).filter(isSong)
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

export interface ArtistSongs {
  artistId: number
  songs: ItunesTrack[]
}
/** 이름 → 그 아티스트의 곡. 못 찾은 이름(null)도 기억한다 */
const byNameCache = new TtlCache<ArtistSongs | null>(24 * 60 * 60_000, 3000)

/** 이미 알아본 이름이면 그 결과 (null = 못 찾음), 아니면 undefined. 추천이 새로 물을 이름 수를 세는 데 쓴다 */
export const cachedArtistSongs = (name: string) => byNameCache.get(name.trim().toLowerCase())

/**
 * 아티스트 이름 → 그 아티스트의 인기곡 (추천의 '비슷한 아티스트'용). 이름으로 곡을 찾아(1회) 결과 대부분이 한 아티스트면
 * 그 아티스트로 본다 — 표기가 달라도('볼빨간사춘기' ↔ 'BOL4') 맞고, 흔한 이름이라 여러 아티스트가 섞이면 버린다(null).
 * 그 곡들의 한글 표기를 한 번 더 묻는다(1회). 사람 몫을 남기고 뒤로 서며, 붐비면 실패한다 (기억하지 않아 다음에 다시)
 */
export function artistSongsByName(name: string): Promise<ArtistSongs | null> {
  const term = name.trim()
  const key = term.toLowerCase()
  if (!key) return Promise.resolve(null)
  const hit = byNameCache.get(key)
  if (hit !== undefined) return Promise.resolve(hit)
  return once(`artistByName:${key}`, async () => {
    const raws = await call('search', { term, media: 'music', entity: 'song', attribute: 'artistTerm', country: env.itunesCountry, limit: '15' }, BACKGROUND)
    const counts = new Map<number, number>()
    for (const r of raws) if (r.artistId) counts.set(r.artistId, (counts.get(r.artistId) ?? 0) + 1)
    const best = [...counts].sort((a, b) => b[1] - a[1])[0]
    if (!best || best[1] < Math.max(2, raws.length * 0.6)) {
      byNameCache.set(key, null)
      return null
    }
    // 한글 표기는 있으면 좋은 것: 붐비면 카탈로그 표기로 두고 조금만 기억한다
    const { tracks, localized } = await localize(
      raws.filter((r) => r.artistId === best[0]),
      BACKGROUND,
    )
    const found = { artistId: best[0], songs: tracks }
    byNameCache.set(key, found, localized ? undefined : 6 * 60 * 60_000)
    return found
  })
}

// ---------------------------------------------------------------- 아티스트 · 앨범 화면

export interface ItunesAlbum {
  collectionId: number
  title: string
  artist: string
  artistId: number | null
  artworkUrl: string | null
  releaseDate: string | null
  trackCount: number | null
}

const isAlbum = (r: RawResult): r is RawResult & { collectionId: number; collectionName: string } =>
  r.wrapperType === 'collection' && !!r.collectionId && !!r.collectionName

const albumOf = (r: RawResult & { collectionId: number; collectionName: string }, local?: RawResult): ItunesAlbum => ({
  collectionId: r.collectionId,
  title: local?.collectionName ?? r.collectionName,
  artist: local?.artistName ?? r.artistName ?? '',
  artistId: r.artistId ?? null,
  artworkUrl: artwork(r.artworkUrl100),
  releaseDate: r.releaseDate ?? null,
  trackCount: r.trackCount ?? null,
})

/** 앨범 표기도 현지화 ('LOVE DIVE' 앨범의 한글 이름 등). 실패하면 카탈로그 표기 (localized=false: 오래 캐시하지 않는다) */
async function localAlbums(ids: number[]): Promise<{ albums: Map<number, RawResult>; localized: boolean }> {
  const albums = new Map<number, RawResult>()
  if (!ids.length || env.itunesLocaleCountry === env.itunesCountry) return { albums, localized: true }
  try {
    for (const r of await callAll('lookup', { id: ids.slice(0, 200).join(','), country: env.itunesLocaleCountry }, SOFT)) {
      if (isAlbum(r)) albums.set(r.collectionId, r)
    }
    return { albums, localized: true }
  } catch (e) {
    console.warn('[itunes] album localize failed:', e instanceof Error ? e.message : e)
    return { albums, localized: false }
  }
}

const linkCache = new TtlCache<{ artistId: number | null; collectionId: number | null }>(24 * 60 * 60_000, 5000)
const artistPageCache = new TtlCache<{ name: string; songs: ItunesTrack[]; albums: ItunesAlbum[] }>(6 * 60 * 60_000, 300)
const albumPageCache = new TtlCache<{ album: ItunesAlbum; songs: ItunesTrack[] }>(24 * 60 * 60_000, 500)

/** 곡 → 그 곡의 아티스트·앨범 id (곡 메뉴의 '아티스트'·'앨범으로'). 카탈로그에 없으면 현지화 스토어에서 */
export function trackLinks(itunesId: number) {
  const key = String(itunesId)
  const hit = linkCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`links:${key}`, async () => {
    let [r] = await call('lookup', { id: key, country: env.itunesCountry }, URGENT)
    if (!r && env.itunesLocaleCountry !== env.itunesCountry) [r] = await call('lookup', { id: key, country: env.itunesLocaleCountry }, URGENT)
    const links = { artistId: r?.artistId ?? null, collectionId: r?.collectionId ?? null }
    if (r) linkCache.set(key, links)
    return links
  })
}

/** 아티스트 화면: 인기곡(iTunes 순서) + 앨범(최신순). 한국 전용 아티스트는 현지화 스토어에서 */
export function artistPage(artistId: number) {
  const key = String(artistId)
  const hit = artistPageCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`artist-page:${key}`, async () => {
    let store = env.itunesCountry
    let songRaws = await call('lookup', { id: key, entity: 'song', limit: '50', country: store }, URGENT)
    if (!songRaws.length && env.itunesLocaleCountry !== env.itunesCountry) {
      store = env.itunesLocaleCountry
      songRaws = await call('lookup', { id: key, entity: 'song', limit: '50', country: store }, URGENT)
    }
    const albumRaws = (await callAll('lookup', { id: key, entity: 'album', limit: '50', country: store }, URGENT)).filter(isAlbum)
    const [{ tracks, localized }, local] = await Promise.all([
      store === env.itunesCountry ? localize(songRaws, URGENT) : Promise.resolve({ tracks: songRaws.map((r) => fromRaw(r)), localized: true }),
      store === env.itunesCountry ? localAlbums(albumRaws.map((a) => a.collectionId)) : Promise.resolve({ albums: new Map<number, RawResult>(), localized: true }),
    ])
    // 이 아티스트가 주인공인 곡만 (피처링으로 들어간 남의 곡은 뺀다), 같은 곡의 다른 발매본은 하나만
    const own = tracks.filter((t) => t.artistId === artistId)
    const seen = new Set<string>()
    const songs = (own.length ? own : tracks).filter((t) => {
      const k = `${t.title.toLowerCase()}|${Math.round((t.durationMs ?? 0) / 2000)}`
      return !seen.has(k) && (seen.add(k), true)
    })
    const albums = albumRaws
      .filter((a) => a.artistId === artistId)
      .map((a) => albumOf(a, local.albums.get(a.collectionId)))
      .sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
    const name = own[0]?.artist ?? albums[0]?.artist ?? tracks[0]?.artist ?? ''
    const page = { name, songs: songs.slice(0, 30), albums }
    artistPageCache.set(key, page, localized && local.localized ? undefined : 60_000)
    return page
  })
}

/** 앨범 화면: 앨범 정보 + 수록곡 (디스크·트랙 순서) */
export function albumPage(collectionId: number) {
  const key = String(collectionId)
  const hit = albumPageCache.get(key)
  if (hit) return Promise.resolve(hit)
  return once(`album-page:${key}`, async () => {
    let store = env.itunesCountry
    let all = await callAll('lookup', { id: key, entity: 'song', country: store }, URGENT)
    if (!all.some(isAlbum) && env.itunesLocaleCountry !== env.itunesCountry) {
      store = env.itunesLocaleCountry
      all = await callAll('lookup', { id: key, entity: 'song', country: store }, URGENT)
    }
    const head = all.find(isAlbum)
    if (!head) return null
    const raws = all.filter(isSong).sort((a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
    const [{ tracks, localized }, local] = await Promise.all([
      store === env.itunesCountry ? localize(raws, URGENT) : Promise.resolve({ tracks: raws.map((r) => fromRaw(r)), localized: true }),
      store === env.itunesCountry ? localAlbums([head.collectionId]) : Promise.resolve({ albums: new Map<number, RawResult>(), localized: true }),
    ])
    const page = { album: albumOf(head, local.albums.get(head.collectionId)), songs: tracks }
    albumPageCache.set(key, page, localized && local.localized ? undefined : 60_000)
    return page
  })
}
