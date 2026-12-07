/**
 * DB 테스트용 가짜 외부망. iTunes · Apple RSS 차트 · LRCLIB 응답을 실제 API 모양 그대로 흉내 낸다.
 * localhost 말고 다른 곳으로 나가는 요청은 전부 여기서 처리되고, 모르는 호스트면 실패한다 (테스트가 밖으로 새지 않게).
 * YouTube(youtubei.js)는 preload에서 모듈째 바꾼다.
 */
export interface Song {
  id: number
  artistId: number
  /** 카탈로그(US) 표기 */
  us: [title: string, artist: string]
  /** KR 스토어 표기 (없으면 US와 같음) */
  kr?: [title: string, artist: string]
  album: string
  genre: string
  ms: number
  /** 한국 전용 발매: US 스토어엔 없다 */
  krOnly?: boolean
  /** 발매일 (ISO). 없으면 2021-03-25 */
  released?: string
}

export const SONGS: Song[] = [
  { id: 1001, artistId: 1, us: ['Lilac', 'IU'], kr: ['라일락', '아이유'], album: 'LILAC', genre: 'K-Pop', ms: 214_000 },
  { id: 1002, artistId: 1, us: ['Celebrity', 'IU'], kr: ['Celebrity', '아이유'], album: 'LILAC', genre: 'K-Pop', ms: 195_000 },
  // 같은 곡의 다른 발매본 (싱글). 추천에 두 번 나오면 안 됨
  { id: 1012, artistId: 1, us: ['Celebrity', 'IU'], kr: ['Celebrity', '아이유'], album: 'Celebrity - Single', genre: 'K-Pop', ms: 195_000 },
  { id: 1003, artistId: 1, us: ['Blueming', 'IU'], kr: ['Blueming', '아이유'], album: 'Love poem', genre: 'K-Pop', ms: 217_000 },
  { id: 1004, artistId: 1, us: ['Eight', 'IU'], kr: ['에잇', '아이유'], album: 'Eight', genre: 'K-Pop', ms: 167_000 },
  { id: 2001, artistId: 2, us: ['Hype Boy', 'NewJeans'], album: 'New Jeans', genre: 'K-Pop', ms: 179_000 },
  { id: 2002, artistId: 2, us: ['Ditto', 'NewJeans'], album: 'OMG', genre: 'K-Pop', ms: 185_000 },
  { id: 2003, artistId: 2, us: ['OMG', 'NewJeans'], album: 'OMG', genre: 'K-Pop', ms: 212_000 },
  { id: 3001, artistId: 3, us: ['Blinding Lights', 'The Weeknd'], album: 'After Hours', genre: 'R&B/Soul', ms: 200_000 },
  { id: 3002, artistId: 3, us: ['Save Your Tears', 'The Weeknd'], album: 'After Hours', genre: 'R&B/Soul', ms: 215_000 },
  { id: 4001, artistId: 4, us: ['Shape of You', 'Ed Sheeran'], album: 'Divide', genre: 'Pop', ms: 233_000 },
  { id: 4002, artistId: 4, us: ['Perfect', 'Ed Sheeran'], album: 'Divide', genre: 'Pop', ms: 263_000 },
  { id: 5001, artistId: 5, us: ['Spring Day', 'BTS'], kr: ['봄날', '방탄소년단'], album: 'You Never Walk Alone', genre: 'K-Pop', ms: 274_000 },
  { id: 5002, artistId: 5, us: ['Dynamite', 'BTS'], kr: ['Dynamite', '방탄소년단'], album: 'BE', genre: 'K-Pop', ms: 199_000 },
  { id: 6001, artistId: 6, us: ['Bad Habits', 'Ed Sheeran Band'], album: 'Equals', genre: 'Pop', ms: 231_000 },
  { id: 8001, artistId: 8, us: ['Whiplash', 'aespa'], kr: ['Whiplash', '에스파'], album: 'Whiplash', genre: 'K-Pop', ms: 183_000, krOnly: true },
  // auth.test.ts 전용 (다른 테스트가 '아직 안 받은 곡'으로 쓰는 곡을 받아버리지 않게)
  { id: 9001, artistId: 10, us: ['Login Song', 'Auth Band'], album: 'Auth', genre: 'Pop', ms: 180_000 },
  // 목록 중간 건너뛰기 테스트 전용
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: 7100 + n, artistId: 9, us: [`Step ${n}`, 'Jump Crew'] as [string, string], album: 'Jump', genre: 'Dance', ms: 200_000 })),
  // 매칭 다시 하기 테스트 전용
  ...[1, 2, 3, 4, 5].map((n) => ({ id: 7200 + n, artistId: 11, us: [`Redo ${n}`, 'Rematch Band'] as [string, string], album: 'Again', genre: 'Indie', ms: 180_000 })),
  // 추천: 비슷한 아티스트가 비어 오는 곡 테스트 전용 (영상 관련 항목이 빈 곡 · 거꾸로 찾기 · 같은 장르 내 기록)
  { id: 7301, artistId: 12, us: ['Fresh Start', 'Fresh Girls'], album: 'Fresh', genre: 'K-Pop', ms: 190_000 },
  { id: 7302, artistId: 12, us: ['Fresh Air', 'Fresh Girls'], album: 'Fresh', genre: 'K-Pop', ms: 190_000 },
  { id: 7311, artistId: 13, us: ['Echo One', 'Echo Crew'], album: 'Echo', genre: 'K-Pop', ms: 190_000 },
  { id: 7312, artistId: 13, us: ['Echo Two', 'Echo Crew'], album: 'Echo', genre: 'K-Pop', ms: 190_000 },
  { id: 7321, artistId: 14, us: ['Alone Again', 'Lone Star'], album: 'Alone', genre: 'K-Pop', ms: 190_000 },
  { id: 7331, artistId: 15, us: ['Night Bloom', 'Quiet Bloom'], album: 'Bloom', genre: 'Jazz', ms: 190_000 },
  { id: 7341, artistId: 16, us: ['Blue Cat', 'Jazz Cat'], album: 'Cats', genre: 'Jazz', ms: 190_000 },
  { id: 7351, artistId: 17, us: ['Loud Noise', 'Rock Dog'], album: 'Dogs', genre: 'Rock', ms: 190_000 },
  // 추천 신호 테스트 전용 (discover.test.ts): 세션 · 넘김 · 취향 · 즐겨 듣는 곡 · 비율 · 새 발매. 장르는 차트에 없는 Folk
  { id: 7401, artistId: 18, us: ['Morning Walk', 'Session Seed'], album: 'Walk', genre: 'Folk', ms: 200_000 },
  { id: 7402, artistId: 19, us: ['Between Songs', 'Middle Act'], album: 'Between', genre: 'Folk', ms: 200_000 },
  { id: 7403, artistId: 20, us: ['Later That Day', 'Evening Show'], album: 'Later', genre: 'Folk', ms: 200_000 },
  { id: 7404, artistId: 21, us: ['Not My Session', 'Stranger Tune'], album: 'Stranger', genre: 'Folk', ms: 200_000 },
  { id: 7411, artistId: 22, us: ['Skip Start', 'Skip Seed'], album: 'Skips', genre: 'Folk', ms: 200_000 },
  { id: 7412, artistId: 23, us: ['Often Passed', 'Passed Over'], album: 'Passed', genre: 'Folk', ms: 200_000 },
  { id: 7413, artistId: 24, us: ['Always Kept', 'Kept Playing'], album: 'Kept', genre: 'Folk', ms: 200_000 },
  { id: 7414, artistId: 25, us: ['Quick Exit', 'Exit Ramp'], album: 'Exit', genre: 'Folk', ms: 200_000 },
  { id: 7421, artistId: 26, us: ['Taste Test', 'Profile Seed'], album: 'Taste', genre: 'Folk', ms: 200_000 },
  ...[1, 2, 3].map((n) => ({ id: 7430 + n, artistId: 27, us: [`Alpha Road ${n}`, 'First Listed'] as [string, string], album: 'Alpha', genre: 'Folk', ms: 200_000 })),
  ...[1, 2, 3].map((n) => ({ id: 7440 + n, artistId: 28, us: [`Beta Road ${n}`, 'Second Listed'] as [string, string], album: 'Beta', genre: 'Folk', ms: 200_000 })),
  { id: 7451, artistId: 29, us: ['Old Friend', 'Familiar Seed'], album: 'Friend', genre: 'Folk', ms: 200_000 },
  ...[1, 2].map((n) => ({ id: 7460 + n, artistId: 30, us: [`Hill Song ${n}`, 'Far Hills'] as [string, string], album: 'Hills', genre: 'Folk', ms: 200_000 })),
  { id: 7471, artistId: 31, us: ['Fireside', 'Warm Rooms'], album: 'Warm', genre: 'Folk', ms: 200_000 },
  { id: 7472, artistId: 32, us: ['Frost Window', 'Cold Rooms'], album: 'Cold', genre: 'Folk', ms: 200_000 },
  { id: 7481, artistId: 33, us: ['Blend Start', 'Mix Seed'], album: 'Blend', genre: 'Folk', ms: 200_000 },
  ...[2, 3, 4].map((n) => ({ id: 7480 + n, artistId: 33, us: [`Blend Track ${n}`, 'Mix Seed'] as [string, string], album: 'Blend', genre: 'Folk', ms: 200_000 })),
  ...[5, 6].map((n) => ({ id: 7480 + n, artistId: 34, us: [`Known Tune ${n}`, 'Known Duo'] as [string, string], album: 'Known', genre: 'Folk', ms: 200_000 })),
  ...[7, 8].map((n) => ({ id: 7480 + n, artistId: 35, us: [`Known Tune ${n}`, 'Known Trio'] as [string, string], album: 'Known2', genre: 'Folk', ms: 200_000 })),
  { id: 7491, artistId: 36, us: ['Old Favorite', 'New Wave Duo'], album: 'Wave', genre: 'Folk', ms: 200_000 },
  { id: 7492, artistId: 36, us: ['Middle Child', 'New Wave Duo'], album: 'Wave', genre: 'Folk', ms: 200_000 },
  { id: 7493, artistId: 36, us: ['Brand New Day', 'New Wave Duo'], album: 'Wave Single', genre: 'Folk', ms: 200_000, released: new Date(Date.now() - 20 * 86_400_000).toISOString() },
  { id: 7501, artistId: 37, us: ['Queue Start', 'Tail Seed'], album: 'Queue', genre: 'Folk', ms: 200_000 },
  ...[2, 3, 4].map((n) => ({ id: 7500 + n, artistId: 38, us: [`Same Again ${n}`, 'Tail Heavy'] as [string, string], album: 'Again Again', genre: 'Folk', ms: 200_000 })),
  { id: 7505, artistId: 39, us: ['Side Road', 'Other Path'], album: 'Side', genre: 'Folk', ms: 200_000 },
  { id: 7511, artistId: 40, us: ['Only One', 'Lonely Seed'], album: 'Only', genre: 'Folk', ms: 200_000 },
  // 캐시 정리 테스트 전용 (다른 테스트의 큐·차트·추천에 안 걸리게)
  ...[1, 2, 3, 4, 5].map((n) => ({ id: 7000 + n, artistId: 7, us: [`Track ${n}`, 'Evict Band'] as [string, string], album: 'LRU', genre: 'Indie', ms: 180_000 })),
]

