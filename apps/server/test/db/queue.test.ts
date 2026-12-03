import { beforeEach, describe, expect, test } from 'bun:test'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { jobs, queues, tracks } from '../../src/db/schema.ts'
import { PREFETCH_AHEAD, PRIORITY } from '../../src/ingest/jobs.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { addToQueue, clearQueue, moveInQueue, removeFromQueue, setCursor, setShuffle, stateFor } from '../../src/queue/service.ts'
import { netCalls } from './fake-net.ts'
import { freshUser, truncate } from './helpers.ts'

beforeEach(() => truncate('jobs'))

const itunesIdsOf = async (user: Awaited<ReturnType<typeof freshUser>>) => (await stateFor(user)).items.map((i) => i.itunesId)

describe('tracks (iTunes → DB)', () => {
  test('KR 표기로 저장하고 US 표기는 alt로 남긴다', async () => {
    const [id] = await ensureTracks([1001])
    const [t] = await db.select().from(tracks).where(eq(tracks.id, id!))
    expect(t).toMatchObject({ itunesId: 1001, title: '라일락', artist: '아이유', altTitle: 'Lilac', altArtist: 'IU', genre: 'K-Pop' })
    expect(t!.artworkUrl).toEndWith('/600x600bb.jpg')
  })

  test('한국 전용 발매곡은 KR 스토어에서 찾는다', async () => {
    const [id] = await ensureTracks([8001])
    const [t] = await db.select().from(tracks).where(eq(tracks.id, id!))
    expect(t).toMatchObject({ itunesId: 8001, title: 'Whiplash', artist: '에스파', altTitle: null, altArtist: null })
  })

  test('이미 있는 곡은 iTunes에 다시 묻지 않는다', async () => {
    await ensureTracks([2001, 2002])
    const before = netCalls('itunes.apple.com')
    const ids = await ensureTracks([2002, 2001, 2002])
    expect(netCalls('itunes.apple.com')).toBe(before)
    expect(ids).toHaveLength(3)
    // 입력 순서·중복 유지
    expect(ids[0]).toBe(ids[2]!)
    expect(ids[0]).not.toBe(ids[1]!)
  })
})

