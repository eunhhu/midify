import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { lyrics } from '../../src/db/schema.ts'
import {
  addToPlaylist,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  likedItunesIds,
  likedTracks,
  listPlaylists,
  moveInPlaylist,
  playHistory,
  recentTracks,
  recordPlay,
  removeFromPlaylist,
  setLike,
  updatePlaylist,
} from '../../src/library/library.ts'
import { ensureLyrics } from '../../src/library/lyrics.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { netCalls } from './fake-net.ts'
import { freshUser } from './helpers.ts'

describe('좋아요', () => {
  test('사용자별로 따로, 최근 것부터', async () => {
    const a = await freshUser('likea')
    const b = await freshUser('likeb')
    expect(await setLike(a, 1001, true)).toBe(true)
    await Bun.sleep(5)
    await setLike(a, 2001, true)
    await setLike(a, 2001, true) // 두 번 눌러도 하나
    await setLike(b, 3001, true)

    expect((await likedItunesIds(a)).sort()).toEqual([1001, 2001])
    expect((await likedTracks(a)).map((t) => t.itunesId)).toEqual([2001, 1001])
    expect(await likedItunesIds(b)).toEqual([3001])

    await setLike(a, 1001, false)
    expect(await likedItunesIds(a)).toEqual([2001])
  })
})

describe('플레이리스트', () => {
  test('만들기 · 추가(중복 제거) · 빼기 · 이름 바꾸기 · 지우기', async () => {
    const u = await freshUser('pl')
    const info = await createPlaylist(u, '  드라이브  ')
    expect(info).toMatchObject({ name: '드라이브', count: 0, artwork: [] })

    expect(await addToPlaylist(u, info.id, [1001, 1002, 1001])).toBe(2)
    expect(await addToPlaylist(u, info.id, [1002, 2001, 2002, 3001])).toBe(3)

    let pl = await getPlaylist(u, info.id)
    expect(pl!.tracks.map((t) => t.itunesId)).toEqual([1001, 1002, 2001, 2002, 3001])
    expect(pl!.artwork).toHaveLength(4)
    expect(new Set(pl!.artwork).size).toBe(4) // 같은 아트워크 반복 없음
    expect(pl!.count).toBe(5)

    expect(await removeFromPlaylist(u, info.id, 1)).toBe(true)
    expect(await updatePlaylist(u, info.id, { name: '밤 드라이브' })).toBe(true)
    pl = await getPlaylist(u, info.id)
    expect(pl!.name).toBe('밤 드라이브')
    expect(pl!.tracks.map((t) => t.itunesId)).toEqual([1001, 2001, 2002, 3001])

    const second = await createPlaylist(u, '운동', await ensureTracks([4001]))
    expect((await listPlaylists(u)).map((p) => p.id)).toEqual([second.id, info.id]) // 최근 수정 순

    expect(await deletePlaylist(u, info.id)).toBe(true)
    expect(await getPlaylist(u, info.id)).toBeNull()
  })

  test('제자리에 다시 넣기(빼기 되돌리기) · 순서 바꾸기', async () => {
    const u = await freshUser('plmove')
    const info = await createPlaylist(u, '순서', await ensureTracks([1001, 1002, 1003]))
    expect(await removeFromPlaylist(u, info.id, 1)).toBe(true)
    expect(await addToPlaylist(u, info.id, [1002], 1)).toBe(1)
    expect((await getPlaylist(u, info.id))!.tracks.map((t) => t.itunesId)).toEqual([1001, 1002, 1003])
    expect(await moveInPlaylist(u, info.id, 2, 0)).toBe(true)
    expect((await getPlaylist(u, info.id))!.tracks.map((t) => t.itunesId)).toEqual([1003, 1001, 1002])
    expect(await moveInPlaylist(u, info.id, 5, 0)).toBe(false)
    const other = await freshUser('plmove-other')
    expect(await moveInPlaylist(other, info.id, 0, 1)).toBeNull()
  })

  test('남의 플레이리스트는 보지도 고치지도 못한다', async () => {
    const owner = await freshUser('owner')
    const other = await freshUser('other')
    const p = await createPlaylist(owner, '내 거', await ensureTracks([1001]))
    expect(await getPlaylist(other, p.id)).toBeNull()
    expect(await addToPlaylist(other, p.id, [2001])).toBeNull()
    expect(await removeFromPlaylist(other, p.id, 0)).toBeNull()
    expect(await updatePlaylist(other, p.id, { name: 'x' })).toBeNull()
    expect(await deletePlaylist(other, p.id)).toBe(false)
    expect((await getPlaylist(owner, p.id))!.count).toBe(1)
  })
})

