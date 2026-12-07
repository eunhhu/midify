/** 음량 평준화: 받을 때 라우드니스를 저장하고 큐 곡마다 내려준다. 예전에 받은 곡은 천천히 채운다 */
import { beforeEach, describe, expect, test } from 'bun:test'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { assets, jobs } from '../../src/db/schema.ts'
import { backfillLoudnessOnce } from '../../src/ingest/loudness.ts'
import { workOnce } from '../../src/ingest/worker.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { addToQueue, stateFor } from '../../src/queue/service.ts'
import { downloads, fakeVideoId, LOUDNESS, loudnessCalls, loudnessFails } from './fake-net.ts'
import { freshUser, truncate } from './helpers.ts'

beforeEach(async () => {
  await truncate('jobs')
  LOUDNESS.clear()
  loudnessFails.clear()
  loudnessCalls.length = 0
  downloads.length = 0
})

const drain = async () => {
  while (await workOnce()) {}
}
/** 다른 테스트 파일이 이미 받아 둔 곡일 수 있다: 처음부터 다시 받게 지운다 */
const forget = async (itunesIds: number[]) => {
  const ids = await ensureTracks(itunesIds)
  await db.delete(assets).where(inArray(assets.trackId, ids))
}

describe('라우드니스', () => {
  test('받을 때 저장하고 큐 곡마다 loudnessDb로 내려준다 (값이 없으면 null)', async () => {
    LOUDNESS.set(fakeVideoId(1001), 8.25)
    LOUDNESS.set(fakeVideoId(1002), null)
    await forget([1001, 1002])
    const u = await freshUser('loud')
    const before = await addToQueue(u, [1001, 1002], 'replace')
    expect(before.items.map((i) => i.loudnessDb)).toEqual([null, null])
    await drain()
    const s = await stateFor(u)
    expect(s.items.map((i) => [i.status, i.loudnessDb])).toEqual([
      ['ready', 8.25],
      ['ready', null],
    ])
  })

  test('예전에 받은 곡(값 없음)을 큐에 있는 곡부터 하나씩 채운다. 응답에 값이 없는 곡은 다시 묻지 않는다', async () => {
    await forget([2001, 2002, 2003])
    const u = await freshUser('loud-backfill')
    await addToQueue(u, [2001, 2002, 2003], 'replace')
    await drain()
    const s = await stateFor(u)
    const ids = s.items.map((i) => i.trackId)
    // 예전 서버로 받은 것처럼 값을 비운다. 2002는 응답에도 값이 없음
    await db.update(assets).set({ loudnessDb: null }).where(inArray(assets.trackId, ids))
    LOUDNESS.set(fakeVideoId(2001), 6)
    LOUDNESS.set(fakeVideoId(2002), null)
    LOUDNESS.set(fakeVideoId(2003), -2.5)
    loudnessCalls.length = 0
    downloads.length = 0

    const seen: (number | null)[] = []
    for (let i = 0; i < 100; i++) {
      const r = await backfillLoudnessOnce()
      if (r.kind === 'idle') break
      if (ids.includes(r.trackId) && r.kind !== 'failed') seen.push(r.loudnessDb)
    }
    expect(seen.sort()).toEqual([-2.5, 6, null].sort())
    const rows = await db.select({ trackId: assets.trackId, loudnessDb: assets.loudnessDb }).from(assets).where(inArray(assets.trackId, ids))
    const by = new Map(rows.map((r) => [r.trackId, r.loudnessDb]))
    expect(ids.map((id) => by.get(id))).toEqual([6, null, -2.5])
    // 같은 곡을 두 번 묻지 않았다 (값 없음도 기억)
    expect(new Set(loudnessCalls).size).toBe(loudnessCalls.length)
    // 음원은 다시 받지 않는다
    expect(downloads).toHaveLength(0)
    expect(await db.select().from(jobs).where(eq(jobs.status, 'queued'))).toHaveLength(0)
  })

  test('한 곡이 실패해도(지워진 영상) 그 곡만 미루고 나머지를 채운다', async () => {
    await forget([3001, 3002])
    const u = await freshUser('loud-fail')
    await addToQueue(u, [3001, 3002], 'replace')
    await drain()
    const ids = (await stateFor(u)).items.map((i) => i.trackId)
    await db.update(assets).set({ loudnessDb: null }).where(inArray(assets.trackId, ids))
    loudnessFails.add(fakeVideoId(3001))
    LOUDNESS.set(fakeVideoId(3002), 4)
    loudnessCalls.length = 0

    const kinds: string[] = []
    for (let i = 0; i < 100; i++) {
      const r = await backfillLoudnessOnce()
      if (r.kind === 'idle') break
      if (ids.includes(r.trackId)) kinds.push(r.kind)
    }
    expect(kinds.sort()).toEqual(['failed', 'filled'])
    const rows = await db.select({ trackId: assets.trackId, loudnessDb: assets.loudnessDb }).from(assets).where(inArray(assets.trackId, ids))
    const by = new Map(rows.map((r) => [r.trackId, r.loudnessDb]))
    expect(ids.map((id) => by.get(id))).toEqual([null, 4])
    // 실패한 곡은 한 번만 물었다 (미뤄 둠)
    expect(loudnessCalls.filter((v) => v === fakeVideoId(3001))).toHaveLength(1)
    // 다른 테스트(worker)는 이 곡들을 처음 받는 걸로 시작한다
    await forget([3001, 3002])
  })
})
