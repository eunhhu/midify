/**
 * 설정 '유튜브 소스 사용': YouTube 영상을 곡으로 검색해 iTunes 곡과 섞어 쓴다.
 * YouTube 곡의 곡 키 = -trackId (library/tracks.ts). 큐·재생·좋아요·플레이리스트·자동 재생이 그 키로 돈다
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { eq, inArray } from 'drizzle-orm'
import { app } from '../../src/app.ts'
import { db } from '../../src/db/client.ts'
import { assets, plays, sources, tracks } from '../../src/db/schema.ts'
import { workOnce } from '../../src/ingest/worker.ts'
import { addToPlaylist, createPlaylist, getPlaylist, likedItunesIds, likedTracks, setLike } from '../../src/library/library.ts'
import { searchTracks } from '../../src/library/search.ts'
import { ensureTracks, resolveTracks, upsertYoutube } from '../../src/library/tracks.ts'
import { refreshOnce } from '../../src/match/refresh.ts'
import { autofill } from '../../src/queue/autofill.ts'
import { addToQueue, stateFor } from '../../src/queue/service.ts'
import { updateUser } from '../../src/users.ts'
import { downloads, fakeVideoId, youtubeDown, youtubeSearches } from './fake-net.ts'
import { freshUser, truncate } from './helpers.ts'

beforeEach(() => truncate('jobs', 'plays'))

const drain = async () => {
  while (await workOnce()) {}
}
const youtubeUser = async (label: string) => updateUser(await freshUser(label), { settings: { youtube: true } })
/** 검색해서 YouTube 곡 하나의 곡 키 */
const ytKey = async (q: string, videoId: string) => {
  const u = await youtubeUser('key')
  await searchTracks(u, q)
  const [row] = await db.select().from(tracks).where(eq(tracks.videoId, videoId))
  return { key: -row!.id, trackId: row!.id }
}

describe('검색', () => {
  test('설정을 끄면(기본) iTunes 결과만, YouTube엔 묻지도 않는다', async () => {
    const u = await freshUser('ytoff')
    expect(u.settings.youtube).toBe(false)
    const before = youtubeSearches.length
    expect(await searchTracks(u, 'Paper Boat')).toEqual([])
    expect((await searchTracks(u, 'Lilac')).every((t) => t.source === 'itunes')).toBe(true)
    expect(youtubeSearches.length).toBe(before)
  })

  test('켜면 YouTube 영상이 곡으로 나온다: 음수 곡 키, source, 다듬은 이름, 곡 길이가 아닌 건 뺀다', async () => {
    const u = await youtubeUser('yton')
    const r = await searchTracks(u, 'Moonlit Paper Boat')
    expect(r.map((t) => [t.source, t.artist, t.title, t.durationMs])).toEqual([
      ['youtube', 'Moonlit Band', 'Paper Boat', 201_000],
      ['youtube', 'Moonlit Band', 'Paper Boat (Acoustic)', 189_000],
    ])
    for (const t of r) {
      expect(t.trackId).toBeGreaterThan(0)
      expect(t.itunesId).toBe(-t.trackId!)
      expect(t.status).toBeNull()
    }
    expect(r[0]!.artworkUrl).toBe('https://i.ytimg.com/vi/ytonlyA0001/hq720.jpg')
    expect(r[1]!.artworkUrl).toBe('https://i.ytimg.com/vi/ytonlyB0002/mqdefault.jpg')
    const rows = await db.select().from(tracks).where(inArray(tracks.videoId, ['ytonlyA0001', 'ytonlyB0002', 'ytonlyC0003', 'ytonlyD0004']))
    expect(rows.map((row) => [row.videoId, row.source, row.itunesId]).sort()).toEqual([
      ['ytonlyA0001', 'youtube', null],
      ['ytonlyB0002', 'youtube', null],
    ])

    // 다시 찾아도 같은 곡(같은 키), YouTube엔 다시 묻지 않는다 (타이핑 검색이라 캐시)
    const before = youtubeSearches.length
    const again = await searchTracks(u, 'moonlit paper boat')
    expect(again.map((t) => t.itunesId)).toEqual(r.map((t) => t.itunesId))
    expect(youtubeSearches.length).toBe(before)
  })

  test('같은 노래가 iTunes 결과에 있으면 YouTube 쪽은 빠지고, iTunes 두 곡마다 YouTube 한 곡', async () => {
    const u = await youtubeUser('ytmix')
    const r = await searchTracks(u, 'NewJeans cover')
    expect(r.map((t) => (t.source === 'itunes' ? t.itunesId : t.title))).toEqual([2001, 2002, 'Hype Boy (Cover by Jay)', 2003, 'OMG'])
    expect(r.map((t) => t.source)).toEqual(['itunes', 'itunes', 'youtube', 'itunes', 'youtube'])
    // Ditto 공식 음원(Topic)은 iTunes의 Ditto와 같은 노래 → 곡으로 만들지도 않는다
    expect(await db.select().from(tracks).where(eq(tracks.videoId, 'ytdupeD0001'))).toEqual([])
  })

  test('이미 iTunes 곡의 음원으로 쓰는 영상은 그 iTunes 곡으로 보여 준다', async () => {
    const [blueming] = await ensureTracks([1003])
    await db
      .insert(sources)
      .values({ trackId: blueming!, videoId: fakeVideoId(1003), title: 'IU - Blueming (Official Audio)', artists: 'IU', score: 90 })
      .onConflictDoNothing()
    const r = await searchTracks(await youtubeUser('ytknown'), 'flower mv')
    expect(r.map((t) => [t.source, t.itunesId, t.trackId])).toEqual([['itunes', 1003, blueming!]])
    expect(await db.select().from(tracks).where(eq(tracks.videoId, fakeVideoId(1003)))).toEqual([])
  })
})

