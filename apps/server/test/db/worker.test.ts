import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { eq, inArray } from 'drizzle-orm'
import { app } from '../../src/app.ts'
import { db } from '../../src/db/client.ts'
import { assets, jobs, sources } from '../../src/db/schema.ts'
import { env } from '../../src/env.ts'
import { trackDir } from '../../src/hls/store.ts'
import { evictIfNeeded } from '../../src/ingest/evict.ts'
import { requeue } from '../../src/ingest/jobs.ts'
import { claim, workOnce } from '../../src/ingest/worker.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { addToQueue, setCursor, stateFor } from '../../src/queue/service.ts'
import { downloads, fakeVideoId, youtubeMissing } from './fake-net.ts'
import { freshUser, truncate } from './helpers.ts'

const FIXTURE_SEC = 5.02322

let base = ''
beforeAll(() => {
  app.listen({ port: 0, hostname: '127.0.0.1' })
  base = `http://127.0.0.1:${app.server!.port}`
})
afterAll(() => app.stop(true))
/** HLS도 로그인한 그 큐 주인만 (개발 모드라 개발 쿠키로) */
const fetchAs = (u: { identity: string }, path: string) =>
  fetch(base + path, { headers: { cookie: `midify_dev_user=${encodeURIComponent(u.identity)}` } })
beforeEach(() => truncate('jobs'))

const drain = async () => {
  let n = 0
  while (await workOnce()) n++
  return n
}

describe('작업 큐 (FOR UPDATE SKIP LOCKED)', () => {
  test('동시에 40번 가져가도 작업마다 정확히 한 번, 예약된 건 나중에', async () => {
    const ids = await ensureTracks([1001, 1002, 1003, 1004, 2001, 2002, 2003, 3001, 3002, 4001, 4002, 5001, 5002])
    const future = ids.pop()!
    await db.insert(jobs).values(ids.map((trackId, i) => ({ trackId, priority: (i * 37) % 101 })))
    await db.insert(jobs).values({ trackId: future, runAfter: new Date(Date.now() + 60_000) })

    const got = (await Promise.all(Array.from({ length: 40 }, () => claim()))).filter((j) => j !== null)
    expect(got).toHaveLength(ids.length)
    expect(new Set(got.map((j) => j!.id)).size).toBe(ids.length)
    expect(got.some((j) => j!.trackId === future)).toBe(false)
    expect(got.every((j) => j!.status === 'running' && j!.attempts === 1)).toBe(true)
    expect(await claim()).toBeNull()
  })

  test('우선순위 순서 (지금 곡 → 다음 곡 → 나머지)', async () => {
    const [a, b, c] = await ensureTracks([1001, 1002, 1003])
    await db.insert(jobs).values([
      { trackId: a!, priority: 100 },
      { trackId: b!, priority: 0 },
      { trackId: c!, priority: 10 },
    ])
    expect([(await claim())!.trackId, (await claim())!.trackId, (await claim())!.trackId]).toEqual([b!, c!, a!])
  })
})

