/** 오프라인 저장 API (routes/offline.ts) + 나중에 보낸 재생 기록 (playedAt) */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { app } from '../../src/app.ts'
import { db } from '../../src/db/client.ts'
import { env } from '../../src/env.ts'
import { assets, jobs, plays } from '../../src/db/schema.ts'
import { PRIORITY } from '../../src/ingest/jobs.ts'
import { workOnce } from '../../src/ingest/worker.ts'
import { PLAY_BACKFILL_DAYS, recordPlay } from '../../src/library/library.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { freshUser, truncate } from './helpers.ts'

let base = ''
beforeAll(() => {
  app.listen({ port: 0, hostname: '127.0.0.1' })
  base = `http://127.0.0.1:${app.server!.port}`
})
afterAll(() => app.stop(true))
beforeEach(() => truncate('jobs'))

const cookie = `midify_dev_user=${encodeURIComponent(`offline-${crypto.randomUUID().slice(0, 6)}@friends.test`)}`
const post = (path: string, body: unknown, withCookie = true) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(withCookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
const get = (path: string, withCookie = true) => fetch(base + path, withCookie ? { headers: { cookie } } : {})

const drain = async () => {
  while (await workOnce()) {}
}

describe('오프라인 저장', () => {
  test('로그인 안 하면 401 (운영 모드: 개발 사용자 없음)', async () => {
    env.dev = false
    try {
      expect((await post('/api/offline/tracks', { itunesIds: [1001] }, false)).status).toBe(401)
      expect((await get('/api/offline/tracks/1/file', false)).status).toBe(401)
    } finally {
      env.dev = true
    }
  })

  test('준비 상태 → 아직 없는 곡은 낮은 우선순위로 받기 시작 → 받으면 m4a 파일', async () => {
    const [id] = await ensureTracks([5001])
    await db.delete(assets).where(eq(assets.trackId, id!)) // 다른 테스트가 받아 둔 것과 상관없이 처음부터

    const before = await post('/api/offline/tracks', { itunesIds: [5001, 5001, 999_999_999] })
    expect(before.status).toBe(200)
    const list = (await before.json()) as { itunesId: number; trackId: number; status: string; rev: number }[]
    // 중복·못 찾은 곡은 빠진다
    expect(list.map((t) => t.itunesId)).toEqual([5001])
    expect(list[0]!.status).toBe('pending')
    const [job] = await db.select().from(jobs).where(eq(jobs.trackId, id!))
    expect(job?.priority).toBe(PRIORITY.offline)
    expect((await get(`/api/offline/tracks/${id}/file`)).status).toBe(404) // 아직

    await drain()
    const after = (await (await post('/api/offline/tracks', { itunesIds: [5001] })).json()) as { status: string; rev: number }[]
    expect(after[0]!.status).toBe('ready')

    const file = await get(`/api/offline/tracks/${id}/file`)
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('audio/mp4')
    expect(file.headers.get('cache-control')).toContain('no-store')
    expect(Number(file.headers.get('x-midify-rev'))).toBe(after[0]!.rev)
    const bytes = new Uint8Array(await file.arrayBuffer())
    expect(String.fromCharCode(...bytes.subarray(4, 12))).toBe('ftypM4A ')
  })

  test('ingest: false면 상태만 (받기 시작하지 않는다)', async () => {
    const [id] = await ensureTracks([5002])
    await db.delete(assets).where(eq(assets.trackId, id!))
    const r = (await (await post('/api/offline/tracks', { itunesIds: [5002], ingest: false })).json()) as { status: string }[]
    expect(r[0]!.status).toBe('pending')
    expect(await db.select().from(jobs).where(eq(jobs.trackId, id!))).toHaveLength(0)
  })
})

describe('나중에 보낸 재생 기록 (playedAt)', () => {
  test('그때 시각으로 남고, 같은 기록을 다시 보내도 한 번만', async () => {
    const u = await freshUser('offline-plays')
    const [a] = await ensureTracks([1001])
    const at = new Date(Date.now() - 3 * 3600_000).toISOString()
    expect(await recordPlay(u, { trackId: a!, listenedSec: 200, completed: true, playedAt: at })).toBe(true)
    expect(await recordPlay(u, { trackId: a!, listenedSec: 200, completed: true, playedAt: at })).toBe(true)
    const rows = await db.select().from(plays).where(and(eq(plays.userId, u.id), eq(plays.trackId, a!)))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.playedAt.toISOString()).toBe(at)
  })

  test('미래 시각은 지금으로, 너무 오래된 건 버린다', async () => {
    const u = await freshUser('offline-plays-clock')
    const [a, b] = await ensureTracks([1002, 1003])
    const t0 = Date.now()
    expect(await recordPlay(u, { trackId: a!, listenedSec: 200, completed: true, playedAt: new Date(t0 + 3600_000).toISOString() })).toBe(true)
    const [row] = await db.select().from(plays).where(and(eq(plays.userId, u.id), eq(plays.trackId, a!)))
    expect(row!.playedAt.getTime()).toBeLessThanOrEqual(Date.now())
    expect(row!.playedAt.getTime()).toBeGreaterThanOrEqual(t0 - 1000)
    const old = new Date(t0 - (PLAY_BACKFILL_DAYS + 1) * 86_400_000).toISOString()
    expect(await recordPlay(u, { trackId: b!, listenedSec: 200, completed: true, playedAt: old })).toBe(false)
  })

  test('API: playedAt은 ISO 시각만', async () => {
    const [a] = await ensureTracks([1004])
    expect((await post('/api/plays', { trackId: a, listenedSec: 200, completed: true, playedAt: 'yesterday' })).status).toBe(422)
    const ok = await post('/api/plays', { trackId: a, listenedSec: 200, completed: true, playedAt: new Date(Date.now() - 60_000).toISOString() })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ recorded: true })
  })
})