describe('YouTube 곡을 다른 곡처럼', () => {
  test('큐에 넣으면 찾지 않고 그 영상을 바로 받는다 (매칭 다시 하기도 건드리지 않는다)', async () => {
    const { key, trackId } = await ytKey('Paper Boat', 'ytonlyA0001')
    const u = await freshUser('ytplay')
    let s = await addToQueue(u, [key], 'replace')
    expect(s.items[0]).toMatchObject({ trackId, itunesId: key, source: 'youtube', title: 'Paper Boat', status: 'pending' })

    const searches = youtubeSearches.length
    await drain()
    expect(youtubeSearches.length).toBe(searches)
    expect(downloads).toContain('ytonlyA0001')
    const [src] = await db.select().from(sources).where(eq(sources.trackId, trackId))
    expect(src).toMatchObject({ videoId: 'ytonlyA0001', manual: true, score: 100 })

    s = await stateFor(u)
    expect(s.items[0]!.status).toBe('ready')
    expect(s.playlistUrl).not.toBeNull()
  })

  test('iTunes 곡과 섞어 큐·좋아요·플레이리스트에 (순서 그대로)', async () => {
    const { key, trackId } = await ytKey('Paper Boat', 'ytonlyB0002')
    const u = await freshUser('ytlib')

    const s = await addToQueue(u, [1001, key, 2001], 'replace', { startAt: 1 })
    expect(s.items.map((i) => [i.itunesId, i.source])).toEqual([
      [1001, 'itunes'],
      [key, 'youtube'],
      [2001, 'itunes'],
    ])
    expect(s.cursorIndex).toBe(1)

    expect(await setLike(u, key, true)).toBe(true)
    expect(await setLike(u, 1001, true)).toBe(true)
    expect((await likedItunesIds(u)).sort((a, b) => a - b)).toEqual([key, 1001].sort((a, b) => a - b))
    expect((await likedTracks(u)).find((t) => t.trackId === trackId)).toMatchObject({ itunesId: key, source: 'youtube' })
    expect(await setLike(u, key, false)).toBe(true)
    expect(await likedItunesIds(u)).toEqual([1001])

    const pl = await createPlaylist(u, '섞어서')
    expect(await addToPlaylist(u, pl.id, [1001, key, 2001, key])).toBe(3)
    expect((await getPlaylist(u, pl.id))!.tracks.map((t) => [t.itunesId, t.source])).toEqual([
      [1001, 'itunes'],
      [key, 'youtube'],
      [2001, 'itunes'],
    ])
  })

  test('음수 키는 YouTube 곡만 가리킨다 (iTunes 곡의 -trackId, 없는 곡은 못 찾음)', async () => {
    const [lilac] = await ensureTracks([1001])
    const { key, trackId } = await ytKey('Paper Boat', 'ytonlyA0001')
    expect(await resolveTracks([-lilac!, key, -99_999_999])).toEqual([undefined, trackId, undefined])
  })

  test('자동 재생이 YouTube 곡을 추천해 곡 키로 이어 붙인다', async () => {
    const { key, trackId } = await ytKey('Paper Boat', 'ytonlyB0002')
    // 차트 국가 kr은 discover.test가 받는 횟수를 세므로 (차트는 프로세스 메모리에 캐시된다) 다른 나라로
    const u = await updateUser(await freshUser('ytauto'), { settings: { chartCountry: 'us' } })
    const [seed] = await ensureTracks([3002])
    const ago = new Date(Date.now() - 86_400_000)
    for (let i = 0; i < 2; i++) {
      await db.insert(plays).values([
        { userId: u.id, trackId: seed!, listenedSec: 180, completed: true, playedAt: ago },
        { userId: u.id, trackId, prevTrackId: seed!, listenedSec: 180, completed: true, playedAt: ago },
      ])
    }
    await addToQueue(u, [3002], 'replace')
    const r = await autofill(u)
    expect(r.added).toBe(3)
    expect(r.state.items[1]).toMatchObject({ trackId, itunesId: key, source: 'youtube' })
  })

  test('실패한 YouTube 곡을 매칭 다시 하기가 검색으로 찾으려 하지 않는다', async () => {
    const saved = await upsertYoutube([{ videoId: 'ytfail00001', title: 'Broken Song', artist: 'Nobody', durationMs: 200_000, artworkUrl: 'https://i.ytimg.com/vi/ytfail00001/hqdefault.jpg' }])
    const trackId = saved.get('ytfail00001')!
    await db.insert(assets).values({ trackId, status: 'failed', error: 'all clients failed' })
    const picked: number[] = []
    for (let i = 0; i < 8; i++) {
      const r = await refreshOnce()
      if (!('trackId' in r)) break
      picked.push(r.trackId)
    }
    expect(picked).not.toContain(trackId)
    expect(youtubeSearches.some((q) => q.includes('Broken Song'))).toBe(false)
  })
})

