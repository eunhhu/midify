/** 실제 HTTP(listen)로 API 전체 흐름: 사용자 구분(개발 쿠키) · 큐 · 좋아요 · 플레이리스트 · 발견. 로그인·관리자는 auth.test.ts */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from '../../src/app.ts'
import { env } from '../../src/env.ts'

let base = ''
beforeAll(() => {
  app.listen({ port: 0, hostname: '127.0.0.1' })
  base = `http://127.0.0.1:${app.server!.port}`
})
afterAll(() => app.stop(true))

const as = (who: string) => {
  const cookie = `midify_dev_user=${encodeURIComponent(who)}`
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let data: any = text
    try {
      data = JSON.parse(text)
    } catch {}
    return { status: res.status, data, headers: res.headers }
  }
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b: unknown = {}) => call('POST', p, b),
    put: (p: string, b: unknown = {}) => call('PUT', p, b),
    patch: (p: string, b: unknown) => call('PATCH', p, b),
    del: (p: string) => call('DELETE', p),
  }
}

const suffix = crypto.randomUUID().slice(0, 6)
const alice = as(`alice-${suffix}@friends.test`)
const bob = as(`bob-${suffix}@friends.test`)

describe('계정', () => {
  test('처음 오면 계정이 생기고, 사람마다 따로', async () => {
    const a = await alice.get('/api/me')
    const b = await bob.get('/api/me')
    expect(a.status).toBe(200)
    expect(a.data).toMatchObject({ name: `alice-${suffix}`, settings: { autoplay: true, chartCountry: 'kr' }, dev: true })
    expect(b.data.id).not.toBe(a.data.id)
  })

  test('이름·설정 변경, 잘못된 값은 422', async () => {
    const r = await alice.patch('/api/me', { name: '앨리스', settings: { chartCountry: 'jp' } })
    expect(r.data).toMatchObject({ name: '앨리스', settings: { autoplay: true, chartCountry: 'jp' } })
    expect((await alice.get('/api/me')).data.settings.chartCountry).toBe('jp')
    expect((await alice.patch('/api/me', { settings: { chartCountry: 'zz' } })).status).toBe(422)
  })

  test('운영 모드에선 개발 쿠키가 안 통한다: 로그인 없으면 API·HLS 401 (health만 열림)', async () => {
    env.dev = false
    try {
      expect((await alice.get('/api/me')).status).toBe(401)
      expect((await alice.get('/api/queue')).status).toBe(401)
      expect((await alice.get('/api/search?q=x')).status).toBe(401)
      expect((await alice.get('/api/dev/users')).status).toBe(401)
      expect((await alice.get('/hls/tracks/1/init.mp4')).status).toBe(401)
      expect((await alice.get('/api/health')).status).toBe(200)
    } finally {
      env.dev = true
    }
  })

  test('데스크톱 앱 받기는 로그인 없이 열려 있고, 올린 파일이 없으면 404', async () => {
    env.dev = false
    const dir = env.downloadsDir
    try {
      await rm(dir, { recursive: true, force: true })
      expect((await alice.get('/api/app/mac')).status).toBe(404)
      expect((await alice.get('/api/download/mac')).status).toBe(404)

      await mkdir(dir, { recursive: true })
      await Bun.write(join(dir, 'midify-mac.dmg'), new Uint8Array([0x78, 0x01, 0x73, 0x0d, 1, 2, 3]))
      await Bun.write(join(dir, 'midify-mac.json'), JSON.stringify({ version: '0.3.0' }))
      const info = await alice.get('/api/app/mac')
      expect(info.status).toBe(200)
      expect(info.data).toMatchObject({ url: '/api/download/mac', size: 7, version: '0.3.0' })
      // 빌드 번호·해시·서명·묶음 중 하나라도 없으면 자동 업데이트는 없다
      expect(info.data).toMatchObject({ build: null, update: null })
      expect((await alice.get('/api/download/mac-update')).status).toBe(404)
      const file = await alice.get('/api/download/mac')
      expect(file.status).toBe(200)
      expect(file.headers.get('content-type')).toBe('application/x-apple-diskimage')
      expect(file.headers.get('content-disposition')).toContain('midify-mac.dmg')
      // 경로를 입력으로 받지 않는다
      expect((await alice.get('/api/download/mac/../../.env')).status).toBe(401)

      // 자동 업데이트: 묶음 + 빌드 번호 + 해시 + 서명이 다 있을 때만
      await Bun.write(join(dir, 'midify-mac.aar'), new Uint8Array([1, 2, 3, 4]))
      await Bun.write(join(dir, 'midify-mac.json'), JSON.stringify({ version: '0.4.0', build: 202612030700 }))
      expect((await alice.get('/api/app/mac')).data).toMatchObject({ build: 202612030700, update: null })
      await Bun.write(
        join(dir, 'midify-mac.json'),
        JSON.stringify({ version: '0.4.0', build: 202612030700, sha256: 'ab'.repeat(32), signature: 'c2lnbmF0dXJl' }),
      )
      const withUpdate = await alice.get('/api/app/mac')
      expect(withUpdate.data).toMatchObject({
        version: '0.4.0',
        build: 202612030700,
        update: { url: '/api/download/mac-update', size: 4, sha256: 'ab'.repeat(32), signature: 'c2lnbmF0dXJl' },
      })
      const archive = await alice.get('/api/download/mac-update')
      expect(archive.status).toBe(200)
      expect(archive.headers.get('content-disposition')).toContain('midify-mac.aar')

      // Linux: 패키지는 앱이 스스로 못 바꾼다 → 해시·서명 없이 올리고 새 빌드 번호만 알린다
      expect((await alice.get('/api/app/linux')).status).toBe(404)
      await Bun.write(join(dir, 'midify-linux.deb'), new Uint8Array([1, 2, 3]))
      await Bun.write(join(dir, 'midify-linux.json'), JSON.stringify({ version: '0.2.2', build: 202612170000 }))
      expect((await alice.get('/api/app/linux')).data).toMatchObject({ url: '/api/download/linux', size: 3, version: '0.2.2', build: 202612170000, update: null })
      const deb = await alice.get('/api/download/linux')
      expect(deb.headers.get('content-disposition')).toContain('midify-linux.deb')
    } finally {
      env.dev = true
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('Windows 앱도: 설치 파일 하나로 처음 설치와 자동 업데이트', async () => {
    env.dev = false
    const dir = env.downloadsDir
    try {
      await rm(dir, { recursive: true, force: true })
      expect((await alice.get('/api/app/windows')).status).toBe(404)
      expect((await alice.get('/api/download/windows')).status).toBe(404)

      await mkdir(dir, { recursive: true })
      await Bun.write(join(dir, 'midify-windows-setup.exe'), new Uint8Array([0x4d, 0x5a, 1, 2, 3]))
      await Bun.write(join(dir, 'midify-windows.json'), JSON.stringify({ version: '0.1.0', build: 202612050900 }))
      expect((await alice.get('/api/app/windows')).data).toMatchObject({ url: '/api/download/windows', size: 5, version: '0.1.0', build: 202612050900, update: null })
      const file = await alice.get('/api/download/windows')
      expect(file.status).toBe(200)
      expect(file.headers.get('content-disposition')).toContain('midify-windows-setup.exe')
      // 따로 받는 업데이트 묶음은 없다
      expect((await alice.get('/api/download/windows-update')).status).toBe(401)

      await Bun.write(
        join(dir, 'midify-windows.json'),
        JSON.stringify({ version: '0.1.0', build: 202612050900, sha256: 'cd'.repeat(32), signature: 'c2lnbmF0dXJl' }),
      )
      expect((await alice.get('/api/app/windows')).data).toMatchObject({
        update: { url: '/api/download/windows', size: 5, sha256: 'cd'.repeat(32), signature: 'c2lnbmF0dXJl' },
      })
      // 맥 쪽은 그대로 (파일이 없으니 404)
      expect((await alice.get('/api/app/mac')).status).toBe(404)
    } finally {
      env.dev = true
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('이상한 쿠키 값은 기본 사용자로', async () => {
    const weird = await as('x y<script>').get('/api/me')
    expect(weird.data.identity).toBe('local')
  })
})

describe('검색 → 큐', () => {
  test('검색 결과는 한글 표기, 큐에 넣으면 상태가 붙는다', async () => {
    const s = await alice.get('/api/search?q=' + encodeURIComponent('아이유'))
    expect(s.status).toBe(200)
    expect(s.data.map((t: any) => t.title)).toContain('라일락')
    expect((await alice.get('/api/search?q=')).status).toBe(422)

    const add = await alice.post('/api/queue/items', { itunesIds: [1001, 1002, 1003], mode: 'replace' })
    expect(add.status).toBe(200)
    expect(add.data.items.map((i: any) => i.title)).toEqual(['라일락', 'Celebrity', 'Blueming'])
    expect(['pending', 'ready']).toContain(add.data.items[0].status) // 다른 테스트가 이미 받아뒀을 수 있음

    // bob 큐는 비어 있다
    expect((await bob.get('/api/queue')).data.items).toEqual([])

    const next = await alice.post('/api/queue/items', { itunesIds: [2001], mode: 'next' })
    expect(next.data.items.map((i: any) => i.itunesId)).toEqual([1001, 2001, 1002, 1003])

    const stale = await alice.del(`/api/queue/items/1?version=${add.data.version}`)
    expect(stale.status).toBe(409)
    const rm = await alice.del(`/api/queue/items/1?version=${next.data.version}`)
    expect(rm.data.items.map((i: any) => i.itunesId)).toEqual([1001, 1002, 1003])

    const cur = await alice.put('/api/queue/cursor', { version: rm.data.version, index: 2, positionSec: 33.3 })
    expect(cur.data).toEqual({ ok: true })
    const q = await alice.get('/api/queue')
    expect(q.data).toMatchObject({ cursorIndex: 2, cursorSec: 33.3 })

    expect((await alice.post('/api/queue/items', { itunesIds: [], mode: 'append' })).status).toBe(422)
    expect((await alice.post('/api/queue/items', { itunesIds: [1], mode: 'shuffle' })).status).toBe(422)
  })
})

describe('라이브러리', () => {
  test('좋아요', async () => {
    expect((await bob.put('/api/likes/2001')).data).toEqual({ ok: true })
    expect((await bob.get('/api/likes/ids')).data).toEqual([2001])
    expect((await alice.get('/api/likes/ids')).data).toEqual([])
    expect((await bob.del('/api/likes/2001')).data).toEqual({ ok: true })
    expect((await bob.get('/api/likes')).data).toEqual([])
    expect((await bob.put('/api/likes/abc')).status).toBe(422)
  })

  test('플레이리스트: 지금 큐로 만들기, 곡 추가, 재생(셔플), 남의 것 접근 불가', async () => {
    const made = await alice.post('/api/playlists', { name: '아이유 모음', fromQueue: true })
    expect(made.data).toMatchObject({ name: '아이유 모음', count: 3 })
    const id = made.data.id

    expect((await alice.post(`/api/playlists/${id}/tracks`, { itunesIds: [1004, 1001] })).data).toEqual({ added: 1 })
    const pl = await alice.get(`/api/playlists/${id}`)
    expect(pl.data.tracks.map((t: any) => t.itunesId)).toEqual([1001, 1002, 1003, 1004])

    expect((await bob.get(`/api/playlists/${id}`)).status).toBe(404)
    expect((await bob.del(`/api/playlists/${id}`)).status).toBe(404)
    expect((await bob.get('/api/playlists')).data).toEqual([])

    const played = await alice.post(`/api/playlists/${id}/play`, { startAt: 2 })
    expect(played.data.items.map((i: any) => i.itunesId)).toEqual([1001, 1002, 1003, 1004])
    expect(played.data.cursorIndex).toBe(2)
    const shuffled = await alice.post(`/api/playlists/${id}/play`, { shuffle: true })
    expect(shuffled.data.items.map((i: any) => i.itunesId).sort()).toEqual([1001, 1002, 1003, 1004])
    expect(shuffled.data.cursorIndex).toBe(0)

    expect((await alice.del(`/api/playlists/${id}/tracks/0`)).data).toEqual({ ok: true })
    expect((await alice.patch(`/api/playlists/${id}`, { name: '에잇' })).data).toEqual({ ok: true })
    const list = await alice.get('/api/playlists')
    expect(list.data[0]).toMatchObject({ id, name: '에잇', count: 3 })
    expect((await alice.del(`/api/playlists/${id}`)).data).toEqual({ ok: true })
    expect((await alice.get(`/api/playlists/${id}`)).status).toBe(404)
  })

  test('재생 기록 → 최근 들은 곡', async () => {
    const q = await bob.post('/api/queue/items', { itunesIds: [3001, 3002], mode: 'replace' })
    const [a, b] = q.data.items.map((i: any) => i.trackId)
    expect((await bob.post('/api/plays', { trackId: a, listenedSec: 4, completed: false })).data).toEqual({ recorded: false })
    expect((await bob.post('/api/plays', { trackId: a, listenedSec: 200, completed: true })).data).toEqual({ recorded: true })
    expect((await bob.post('/api/plays', { trackId: b, prevTrackId: a, listenedSec: 45, completed: false })).data).toEqual({ recorded: true })
    expect((await bob.get('/api/recent')).data.map((t: any) => t.itunesId)).toEqual([3002, 3001])
  })
})

describe('발견', () => {
  test('홈은 한 번에 모든 섹션', async () => {
    const h = await bob.get('/api/home')
    expect(h.status).toBe(200)
    expect(Object.keys(h.data).sort()).toEqual(['chart', 'playlists', 'recent', 'recommendations', 'uploads'])
    expect(h.data.recent.length).toBeGreaterThan(0)
    expect(h.data.chart.country).toBe('kr')
    expect(h.data.recommendations.length).toBeGreaterThan(0)
  })

  test('다른 사람 재생 기록 집계(트렌딩)는 없다, 국가별 차트, 곡 기준 추천', async () => {
    expect((await bob.get('/api/trending?period=week')).status).toBe(404)
    const jp = await alice.get('/api/home') // alice는 jp 차트로 설정함 → 가짜망에 jp가 없으니 차트만 비고 나머지는 나온다
    expect(jp.status).toBe(200)
    expect(jp.data.chart.entries).toEqual([])
    expect(jp.data.recent).toBeArray()
    expect((await bob.get('/api/charts/us')).data.entries.map((e: any) => e.itunesId)).toEqual([3001, 4001, 4002, 3002])
    expect((await bob.get('/api/charts/xx')).data.country).toBe('kr') // 모르는 국가는 kr로

    const q = await bob.get('/api/queue')
    const seed = q.data.items[0].trackId
    const recs = await bob.get(`/api/recommendations?seed=${seed}`)
    expect(recs.status).toBe(200)
    const inQueue = new Set(q.data.items.map((i: any) => i.itunesId))
    expect(recs.data.some((r: any) => inQueue.has(r.itunesId))).toBe(false)
  })

  test('가사', async () => {
    const q = await alice.post('/api/queue/items', { itunesIds: [1001], mode: 'replace' })
    const l = await alice.get(`/api/tracks/${q.data.items[0].trackId}/lyrics`)
    expect(l.data).toMatchObject({ found: true })
    expect((await alice.get('/api/tracks/999999999/lyrics')).status).toBe(404)
  })

  test('없는 API는 404 (웹 index.html로 새지 않음)', async () => {
    expect((await alice.get('/api/nope')).status).toBe(404)
    expect((await alice.get('/hls/nope')).status).toBe(404)
  })
})