export const CHARTS: Record<string, number[]> = {
  kr: [2001, 5001, 1001, 4001, 3001, 1004, 2002],
  us: [3001, 4001, 4002, 3002],
  au: [3001, 4001],
  ca: [4002],
}

/** 실제 RSS처럼 가끔 504(fail만큼, 그다음부터 정상)·느림(delayMs) */
export const rssFlaky = { fail: 0, delayMs: 0 }

/** 호출 기록 (캐시가 정말 외부 요청을 줄이는지 확인용) */
export const netLog: string[] = []
export const netCalls = (host: string) => netLog.filter((l) => l.startsWith(host)).length

const byId = new Map(SONGS.map((s) => [s.id, s]))
/** 앨범 id: 앨범 이름마다 하나 (800000번대). 수록 순서는 SONGS 순서 */
const ALBUM_IDS = new Map<string, number>()
for (const s of SONGS) if (!ALBUM_IDS.has(s.album)) ALBUM_IDS.set(s.album, 800_000 + ALBUM_IDS.size)
export const fakeAlbumId = (album: string) => ALBUM_IDS.get(album)!
const albumById = new Map([...ALBUM_IDS].map(([name, id]) => [id, name]))

/** 카탈로그에 곡을 더한다 (추천 평가처럼 큰 가짜 카탈로그가 필요할 때). 같은 id는 덮어쓰지 않는다 */
export function addSongs(list: Song[]) {
  for (const s of list) {
    if (byId.has(s.id)) continue
    SONGS.push(s)
    byId.set(s.id, s)
    if (!ALBUM_IDS.has(s.album)) {
      ALBUM_IDS.set(s.album, 800_000 + ALBUM_IDS.size)
      albumById.set(ALBUM_IDS.get(s.album)!, s.album)
    }
  }
}
const collection = (album: string, store: 'US' | 'KR') => {
  const songs = SONGS.filter((s) => s.album === album)
  const first = songs[0]!
  return {
    wrapperType: 'collection',
    collectionType: 'Album',
    collectionId: fakeAlbumId(album),
    artistId: first.artistId,
    artistName: store === 'KR' && first.kr ? first.kr[1] : first.us[1],
    collectionName: album,
    artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/fake/a${fakeAlbumId(album)}/100x100bb.jpg`,
    releaseDate: '2021-03-25T12:00:00Z',
    trackCount: songs.length,
  }
}

const raw = (s: Song, store: 'US' | 'KR') => {
  const [trackName, artistName] = store === 'KR' && s.kr ? s.kr : s.us
  return {
    wrapperType: 'track',
    kind: 'song',
    trackId: s.id,
    artistId: s.artistId,
    trackName,
    artistName,
    collectionName: s.album,
    collectionId: fakeAlbumId(s.album),
    trackNumber: SONGS.filter((x) => x.album === s.album).indexOf(s) + 1,
    primaryGenreName: s.genre,
    trackTimeMillis: s.ms,
    artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/fake/${s.id}/100x100bb.jpg`,
    releaseDate: s.released ?? '2021-03-25T12:00:00Z',
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function itunes(url: URL): Response {
  const store = (url.searchParams.get('country') ?? 'US').toUpperCase() === 'KR' ? 'KR' : 'US'
  if (url.pathname === '/search') {
    const term = (url.searchParams.get('term') ?? '').toLowerCase()
    const hits = SONGS.filter((s) => !s.krOnly && [...s.us, ...(s.kr ?? [])].some((n) => term.includes(n.toLowerCase()) || n.toLowerCase().includes(term)))
    return json({ resultCount: hits.length, results: hits.map((s) => raw(s, store)) })
  }
  if (url.pathname === '/lookup') {
    const ids = (url.searchParams.get('id') ?? '').split(',').map(Number)
    const album = albumById.get(ids[0]!)
    if (album && url.searchParams.get('entity') === 'song') {
      // 실제처럼 수록 순서를 섞어 돌려준다 (서버가 트랙 번호로 다시 정렬해야 한다)
      const songs = SONGS.filter((s) => s.album === album && (store === 'US' ? !s.krOnly : true)).reverse()
      return json({ results: songs.length ? [collection(album, store), ...songs.map((s) => raw(s, store))] : [] })
    }
    if (url.searchParams.get('entity') === 'album') {
      const artistId = ids[0]
      const names = [...new Set(SONGS.filter((s) => s.artistId === artistId).map((s) => s.album))]
      return json({ results: [{ wrapperType: 'artist', artistId }, ...names.map((n) => collection(n, store))] })
    }
    if (url.searchParams.get('entity') === 'song') {
      const artistId = ids[0]
      const songs = SONGS.filter((s) => s.artistId === artistId).slice(0, Number(url.searchParams.get('limit') ?? 50))
      return json({ results: [{ wrapperType: 'artist', artistId }, ...songs.map((s) => raw(s, store))] })
    }
    // KR 스토어는 실제로도 일부 곡만 lookup된다: kr 표기가 있는 곡만 돌려준다
    const found = ids.map((id) => byId.get(id)).filter((s): s is Song => !!s && (store === 'US' ? !s.krOnly : !!s.kr))
    const albums = ids.map((id) => albumById.get(id)).filter((a): a is string => !!a)
    return json({ resultCount: found.length + albums.length, results: [...found.map((s) => raw(s, store)), ...albums.map((a) => collection(a, store))] })
  }
  return json({ errorMessage: 'not found' }, 404)
}

async function rss(url: URL): Promise<Response> {
  if (rssFlaky.delayMs) await Bun.sleep(rssFlaky.delayMs)
  const m = url.pathname.match(/^\/api\/v2\/([a-z]{2})\/music\/most-played\/\d+\/songs\.json$/)
  const ids = m ? CHARTS[m[1]!] : undefined
  if (!ids) return new Response('bad gateway', { status: 502 })
  if (rssFlaky.fail > 0) {
    rssFlaky.fail--
    return new Response('gateway timeout', { status: 504 })
  }
  return json({
    feed: {
      results: ids.map((id) => {
        const s = byId.get(id)!
        return {
          id: String(id),
          name: s.kr?.[0] ?? s.us[0],
          artistName: s.kr?.[1] ?? s.us[1],
          artworkUrl100: `https://is1-ssl.mzstatic.com/image/thumb/fake/${id}/100x100bb.jpg`,
          releaseDate: '2021-03-25',
          genres: [{ name: s.genre }],
        }
      }),
    },
  })
}

/**
 * 라일락만 가사가 있다 (내용은 임의 텍스트). 실제 LRCLIB처럼 한글 표기로는 일반 가사만,
 * 영문 표기('Lilac')로 찾아야 싱크 가사가 나온다.
 */
function lrclib(url: URL): Response {
  const title = url.searchParams.get('track_name')
  const rec = {
    id: 1,
    trackName: title,
    artistName: url.searchParams.get('artist_name'),
    albumName: 'LILAC',
    duration: 214,
    instrumental: false,
    plainLyrics: '첫 줄\n둘째 줄',
    syncedLyrics: '[00:01.00] 첫 줄\n[00:05.50] 둘째 줄',
  }
  if (url.pathname === '/api/get') return title === '라일락' ? json({ ...rec, syncedLyrics: null }) : json({ message: 'not found' }, 404)
  if (url.pathname === '/api/search') return json(title === 'Lilac' ? [rec] : [])
  return json({}, 404)
}

export function installFakeNet() {
  const real = globalThis.fetch
  const fake = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return real(input, init)
    netLog.push(`${url.host}${url.pathname}?${url.searchParams}`)
    if (url.host === 'itunes.apple.com') return itunes(url)
    if (url.host === 'rss.marketingtools.apple.com') return rss(url)
    if (url.host === 'lrclib.net') return lrclib(url)
    throw new Error(`[fake-net] unexpected request to ${url.host}`)
  }
  globalThis.fetch = Object.assign(fake, { preconnect: real.preconnect }) as typeof fetch
}

// ---------------------------------------------------------------- 가짜 YouTube

export const fakeVideoId = (itunesId: number) => `vid${String(itunesId).padStart(8, '0')}`

/** 검색 결과에서 빼버릴 곡 (매칭 실패 경로 테스트) */
export const youtubeMissing = new Set<number>()
export const downloads: string[] = []

/** 가짜 라우드니스 (음량 평준화): 영상 id마다 정해진 값. LOUDNESS에 넣으면 그 값(null = 응답에 없음) */
export const LOUDNESS = new Map<string, number | null>()
/** 이 영상은 물으면 실패한다 (지워진 영상 등) */
export const loudnessFails = new Set<string>()
export const loudnessCalls: string[] = []
export function fakeLoudness(videoId: string): number | null {
  loudnessCalls.push(videoId)
  if (loudnessFails.has(videoId)) throw new Error('This video is unavailable')
  return LOUDNESS.has(videoId) ? LOUDNESS.get(videoId)! : 7.5
}

/**
 * YouTube Music '관련 항목'의 비슷한 아티스트 (영상 id → 이름, YouTube Music 표기 그대로).
 * 추천 테스트가 쓴다: 시드 본인('아이유')·장르가 다른 아티스트('The Weeknd')가 섞여 있다
 */
export const RELATED: Record<string, string[]> = {
  [fakeVideoId(1001)]: ['NewJeans (뉴진스)', 'The Weeknd', '아이유'],
  [fakeVideoId(7302)]: ['Echo Crew'],
  [fakeVideoId(7311)]: ['Lone Star (론스타)', 'Fresh Girls'],
  // 추천 신호 테스트 (discover.test.ts)
  [fakeVideoId(7421)]: ['First Listed', 'Second Listed'],
  [fakeVideoId(7451)]: ['Far Hills'],
}

/** youtubei.js music.getRelated 응답 모양 (선반 하나에 아티스트 항목, 다른 종류 항목도 섞어서) */
export function fakeRelated(videoId: string) {
  const names = RELATED[videoId] ?? []
  return {
    contents: [
      { contents: [{ item_type: 'playlist', title: '추천 재생목록' }] },
      { contents: names.map((title) => ({ item_type: 'artist', title })) },
    ],
  }
}

/** YouTube 검색어 기록 (YouTube 곡은 받을 때 다시 찾지 않는지, 검색 캐시가 도는지 확인용) */
export const youtubeSearches: string[] = []
/** YouTube 검색이 막힌 상황 (true면 검색이 실패한다) */
export const youtubeDown = { on: false }

/**
 * iTunes 카탈로그엔 없는 영상 (설정 '유튜브 소스 사용' 검색용). 검색어에 keyword가 들어 있으면 나온다.
 * 곡 매칭 검색('아티스트 제목')엔 걸리지 않는 낱말만 쓴다
 */
export const YT_ONLY: { keyword: string; videoId: string; title: string; channel: string; durationSec: number | null; thumbnail?: string }[] = [
  { keyword: 'paper boat', videoId: 'ytonlyA0001', title: '[MV] Moonlit Band - Paper Boat (Official Video)', channel: 'Indie Label Records', durationSec: 201, thumbnail: 'https://i.ytimg.com/vi/ytonlyA0001/hq720.jpg?sqp=-oaymw&rs=AOn4CL' },
  { keyword: 'paper boat', videoId: 'ytonlyB0002', title: 'Paper Boat (Acoustic)', channel: 'Moonlit Band - Topic', durationSec: 189 },
  // 곡이 아닌 것: 모음집(너무 김), 라이브 방송(길이 없음)
  { keyword: 'paper boat', videoId: 'ytonlyC0003', title: 'Moonlit Band Full Album | 1 hour', channel: 'Playlist Zone', durationSec: 3600 },
  { keyword: 'paper boat', videoId: 'ytonlyD0004', title: 'Moonlit Band LIVE now', channel: 'Moonlit Band', durationSec: null },
  // iTunes에도 있는 곡(Ditto)의 공식 음원 → 같은 노래라 빠져야 한다. 나머지 둘은 커버라 남는다
  { keyword: 'newjeans cover', videoId: 'ytcover0001', title: 'NewJeans - Hype Boy (Cover by Jay)', channel: 'Jay Covers', durationSec: 195 },
  { keyword: 'newjeans cover', videoId: 'ytdupeD0001', title: 'Ditto', channel: 'NewJeans - Topic', durationSec: 185 },
  { keyword: 'newjeans cover', videoId: 'ytcover0002', title: 'OMG | Piano cover', channel: 'Piano Room', durationSec: 240 },
  // iTunes 곡(Blueming)의 음원으로 이미 쓰는 영상
  { keyword: 'flower mv', videoId: 'vid00001003', title: 'IU Blueming flower MV', channel: 'IU Official', durationSec: 217 },
]

/** 실제 YouTube처럼: "아티스트 - 제목 (Official Audio)" + "아티스트 - Topic" 채널 */
export function fakeSearchVideos(query: string) {
  const q = query.toLowerCase()
  youtubeSearches.push(query)
  if (youtubeDown.on) throw new Error('[fake] youtube blocked')
  const only = YT_ONLY.filter((v) => q.includes(v.keyword)).map(({ keyword: _, ...v }) => ({ ...v, artists: [v.channel.replace(/ - Topic$/, '')] }))
  const songs = SONGS.filter(
    (s) => !youtubeMissing.has(s.id) && [s.us, s.kr].some((n) => n && q.includes(n[0].toLowerCase()) && q.includes(n[1].toLowerCase())),
  ).map((s) => ({
    videoId: fakeVideoId(s.id),
    title: `${s.us[1]} - ${s.us[0]} (Official Audio)`,
    artists: [s.us[1]],
    channel: `${s.us[1]} - Topic`,
    durationSec: Math.round(s.ms / 1000) as number | null,
  }))
  return [...songs, ...only]
}