describe('API', () => {
  let base = ''
  beforeAll(() => {
    app.listen({ port: 0, hostname: '127.0.0.1' })
    base = `http://127.0.0.1:${app.server!.port}`
  })
  afterAll(() => app.stop(true))

  const who = `yt-${crypto.randomUUID().slice(0, 6)}@friends.test`
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { cookie: `midify_dev_user=${encodeURIComponent(who)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, data: (await res.json().catch(() => null)) as any }
  }

  test('설정 켜기 → 섞인 검색 → 음수 키로 좋아요·큐·링크', async () => {
    expect((await call('GET', '/api/me')).data.settings.youtube).toBe(false)
    expect((await call('GET', '/api/search?q=Paper%20Boat')).data).toEqual([])
    expect((await call('PATCH', '/api/me', { settings: { youtube: true } })).data.settings).toMatchObject({ youtube: true, autoplay: true })
    expect((await call('PATCH', '/api/me', { settings: { youtube: 'yes' } })).status).toBe(422)

    const found = (await call('GET', '/api/search?q=Paper%20Boat')).data
    expect(found.map((t: any) => t.source)).toEqual(['youtube', 'youtube'])
    const key: number = found[0].itunesId
    expect(key).toBeLessThan(0)

    expect((await call('PUT', `/api/likes/${key}`)).data).toEqual({ ok: true })
    expect((await call('GET', '/api/likes/ids')).data).toEqual([key])
    expect((await call('GET', `/api/links/${key}`)).data).toEqual({ artistId: null, collectionId: null })

    const q = await call('POST', '/api/queue/items', { itunesIds: [key, 1002], mode: 'replace' })
    expect(q.status).toBe(200)
    expect(q.data.items.map((i: any) => [i.itunesId, i.source])).toEqual([
      [key, 'youtube'],
      [1002, 'itunes'],
    ])
    expect((await call('DELETE', `/api/likes/${key}`)).data).toEqual({ ok: true })
    expect((await call('GET', '/api/likes/ids')).data).toEqual([])
  })
})

// 맨 끝에 둔다: YouTube 검색 실패 뒤엔 서버가 2분 동안 YouTube에 묻지 않으므로, 뒤에 오는 검색 테스트가 YouTube 결과를 못 받는다
describe('YouTube 검색이 막혔을 때', () => {
  test('iTunes 결과는 그대로 주고, 잠깐은 YouTube에 다시 묻지 않는다', async () => {
    const u = await youtubeUser('ytdown')
    youtubeDown.on = true
    try {
      const before = youtubeSearches.length
      const r = await searchTracks(u, 'NewJeans down')
      expect(r.map((t) => [t.source, t.itunesId])).toEqual([
        ['itunes', 2001],
        ['itunes', 2002],
        ['itunes', 2003],
      ])
      expect(youtubeSearches.length).toBe(before + 1)
      // 다음 검색(타이핑)은 YouTube를 건너뛴다
      expect((await searchTracks(u, 'NewJeans down again')).every((t) => t.source === 'itunes')).toBe(true)
      expect(youtubeSearches.length).toBe(before + 1)
    } finally {
      youtubeDown.on = false
    }
  })
})