describe('queue (사용자별)', () => {
  test('replace / append / next', async () => {
    const u = await freshUser('q')
    let s = await addToQueue(u, [1001, 1002], 'replace')
    expect(s.items.map((i) => i.itunesId)).toEqual([1001, 1002])
    expect(s.items.every((i) => i.status === 'pending')).toBe(true)
    const v1 = s.version

    s = await addToQueue(u, [2001], 'append')
    expect(s.version).toBe(v1 + 1)
    s = await addToQueue(u, [3001], 'next') // 커서(0) 바로 뒤
    expect(s.items.map((i) => i.itunesId)).toEqual([1001, 3001, 1002, 2001])
    expect(s.items.map((i) => i.index)).toEqual([0, 1, 2, 3])

    s = await addToQueue(u, [4001, 4002], 'replace', { startAt: 1 })
    expect(s.items.map((i) => i.itunesId)).toEqual([4001, 4002])
    expect(s.cursorIndex).toBe(1)
  })

  test('목록에서 n번째 곡을 누르면, 못 찾은 곡이 빠져도 그 곡부터 재생', async () => {
    const u = await freshUser('align')
    // 9999999는 어디에도 없는 곡 → 빠진다. 누른 건 3번째(2001)
    const s = await addToQueue(u, [1001, 9_999_999, 2001, 8001], 'replace', { startAt: 2 })
    expect(s.items.map((i) => i.itunesId)).toEqual([1001, 2001, 8001])
    expect(s.items[s.cursorIndex]!.itunesId).toBe(2001)
  })

  test('친구끼리 큐가 섞이지 않는다', async () => {
    const a = await freshUser('alice')
    const b = await freshUser('bob')
    await addToQueue(a, [1001, 1002], 'replace')
    await addToQueue(b, [2001], 'replace')
    expect(await itunesIdsOf(a)).toEqual([1001, 1002])
    expect(await itunesIdsOf(b)).toEqual([2001])
    const qa = (await stateFor(a)).id
    const qb = (await stateFor(b)).id
    expect(qa).not.toBe(qb)
  })

  test('오래된 version으로 지우면 거절, 지우면 커서가 따라간다', async () => {
    const u = await freshUser('rm')
    const s = await addToQueue(u, [1001, 1002, 1003, 1004], 'replace', { startAt: 2 })
    expect(await removeFromQueue(u, 0, s.version - 1)).toBeNull()
    const after = await removeFromQueue(u, 0, s.version)
    expect(after!.items.map((i) => i.itunesId)).toEqual([1002, 1003, 1004])
    expect(after!.cursorIndex).toBe(1) // 여전히 1003
  })

  test('셔플: 지금 곡과 이어 듣기 위치는 그대로, 나머지만 섞고, 끄면 원래 순서의 그 자리로', async () => {
    const u = await freshUser('shuf')
    const ids = [1001, 1002, 1003, 2001, 2002, 3001]
    let s = await addToQueue(u, ids, 'replace', { startAt: 2 })
    await setCursor(u, { version: s.version, index: 2, positionSec: 42 })
    s = await setShuffle(u, true)
    expect(s.shuffle).toBe(true)
    expect(s.items[0]!.itunesId).toBe(1003) // 지금 곡이 맨 앞(커서)
    expect(s.cursorIndex).toBe(0)
    expect(s.cursorSec).toBe(42)
    expect([...s.items.map((i) => i.itunesId)].sort()).toEqual([...ids].sort())

    // 셔플 중에 끼우고 붙이고 빼도 원래 순서에 똑같이 반영된다
    s = await addToQueue(u, [8001], 'next')
    expect(s.items[1]!.itunesId).toBe(8001)
    s = await addToQueue(u, [2003], 'append')
    s = (await removeFromQueue(u, s.items.findIndex((i) => i.itunesId === 1001), s.version))!
    s = await setShuffle(u, false)
    expect(s.shuffle).toBe(false)
    expect(s.items.map((i) => i.itunesId)).toEqual([1002, 1003, 8001, 2001, 2002, 3001, 2003])
    expect(s.cursorIndex).toBe(1) // 1003
    expect(s.cursorSec).toBe(42)
  })

  test('셔플 중 목록 재생: 고른 곡부터 나머지는 섞어서, shuffle=false면 순서대로', async () => {
    const u = await freshUser('shufplay')
    await setShuffle(u, true)
    let s = await addToQueue(u, [1001, 1002, 1003, 2001], 'replace', { startAt: 3 })
    expect(s.shuffle).toBe(true)
    expect(s.items[0]!.itunesId).toBe(2001)
    expect(s.cursorIndex).toBe(0)
    s = await addToQueue(u, [1001, 1002, 1003], 'replace', { startAt: 1, shuffle: false })
    expect(s.shuffle).toBe(false)
    expect(s.items.map((i) => i.itunesId)).toEqual([1001, 1002, 1003])
    expect(s.cursorIndex).toBe(1)
  })

  test('동시에 온 이어 듣기 커서(옛 버전)가 셔플이 옮긴 커서를 덮어쓰지 않는다', async () => {
    const u = await freshUser('race')
    const ids = [1001, 1002, 1003, 2001, 2002, 3001]
    let s = await addToQueue(u, ids, 'replace', { startAt: 3 })
    s = await setCursor(u, { version: s.version, index: 3, positionSec: 10 }).then(() => setShuffle(u, true))
    expect(s.items[0]!.itunesId).toBe(2001)
    // 일시정지하며 보낸 커서(셔플 켠 버전, 맨 앞 곡)와 셔플 끄기가 한꺼번에 도착
    const [off] = await Promise.all([setShuffle(u, false), setCursor(u, { version: s.version, index: 0, positionSec: 12 })])
    expect(off.items.map((i) => i.itunesId)).toEqual(ids)
    expect(off.cursorIndex).toBe(3) // 2001 자리
    const now = await stateFor(u)
    expect(now.cursorIndex).toBe(3)
    expect(now.items[now.cursorIndex]!.itunesId).toBe(2001)
  })

  test('순서 바꾸기: 지금 곡은 커서가 따라가고, 옛 version이면 거절', async () => {
    const u = await freshUser('move')
    const s = await addToQueue(u, [1001, 1002, 1003, 1004, 2001], 'replace', { startAt: 2 }) // 지금 곡 1003
    expect(await moveInQueue(u, 4, 3, s.version - 1)).toBeNull()
    let r = (await moveInQueue(u, 4, 3, s.version))!
    expect(r.items.map((i) => i.itunesId)).toEqual([1001, 1002, 1003, 2001, 1004])
    expect(r.cursorIndex).toBe(2)
    r = (await moveInQueue(u, 0, 4, r.version))! // 지금 곡 앞에서 뒤로 → 커서가 한 칸 앞으로
    expect(r.items.map((i) => i.itunesId)).toEqual([1002, 1003, 2001, 1004, 1001])
    expect(r.cursorIndex).toBe(1)
    r = (await moveInQueue(u, 1, 3, r.version))! // 지금 곡을 옮기면 커서도 같이
    expect(r.items[r.cursorIndex]!.itunesId).toBe(1003)
    expect(r.cursorIndex).toBe(3)
  })

  test('지금 곡 앞에 끼우면(빼기 되돌리기) 지금 곡은 그대로', async () => {
    const u = await freshUser('undo')
    const s = await addToQueue(u, [1001, 1002, 1003], 'replace', { startAt: 2 })
    const removed = (await removeFromQueue(u, 0, s.version))!
    expect(removed.cursorIndex).toBe(1)
    const back = await addToQueue(u, [1001], 'next', { after: -1 })
    expect(back.items.map((i) => i.itunesId)).toEqual([1001, 1002, 1003])
    expect(back.items[back.cursorIndex]!.itunesId).toBe(1003)
  })

  test('clear는 지금 곡만 남긴다', async () => {
    const u = await freshUser('clear')
    await addToQueue(u, [1001, 1002, 1003], 'replace', { startAt: 1 })
    const s = await clearQueue(u)
    expect(s.items.map((i) => i.itunesId)).toEqual([1002])
    expect(s.cursorIndex).toBe(0)
  })

  test('커서 주변만 미리 받는다 (prefetch window)', async () => {
    const u = await freshUser('window')
    const all = [1001, 1002, 1003, 1004, 2001, 2002, 2003, 3001, 3002]
    const s = await addToQueue(u, all, 'replace')
    const trackIds = s.items.map((i) => i.trackId)

    let js = await db.select().from(jobs).where(inArray(jobs.trackId, trackIds))
    expect(js).toHaveLength(1 + PREFETCH_AHEAD)
    expect(js.find((j) => j.trackId === trackIds[0])!.priority).toBe(PRIORITY.now)
    expect(js.find((j) => j.trackId === trackIds[1])!.priority).toBe(PRIORITY.next)

    // 커서 이동: 오래된 version이면 무시
    expect(await setCursor(u, { version: s.version - 1, index: 4, positionSec: 0 })).toBe(false)
    expect(await setCursor(u, { version: s.version, index: 4, positionSec: 12.5 })).toBe(true)
    js = await db.select().from(jobs).where(inArray(jobs.trackId, trackIds))
    expect(js.map((j) => j.trackId).sort()).toEqual(trackIds.slice(0, 9).sort())
    expect(js.find((j) => j.trackId === trackIds[4])!.priority).toBe(PRIORITY.now)

    // 이어 듣기 위치 저장
    const [q] = await db.select().from(queues).where(eq(queues.userId, u.id))
    expect(q).toMatchObject({ cursorIndex: 4, cursorSec: 12.5 })
    // 같은 곡 안에서 위치만 바뀌면 작업을 다시 만들지 않는다
    expect(await setCursor(u, { version: s.version, index: 4, positionSec: 40 })).toBe(true)
    expect(await db.select().from(jobs).where(inArray(jobs.trackId, trackIds))).toHaveLength(9)
  })

  test('같은 곡이 여러 큐에 있어도 작업은 하나', async () => {
    const a = await freshUser('dupa')
    const b = await freshUser('dupb')
    await addToQueue(a, [5001], 'replace')
    await addToQueue(b, [5001], 'replace')
    const [id] = await ensureTracks([5001])
    expect(await db.select().from(jobs).where(eq(jobs.trackId, id!))).toHaveLength(1)
  })
})