describe('재생 기록', () => {
  test('30초 미만 건너뛰기는 기록하지 않는다', async () => {
    const u = await freshUser('plays')
    const [a, b, c] = await ensureTracks([1001, 1002, 1003])
    expect(await recordPlay(u, { trackId: a!, listenedSec: 5, completed: false })).toBe(false)
    expect(await recordPlay(u, { trackId: a!, listenedSec: 31, completed: false })).toBe(true)
    await Bun.sleep(5)
    expect(await recordPlay(u, { trackId: b!, prevTrackId: a, listenedSec: 20, completed: true })).toBe(true) // 짧은 곡 끝까지
    await Bun.sleep(5)
    await recordPlay(u, { trackId: c!, prevTrackId: b, listenedSec: 200, completed: true })
    await Bun.sleep(5)
    await recordPlay(u, { trackId: a!, prevTrackId: c, listenedSec: 200, completed: true })
    // 같은 곡 여러 번 → 최근 들은 순으로 한 번씩
    expect((await recentTracks(u)).map((t) => t.itunesId)).toEqual([1001, 1003, 1002])
  })

  test('기록 화면: 곡마다 한 줄(들은 횟수·마지막 시각), 쪽을 나눠도 빠지거나 겹치지 않는다', async () => {
    const u = await freshUser('history')
    const other = await freshUser('history-other')
    const [a, b, c] = await ensureTracks([2001, 2002, 2003])
    for (const id of [a!, b!, a!, c!]) {
      await recordPlay(u, { trackId: id, listenedSec: 200, completed: true })
      await Bun.sleep(3)
    }
    await recordPlay(other, { trackId: b!, listenedSec: 200, completed: true }) // 남의 기록은 안 섞인다

    const p1 = await playHistory(u, { limit: 2 })
    expect(p1.items.map((t) => t.itunesId)).toEqual([2003, 2001])
    expect(p1.items.map((t) => t.plays)).toEqual([1, 2])
    expect(Date.parse(p1.items[0]!.playedAt)).toBeGreaterThan(Date.parse(p1.items[1]!.playedAt))
    expect(p1.next).not.toBeNull()
    const p2 = await playHistory(u, { before: p1.next!, limit: 2 })
    expect(p2.items.map((t) => t.itunesId)).toEqual([2002])
    expect(p2.next).toBeNull()
    expect((await playHistory(other)).items.map((t) => t.itunesId)).toEqual([2002])
  })
})

describe('가사 (LRCLIB 캐시)', () => {
  test('찾은 가사와 못 찾은 결과를 모두 캐시한다', async () => {
    const [lilac, perfect] = await ensureTracks([1001, 4002])
    const before = netCalls('lrclib.net')
    const l = await ensureLyrics(lilac!)
    expect(l).toMatchObject({ found: true, instrumental: false })
    expect(l!.synced).toContain('[00:05.50]')
    const none = await ensureLyrics(perfect!)
    expect(none).toMatchObject({ found: false, synced: null })
    const used = netCalls('lrclib.net') - before
    expect(used).toBeGreaterThan(0)

    await ensureLyrics(lilac!)
    await ensureLyrics(perfect!)
    expect(netCalls('lrclib.net') - before).toBe(used)
    expect(await db.select().from(lyrics).where(eq(lyrics.trackId, perfect!))).toHaveLength(1)
    expect(await ensureLyrics(99_999_999)).toBeNull()
  })
})
