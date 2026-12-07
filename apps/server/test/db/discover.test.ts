import { beforeEach, describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { env } from '../../src/env.ts'
import { db } from '../../src/db/client.ts'
import { plays, sources, users, type UserSettings } from '../../src/db/schema.ts'
import { chart, chartFetch } from '../../src/discover/charts.ts'
import { recommend } from '../../src/discover/recommend.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { autofill, homeRecommendations } from '../../src/queue/autofill.ts'
import { addToQueue, setCursor } from '../../src/queue/service.ts'
import { invalidateUser, updateUser, userById } from '../../src/users.ts'
import { fakeAlbumId, fakeVideoId, netCalls, rssFlaky } from './fake-net.ts'
import { freshUser, truncate } from './helpers.ts'

beforeEach(() => truncate('plays', 'jobs'))

const ago = (days: number) => new Date(Date.now() - days * 86_400_000)

async function play(userId: number, trackId: number, opts: { prev?: number; at?: Date } = {}) {
  await db.insert(plays).values({ userId, trackId, prevTrackId: opts.prev ?? null, listenedSec: 180, completed: true, playedAt: opts.at ?? new Date() })
}

describe('차트 (Apple RSS)', () => {
  test('국가별 차트, 이미 아는 곡엔 trackId·상태를 붙이고 1시간 캐시', async () => {
    await ensureTracks([2001])
    const before = netCalls('rss.marketingtools.apple.com')
    const kr = await chart('kr', 5)
    expect(kr.entries.map((e) => e.itunesId)).toEqual([2001, 5001, 1001, 4001, 3001])
    expect(kr.entries[0]!.trackId).not.toBeNull()
    expect(kr.entries[1]).toMatchObject({ title: '봄날', artist: '방탄소년단', rank: 2, genre: 'K-Pop' })
    await chart('kr', 3)
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(1)
    await expect(chart('de')).rejects.toThrow('502')
  })

  test('RSS가 실패하면 마지막으로 받아둔 차트(디스크)를 쓴다', async () => {
    // gb는 가짜망에서 항상 502. 2시간 전에 받아둔 게 디스크에 있다고 치자
    const file = join(env.mediaDir, 'cache', 'charts', 'gb.json')
    await mkdir(dirname(file), { recursive: true })
    const at = Date.now() - 2 * 3_600_000
    await Bun.write(file, JSON.stringify({ at, entries: [{ rank: 1, itunesId: 4001, title: 'Shape of You', artist: 'Ed Sheeran', album: null, durationMs: null, artworkUrl: null, genre: 'Pop', releaseDate: null }] }))
    const before = netCalls('rss.marketingtools.apple.com')
    const gb = await chart('gb')
    expect(gb.updatedAt).toBe(new Date(at).toISOString())
    expect(gb.entries.map((e) => e.itunesId)).toEqual([4001])
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(3) // 5xx라 몇 번 더 받아봤다

    // 방금 다 실패했으니 한동안은 다시 안 두드리고 옛것을 바로 준다
    const t0 = performance.now()
    expect((await chart('gb', 10, { background: true })).entries).toHaveLength(1)
    expect((await chart('gb')).entries).toHaveLength(1)
    expect(performance.now() - t0).toBeLessThan(200)
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(3)
  })

  test('RSS가 504를 주면 다시 받아본다', async () => {
    rssFlaky.fail = 2
    const before = netCalls('rss.marketingtools.apple.com')
    const au = await chart('au')
    expect(au.entries.map((e) => e.itunesId)).toEqual([3001, 4001])
    expect(netCalls('rss.marketingtools.apple.com') - before).toBe(3)
    expect(rssFlaky.fail).toBe(0)
  })

  test('받아 둔 게 없는 나라를 처음 열 때 RSS가 느리면 오래 안 기다리고 빈 차트, 받는 건 뒤에서 마저', async () => {
    const wait = chartFetch.firstWaitMs
    chartFetch.firstWaitMs = 100
    rssFlaky.delayMs = 400
    try {
      const t0 = performance.now()
      expect((await chart('ca')).entries).toEqual([])
      expect(performance.now() - t0).toBeLessThan(300)
      await Bun.sleep(400)
      expect((await chart('ca')).entries.map((e) => e.itunesId)).toEqual([4002])
    } finally {
      chartFetch.firstWaitMs = wait
      rssFlaky.delayMs = 0
    }
  })
})

describe('추천', () => {
  test('이 곡 다음에 내가 이어 들은 곡이 1순위 (flow). 다른 사람 기록은 쓰지 않는다', async () => {
    const [lilac, ditto, lights] = await ensureTracks([1001, 2002, 3001])
    const me = await freshUser('rme')
    for (let i = 0; i < 2; i++) {
      await play(me.id, lilac!, { at: ago(1) })
      await play(me.id, lights!, { prev: lilac, at: ago(1) })
    }
    // 다른 사람이 lilac 다음에 ditto를 아무리 들어도 내 추천엔 flow로 안 나온다
    const others = await Promise.all([freshUser('ra'), freshUser('rb'), freshUser('rc')])
    for (const o of others) await play(o.id, ditto!, { prev: lilac, at: ago(1) })
    const recs = await recommend(me, { seeds: [lilac!], limit: 8 })
    expect(recs[0]).toMatchObject({ itunesId: 3001, reason: 'flow' })
    expect(recs.find((r) => r.itunesId === 2002)?.reason).not.toBe('flow')
    // 시드 자신은 안 나오고, 같은 아티스트(아이유) 곡이 artist 이유로 섞인다
    expect(recs.some((r) => r.itunesId === 1001)).toBe(false)
    expect(recs.some((r) => r.reason === 'artist' && r.artist === '아이유')).toBe(true)
    // 아티스트당 최대 2곡
    const perArtist = new Map<string, number>()
    for (const r of recs) perArtist.set(r.artist, (perArtist.get(r.artist) ?? 0) + 1)
    expect(Math.max(...perArtist.values())).toBeLessThanOrEqual(2)
    // 같은 노래의 다른 발매본은 하나만
    expect(recs.filter((r) => r.title === 'Celebrity')).toHaveLength(1)
  })

  test('제외 목록과 최근 3시간 내 들은 곡은 빼고, 데이터 없으면 차트로 채운다', async () => {
    const me = await freshUser('cold')
    const cold = await recommend(me, { seeds: [], limit: 5 })
    expect(cold.length).toBeGreaterThan(0)
    expect(cold.every((r) => r.reason === 'chart')).toBe(true)

    const [hype] = await ensureTracks([2001])
    await play(me.id, hype!)
    const after = await recommend(me, { seeds: [], limit: 5 })
    expect(after.some((r) => r.itunesId === 2001)).toBe(false)

    const [spring] = await ensureTracks([5001])
    const ex = await recommend(me, { seeds: [], exclude: [spring!], limit: 5 })
    expect(ex.some((r) => r.itunesId === 5001)).toBe(false)
  })

  test('비슷한 아티스트(YouTube Music) 곡이 similar로 섞이고, 시드와 장르가 같은 쪽이 앞선다', async () => {
    const [lilac] = await ensureTracks([1001])
    await db
      .insert(sources)
      .values({ trackId: lilac!, videoId: fakeVideoId(1001), title: 'Lilac', artists: 'IU', score: 90 })
      .onConflictDoUpdate({ target: sources.trackId, set: { videoId: fakeVideoId(1001) } })
    const me = await freshUser('similar')
    const recs = await recommend(me, { seeds: [lilac!], limit: 10 })
    const similar = recs.filter((r) => r.reason === 'similar')
    // 'NewJeans (뉴진스)' → iTunes 아티스트 NewJeans
    expect(similar.some((r) => r.artist === 'NewJeans')).toBe(true)
    // 시드 본인(아이유)은 비슷한 아티스트로 치지 않는다 (같은 아티스트 이유로만)
    expect(similar.some((r) => r.artist === '아이유')).toBe(false)
    // K-Pop(시드와 같음)인 NewJeans가 R&B/Soul인 The Weeknd보다 앞
    const nj = recs.findIndex((r) => r.artist === 'NewJeans')
    const wk = recs.findIndex((r) => r.artist === 'The Weeknd')
    if (wk >= 0) expect(nj).toBeLessThan(wk)
  })

  test('곡 영상의 관련 항목이 비어 오면 같은 아티스트의 다른 곡 영상, 그다음 거꾸로(나를 비슷하다고 한 아티스트)', async () => {
    const [freshStart, freshAir, echoOne, alone] = await ensureTracks([7301, 7302, 7311, 7321])
    const source = (trackId: number, itunesId: number) =>
      db
        .insert(sources)
        .values({ trackId, videoId: fakeVideoId(itunesId), title: 't', artists: 'a', score: 90 })
        .onConflictDoUpdate({ target: sources.trackId, set: { videoId: fakeVideoId(itunesId) } })
    // Fresh Start 영상은 관련 항목이 비어 온다(가짜망에 없음). 같은 아티스트의 Fresh Air 영상엔 Echo Crew
    await source(freshStart!, 7301)
    await source(freshAir!, 7302)
    const me = await freshUser('sim-fallback')
    const a = await recommend(me, { seeds: [freshStart!], limit: 10 })
    expect(a.some((r) => r.artist === 'Echo Crew' && r.reason === 'similar')).toBe(true)

    // Lone Star는 곡 하나뿐이고 영상도 비어 온다. Echo Crew 목록이 'Lone Star (론스타)'를 비슷하다고 했으니 거꾸로 Echo Crew
    await source(echoOne!, 7311)
    await source(alone!, 7321)
    await recommend(me, { seeds: [echoOne!], limit: 5 }) // Echo Crew 목록을 받아 둔다
    const b = await recommend(me, { seeds: [alone!], limit: 10 })
    expect(b.some((r) => r.artist === 'Echo Crew' && r.reason === 'similar')).toBe(true)
  })

  test('비슷한 아티스트를 어디서도 모르면 내가 들은 같은 장르 곡을 similar로 (다른 장르는 아님)', async () => {
    const [bloom, cat, dog] = await ensureTracks([7331, 7341, 7351])
    const me = await freshUser('sim-genre')
    await play(me.id, cat!, { at: ago(1) })
    await play(me.id, dog!, { at: ago(1) })
    const recs = await recommend(me, { seeds: [bloom!], limit: 10 })
    expect(recs.find((r) => r.itunesId === 7341)?.reason).toBe('similar')
    expect(recs.find((r) => r.itunesId === 7351)?.reason).not.toBe('similar')
  })

  test('홈 추천은 최근 들은 곡·좋아요를 시드로 쓴다', async () => {
    const me = await freshUser('home')
    const [ditto] = await ensureTracks([2002])
    await play(me.id, ditto!, { at: ago(1) })
    const recs = await homeRecommendations(me, 6)
    expect(recs.some((r) => r.artist === 'NewJeans' && r.reason === 'artist')).toBe(true)
    expect(recs.some((r) => r.itunesId === 2002)).toBe(false)
  })
})

describe('자동 재생 (autofill)', () => {
  test('남은 곡이 3곡 미만일 때만, 큐에 없는 곡으로 3개 붙인다', async () => {
    const me = await freshUser('auto')
    let s = await addToQueue(me, [1001, 1002], 'replace')
    const r1 = await autofill(me)
    expect(r1.added).toBe(3)
    expect(r1.state.items).toHaveLength(5)
    const ids = r1.state.items.map((i) => i.itunesId)
    expect(new Set(ids).size).toBe(5)

    // 이제 남은 곡 4개 → 더 안 붙인다 (곡 경계마다 불러도 안전)
    expect((await autofill(me)).added).toBe(0)

    // 끝 근처로 가면 다시 붙인다
    s = r1.state
    await setCursor(me, { version: s.version, index: 3, positionSec: 0 })
    expect((await autofill(me)).added).toBe(3)

    // 반복 중엔 큐가 처음으로 돌아가니 안 붙인다
    const loop = await updateUser(me, { settings: { repeat: 'all' } })
    await addToQueue(loop, [3001], 'replace')
    expect((await autofill(loop)).added).toBe(0)

    // 자동 재생 끄면(큐만 재생) 안 붙인다
    const off = await updateUser(loop, { settings: { autoplay: false, repeat: 'off' } })
    await addToQueue(off, [3001], 'replace')
    expect((await autofill(off)).added).toBe(0)
  })

  test('반복 설정이 생기기 전에 저장된 사용자도 자동 재생은 그대로 (빠진 설정 키는 기본값)', async () => {
    const made = await freshUser('legacy')
    await db.update(users).set({ settings: { autoplay: true, chartCountry: 'kr' } as UserSettings }).where(eq(users.id, made.id))
    invalidateUser(made)
    const me = (await userById(made.id))!
    expect(me.settings.repeat).toBe('off')
    await addToQueue(me, [1001, 1002], 'replace')
    expect((await autofill(me)).added).toBe(3)
  })
})

describe('아티스트 · 앨범 화면 (iTunes lookup)', () => {
  test('아티스트: 한글 표기, 그 아티스트의 곡과 앨범(최신순), 앨범: 트랙 순서대로', async () => {
    const { artistPage, albumPage, trackLinks } = await import('../../src/sources/itunes.ts')
    const a = await artistPage(1)
    expect(a.name).toBe('아이유')
    // 같은 곡의 다른 발매본(Celebrity 싱글)은 하나만
    expect(a.songs.map((s) => s.itunesId)).toEqual([1001, 1002, 1003, 1004])
    expect(a.albums.map((x) => x.title).sort()).toEqual(['Celebrity - Single', 'Eight', 'LILAC', 'Love poem'])

    const links = await trackLinks(1002)
    expect(links).toEqual({ artistId: 1, collectionId: fakeAlbumId('LILAC') })
    const al = await albumPage(links.collectionId!)
    expect(al!.album).toMatchObject({ title: 'LILAC', artist: '아이유', trackCount: 2 })
    expect(al!.songs.map((s) => [s.itunesId, s.title])).toEqual([
      [1001, '라일락'],
      [1002, 'Celebrity'],
    ])
    expect(await albumPage(799_999)).toBeNull()
  })
})