describe('인제스트 → HLS → 큐 스트림', () => {
  test('매칭 → 다운로드 → 슬라이스 → 재생 목록까지', async () => {
    const u = await freshUser('ingest')
    downloads.length = 0
    let s = await addToQueue(u, [3001, 3002, 4001], 'replace')
    expect(s.playlistUrl).toBeNull()
    expect(await drain()).toBe(3)

    // 매칭이 "Official Audio / - Topic" 영상을 골랐고 그걸 받았다
    expect(downloads.sort()).toEqual([3001, 3002, 4001].map(fakeVideoId).sort())
    const trackIds = s.items.map((i) => i.trackId)
    const src = await db.select().from(sources).where(inArray(sources.trackId, trackIds))
    expect(src.every((r) => r.score >= 60 && !r.manual)).toBe(true)

    const as = await db.select().from(assets).where(inArray(assets.trackId, trackIds))
    for (const a of as) {
      expect(a).toMatchObject({ status: 'ready', rev: 1, error: null })
      expect(a.sizeBytes).toBeGreaterThan(1000)
      expect(a.durationSec).toBeCloseTo(FIXTURE_SEC, 3)
    }

    s = await stateFor(u)
    expect(s.playableCount).toBe(3)
    expect(s.totalDuration).toBeCloseTo(FIXTURE_SEC * 3, 3)
    expect(s.timeline.map((t) => t.start)).toEqual([0, s.timeline[0]!.duration, s.timeline[0]!.duration + s.timeline[1]!.duration])
    expect(s.playlistUrl).toBe(`/hls/queue/${s.id}/${s.version}/0/3/index.m3u8`)
    expect(s.streamStart).toBe(0)

    // 실제 HTTP로 (listen: path param 처리까지)
    const m3u8 = await (await fetchAs(u, s.playlistUrl!)).text()
    expect(m3u8.match(/#EXT-X-MAP/g)).toHaveLength(3)
    expect(m3u8.match(/#EXT-X-DISCONTINUITY\n/g)).toHaveLength(2)
    expect(m3u8).toContain('#EXT-X-ENDLIST')
    expect(m3u8).toContain(`/hls/tracks/${trackIds[0]}/init.mp4?r=1`)

    const seg = m3u8.split('\n').find((l) => l.includes('.m4s'))!
    const res = await fetchAs(u, seg)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/mp4')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100)

    // 큐가 바뀌면 옛 스트림 URL은 409 (클라이언트가 새 상태를 받아 다시 붙음)
    await addToQueue(u, [4002], 'append')
    expect((await fetchAs(u, s.playlistUrl!)).status).toBe(409)
    expect((await fetchAs(u, `/hls/tracks/${trackIds[0]}/../../etc/passwd`)).status).toBe(404)
  })

  test('목록 중간으로 건너뛰면 앞 곡들을 안 받아도 거기서부터 스트림이 된다', async () => {
    const u = await freshUser('jump')
    const s = await addToQueue(u, [7101, 7102, 7103, 7104, 7105, 7106, 7107, 7108], 'replace')
    await truncate('jobs') // 아무것도 안 받은 상태로
    expect(await setCursor(u, { version: s.version, index: 6, positionSec: 0 })).toBe(true)
    await drain()
    let st = await stateFor(u)
    // 6, 7만 받았는데 바로 들을 수 있다 (0~5가 준비 안 됐어도)
    expect(st.items[6]!.status).toBe('ready')
    expect(st.streamStart).toBe(6)
    expect(st.timeline.map((t) => t.index)).toEqual([6, 7])
    expect(st.playlistUrl).toBe(`/hls/queue/${st.id}/${st.version}/6/2/index.m3u8`)
    const m3u8 = await (await fetchAs(u, st.playlistUrl!)).text()
    expect(m3u8.match(/#EXT-X-MAP/g)).toHaveLength(2)

    // 다시 앞으로: 1~5를 받으면 1부터 끝까지 한 스트림 (0은 아직)
    await setCursor(u, { version: st.version, index: 1, positionSec: 0 })
    await drain()
    st = await stateFor(u)
    expect(st.items[0]!.status).toBe('pending')
    expect(st.streamStart).toBe(1)
    expect(st.timeline.at(-1)!.index).toBe(7)
  })

  test('재인제스트하면 rev가 올라 세그먼트 URL(캐시 키)이 바뀐다', async () => {
    const u = await freshUser('rev')
    await addToQueue(u, [1003], 'replace')
    await drain()
    const [id] = await ensureTracks([1003])
    const before = (await stateFor(u)).items[0]!.rev
    await requeue(id!)
    expect((await stateFor(u)).items[0]!.status).toBe('pending')
    await drain()
    const s = await stateFor(u)
    expect(s.items[0]).toMatchObject({ status: 'ready', rev: before + 1 })
    const m3u8 = await (await fetchAs(u, s.playlistUrl!)).text()
    expect(m3u8).toContain(`?r=${before + 1}`)
  })

  test('YouTube에서 못 찾으면 실패로 남고, 영상을 직접 지정하면 다시 받는다', async () => {
    const u = await freshUser('manual')
    youtubeMissing.add(6001)
    const s = await addToQueue(u, [6001], 'replace')
    await drain()
    let st = await stateFor(u)
    expect(st.items[0]).toMatchObject({ status: 'failed' })
    expect(st.items[0]!.error).toContain('수동 지정')
    expect(st.playableCount).toBe(0)
    const [job] = await db.select().from(jobs).where(eq(jobs.trackId, s.items[0]!.trackId))
    expect(job!.status).toBe('failed')

    // 실패한 곡은 큐를 다시 만들어도 자동으로 재시도하지 않는다 (수동만)
    await addToQueue(u, [6001], 'replace')
    expect(await drain()).toBe(0)

    const res = await fetch(`${base}/api/tracks/${s.items[0]!.trackId}/source`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie: `midify_dev_user=${encodeURIComponent(u.identity)}` },
      body: JSON.stringify({ videoId: 'manualVid01' }),
    })
    expect(res.status).toBe(200)
    downloads.length = 0
    expect(await drain()).toBe(1)
    expect(downloads).toEqual(['manualVid01'])
    st = await stateFor(u)
    expect(st.items[0]!.status).toBe('ready')
    expect(st.playableCount).toBe(1)
    youtubeMissing.delete(6001)
  })
})

describe('디스크 캐시 정리 (LRU)', () => {
  test('오래 안 들은 곡부터 지우고, 누군가의 지금 곡 근처는 지키며, 매칭은 남긴다', async () => {
    const u = await freshUser('evict')
    const s = await addToQueue(u, [7001, 7002, 7003, 7004, 7005], 'replace')
    await setCursor(u, { version: s.version, index: 4, positionSec: 0 })
    await drain()
    const [hype, ditto, omg, spring, dyn] = s.items.map((i) => i.trackId)
    // 사용 시각: hype(가장 오래) < ditto < omg < spring < dyn
    const t0 = Date.now() - 10 * 86_400_000
    for (const [i, id] of [hype, ditto, omg, spring, dyn].entries()) {
      await db.update(assets).set({ lastAccessAt: new Date(t0 + i * 1000) }).where(eq(assets.trackId, id!))
    }
    // 다른 사용자가 hype를 지금 듣는 중 → 보호
    const other = await freshUser('evict-other')
    await addToQueue(other, [7001], 'replace')

    // 다른 테스트가 받아둔 곡들은 크기를 잠깐 0으로 둬서 계산에서 뺀다 (끝나고 되돌림)
    const mine = [hype!, ditto!, omg!, spring!, dyn!]
    const others = (await db.select().from(assets).where(eq(assets.status, 'ready'))).filter((a) => !mine.includes(a.trackId))
    for (const a of others) await db.update(assets).set({ sizeBytes: 0 }).where(eq(assets.trackId, a.trackId))
    const sizes = (await db.select().from(assets).where(inArray(assets.trackId, mine))).map((a) => a.sizeBytes!)
    const total = sizes.reduce((n, x) => n + x, 0)
    const one = Math.max(...sizes)
    const saved = env.mediaMaxBytes
    try {
      // 상한을 넘기고, 90%까지 내리려면 두 곡을 지워야 하는 크기
      env.mediaMaxBytes = Math.floor((total - one * 1.5) / 0.9)
      expect(total).toBeGreaterThan(env.mediaMaxBytes)
      expect(await evictIfNeeded()).toBe(2)
      expect(await evictIfNeeded()).toBe(0) // 이제 상한 아래
    } finally {
      env.mediaMaxBytes = saved
      for (const a of others) await db.update(assets).set({ sizeBytes: a.sizeBytes }).where(eq(assets.trackId, a.trackId))
    }
    const after = new Map((await db.select().from(assets).where(inArray(assets.trackId, [hype!, ditto!, omg!, spring!, dyn!]))).map((a) => [a.trackId, a]))
    expect(after.get(hype!)!.status).toBe('ready') // 보호됨
    expect(after.get(ditto!)!.status).toBe('pending')
    expect(after.get(omg!)!.status).toBe('pending')
    expect(after.get(spring!)!.status).toBe('ready') // 내 커서 바로 앞 (cursor-1)
    expect(existsSync(trackDir(ditto!))).toBe(false)
    expect(existsSync(trackDir(spring!))).toBe(true)
    expect(await db.select().from(sources).where(eq(sources.trackId, ditto!))).toHaveLength(1)

    // 다시 들으려 하면 매칭 없이 바로 받는다
    downloads.length = 0
    const s2 = await stateFor(u)
    await setCursor(u, { version: s2.version, index: 1, positionSec: 0 })
    await drain()
    expect(downloads).toContain(fakeVideoId(7002))
    expect((await db.select().from(assets).where(eq(assets.trackId, ditto!)))[0]!.status).toBe('ready')
  })
})
