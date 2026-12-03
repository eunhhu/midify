import { describe, expect, test } from 'bun:test'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../../src/db/client.ts'
import { assets, jobs, sources } from '../../src/db/schema.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { MATCHER_VERSION } from '../../src/match/index.ts'
import { type RefreshResult, refreshOnce } from '../../src/match/refresh.ts'
import { downloads, fakeVideoId } from './fake-net.ts'

const OLD = MATCHER_VERSION - 1
const HOURS = 60 * 60_000

describe('매칭 다시 하기 (매칭 방식 버전이 오르면)', () => {
  test('더 맞는 영상으로 바꿔 받고, 같으면 버전만, 듣는 중·직접 지정은 그대로, 못 찾았던 곡은 다시 찾는다', async () => {
    const [wrong, right, recent, manual, missing] = await ensureTracks([7201, 7202, 7203, 7204, 7205])
    const src = (trackId: number, videoId: string, title: string, score: number, extra: Partial<typeof sources.$inferInsert> = {}) => ({
      trackId,
      videoId,
      title,
      artists: 'Rematch Band',
      channel: 'Rematch Band',
      durationSec: 180,
      score,
      matcherVersion: OLD,
      ...extra,
    })
    await db.insert(sources).values([
      src(wrong!, 'wrongvid001', 'Redo 1 (Inst.)', 50),
      src(right!, fakeVideoId(7202), 'Rematch Band - Redo 2 (Official Audio)', 90),
      src(recent!, 'wrongvid003', 'Redo 3 (Inst.)', 40),
      src(manual!, 'manualvid04', '(manual)', 100, { manual: true }),
    ])
    const old = new Date(Date.now() - 7 * HOURS)
    await db.insert(assets).values([
      { trackId: wrong!, status: 'ready', rev: 1, lastAccessAt: old },
      { trackId: right!, status: 'ready', rev: 1, lastAccessAt: old },
      { trackId: recent!, status: 'ready', rev: 1, lastAccessAt: new Date() },
      { trackId: manual!, status: 'ready', rev: 1, lastAccessAt: old },
      { trackId: missing!, status: 'failed', error: 'YouTube에서 맞는 곡을 못 찾음' },
    ])

    const mine = new Set([wrong, right, recent, manual, missing])
    const results: RefreshResult[] = []
    for (let i = 0; i < 20; i++) {
      const r = await refreshOnce()
      if ('trackId' in r && mine.has(r.trackId)) results.push(r)
      if (r.kind === 'idle' || r.kind === 'waiting') break
    }
    expect(results).toEqual([
      { kind: 'changed', trackId: wrong! },
      { kind: 'kept', trackId: right! },
      { kind: 'found', trackId: missing! },
    ])

    const byId = new Map((await db.select().from(sources).where(inArray(sources.trackId, [wrong!, right!, recent!, manual!, missing!]))).map((s) => [s.trackId, s]))
    // 틀린 영상 → 새 영상을 받아 바꿔 끼움 (rev가 올라 세그먼트 URL이 바뀐다)
    expect(byId.get(wrong!)).toMatchObject({ videoId: fakeVideoId(7201), matcherVersion: MATCHER_VERSION, channel: 'Rematch Band - Topic' })
    expect(downloads).toContain(fakeVideoId(7201))
    const [a] = await db.select().from(assets).where(eq(assets.trackId, wrong!))
    expect(a).toMatchObject({ status: 'ready', rev: 2 })
    // 맞는 영상 → 그대로, 버전만 (다시 받지 않는다)
    expect(byId.get(right!)).toMatchObject({ videoId: fakeVideoId(7202), matcherVersion: MATCHER_VERSION })
    expect(downloads).not.toContain(fakeVideoId(7202))
    // 최근에 들은 곡은 미룬다 · 직접 지정한 영상은 손대지 않는다
    expect(byId.get(recent!)).toMatchObject({ videoId: 'wrongvid003', matcherVersion: OLD })
    expect(byId.get(manual!)).toMatchObject({ videoId: 'manualvid04', matcherVersion: OLD })
    // 못 찾았던 곡 → 찾아서 받기 작업에 넣는다
    expect(byId.get(missing!)).toMatchObject({ videoId: fakeVideoId(7205), matcherVersion: MATCHER_VERSION })
    expect((await db.select().from(jobs).where(eq(jobs.trackId, missing!))).map((j) => j.status)).toEqual(['queued'])

    // 남은 건 듣는 중인 곡뿐 → 기다림. 6시간 지나면 처리된다
    expect((await refreshOnce()).kind).toBe('waiting')
    expect(await refreshOnce(Date.now() + 7 * HOURS)).toEqual({ kind: 'changed', trackId: recent! })
  })
})
