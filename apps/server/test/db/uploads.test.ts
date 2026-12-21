/** 음원 올리기: 형식마다 받은 곡과 같은 모양으로 바뀌는지, 누가 들을 수 있는지, 캐시 정리·재인제스트가 건드리지 않는지 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { app } from '../../src/app.ts'
import { db } from '../../src/db/client.ts'
import { assets, jobs, likes, playlists, tracks } from '../../src/db/schema.ts'
import { env } from '../../src/env.ts'
import { trackDir } from '../../src/hls/store.ts'
import { evictIfNeeded } from '../../src/ingest/evict.ts'
import { enqueueIngest, requeue } from '../../src/ingest/jobs.ts'
import { workOnce } from '../../src/ingest/worker.ts'
import { copyShared, createPlaylist, getShared, recentTracks, recordPlay, setLike, sharePlaylist, unsharePlaylist } from '../../src/library/library.ts'
import { recommend } from '../../src/discover/recommend.ts'
import { searchTracks } from '../../src/library/search.ts'
import { ensureTracks } from '../../src/library/tracks.ts'
import { blockedUploads, canReadTrackFile, createUpload, deleteUpload, myUploads, recentUploads, recoverUploads, UploadError, updateUpload } from '../../src/library/uploads.ts'
import { ffmpegBins } from '../../src/uploads/ffmpeg.ts'
import { setTracks, stateFor } from '../../src/queue/service.ts'
import { freshUser } from './helpers.ts'

const bins = ffmpegBins()
const it = bins ? test : test.skip
let dir = ''
let base = ''

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'midify-upload-'))
  app.listen({ port: 0, hostname: '127.0.0.1' })
  base = `http://127.0.0.1:${app.server!.port}`
})
afterAll(async () => {
  app.stop(true)
  await rm(dir, { recursive: true, force: true })
})

const fetchAs = (u: { identity: string }, path: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, headers: { cookie: `midify_dev_user=${encodeURIComponent(u.identity)}`, ...(init.headers ?? {}) } })

function ff(...args: string[]) {
  const r = Bun.spawnSync([bins!.ffmpeg, '-v', 'error', '-y', ...args])
  if (r.exitCode) throw new Error(r.stderr.toString())
}

/** 사인파 몇 초짜리 음원 (형식·태그·커버를 골라서) */
async function sample(name: string, opts: { sec?: number; rate?: number; mono?: boolean; codec?: string[]; tags?: Record<string, string>; cover?: boolean } = {}) {
  const out = join(dir, name)
  const raw = join(dir, `raw-${name}.wav`)
  ff('-f', 'lavfi', '-i', `sine=frequency=440:duration=${opts.sec ?? 8}:sample_rate=${opts.rate ?? 44100}`, ...(opts.mono ? ['-ac', '1'] : ['-ac', '2']), raw)
  const meta = Object.entries(opts.tags ?? {}).flatMap(([k, v]) => ['-metadata', `${k}=${v}`])
  if (opts.cover) {
    const jpg = join(dir, `cover-${name}.jpg`)
    ff('-f', 'lavfi', '-i', 'color=c=blue:s=800x800', '-frames:v', '1', jpg)
    ff('-i', raw, '-i', jpg, '-map', '0:a', '-map', '1:v', ...(opts.codec ?? []), '-c:v', 'copy', '-disposition:v:0', 'attached_pic', '-id3v2_version', '3', ...meta, out)
  } else ff('-i', raw, ...(opts.codec ?? []), ...meta, out)
  return new Blob([await Bun.file(out).arrayBuffer()])
}

/** 뒤에서 바꾸는 게 끝날 때까지 */
async function settled(user: { id: number }, trackId: number) {
  for (let i = 0; i < 200; i++) {
    const [a] = await db.select().from(assets).where(eq(assets.trackId, trackId))
    if (a && a.status !== 'processing') return a
    await Bun.sleep(50)
  }
  throw new Error('변환이 끝나지 않음')
}

describe('올리기: 형식', () => {
  it('mp3(태그·앨범 아트) → 받은 곡과 같은 HLS, 제목·아티스트·커버·음량', async () => {
    const u = await freshUser('up-mp3')
    const blob = await sample('tagged.mp3', { codec: ['-c:a', 'libmp3lame', '-b:a', '192k'], tags: { title: '올린 노래', artist: '올린 가수', album: '앨범' }, cover: true })
    const made = await createUpload(u, blob, 'whatever.mp3', false)
    expect(made).toMatchObject({ source: 'upload', title: '올린 노래', artist: '올린 가수', album: '앨범', isPublic: false, status: 'processing' })
    expect(made.itunesId).toBe(-made.trackId!)
    const a = await settled(u, made.trackId!)
    expect(a.status).toBe('ready')
    expect(a.sizeBytes).toBeGreaterThan(0)
    expect(a.loudnessDb).not.toBeNull()
    expect(a.durationSec).toBeGreaterThan(7.5)
    for (const f of ['index.m3u8', 'init.mp4', 'seg_00000.m4s', 'cover.jpg']) expect(existsSync(join(trackDir(made.trackId!), f))).toBe(true)
    // 받은 곡과 같은 모양 (AAC 44.1kHz 스테레오)
    const p = Bun.spawnSync([bins!.ffprobe, '-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'csv=p=0', join(trackDir(made.trackId!), 'init.mp4')])
    expect(p.stdout.toString().trim()).toBe('aac,44100,2')
    const [mineNow] = await myUploads(u)
    expect(mineNow).toMatchObject({ trackId: made.trackId, status: 'ready', artworkUrl: `/hls/tracks/${made.trackId}/cover.jpg` })
    // 커버도 로그인한(들을 수 있는) 사람만
    expect((await fetchAs(u, `/hls/tracks/${made.trackId}/cover.jpg`)).headers.get('content-type')).toBe('image/jpeg')
  })

  it('flac(태그 없음)·wav(48kHz 모노)·m4a도. 태그가 없으면 파일 이름이 제목, 올린 사람이 아티스트', async () => {
    const u = await freshUser('up-formats')
    const files: [string, Blob][] = [
      ['03 - 밤 산책.flac', await sample('plain.flac', { codec: ['-c:a', 'flac'] })],
      ['mono.wav', await sample('mono.wav', { rate: 48000, mono: true })],
      ['song.m4a', await sample('song.m4a', { codec: ['-c:a', 'aac'] })],
    ]
    for (const [name, blob] of files) {
      const made = await createUpload(u, blob, name, true)
      expect((await settled(u, made.trackId!)).status).toBe('ready')
      if (name.endsWith('.flac')) expect(made).toMatchObject({ title: '밤 산책', artist: u.name })
    }
  })

  it('음원이 아닌 파일(확장자만 mp3인 재생목록 등)은 곡을 만들지 않고 거절', async () => {
    const u = await freshUser('up-bad')
    const before = (await myUploads(u)).length
    const playlist = new Blob(['#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n'])
    await expect(createUpload(u, playlist, 'evil.mp3', false)).rejects.toBeInstanceOf(UploadError)
    await expect(createUpload(u, new Blob([new Uint8Array(5000)]), 'zero.mp3', false)).rejects.toBeInstanceOf(UploadError)
    expect((await myUploads(u)).length).toBe(before)
  })
})

describe('올리기: 누가 듣나', () => {
  it("'나만' 곡: 올린 사람만 → 공유 중인 플레이리스트에 있는 동안은 회원 누구나 → 끊으면 다시 막힘. 공개면 누구나·검색에", async () => {
    const owner = await freshUser('up-owner')
    const other = await freshUser('up-other')
    const made = await createUpload(owner, await sample('private.mp3', { codec: ['-c:a', 'libmp3lame'], tags: { title: 'zzq비밀노래' } }), 'p.mp3', false)
    const id = made.trackId!
    await settled(owner, id)

    // 올린 사람은 다 된다
    expect(await ensureTracks([-id], owner)).toEqual([id])
    expect(await canReadTrackFile(owner.id, id)).toBe(true)
    expect((await searchTracks(owner, 'zzq비밀노래')).map((t) => t.trackId)).toContain(id)

    // 남은 곡 키로도, 큐에 trackId로 넣어도, 파일을 직접 불러도 안 된다
    expect(await ensureTracks([-id], other)).toEqual([])
    expect(await ensureTracks([-id])).toEqual([]) // 누구인지 모르면 안 풀린다
    await setTracks(other, [id], 'replace')
    expect((await stateFor(other)).items.map((i) => i.trackId)).not.toContain(id)
    expect((await fetchAs(other, `/hls/tracks/${id}/index.m3u8`)).status).toBe(404)
    expect((await searchTracks(other, 'zzq비밀노래')).map((t) => t.trackId)).not.toContain(id)
    expect(await setLike(other, -id, true)).toBe(false)

    // 올린 사람이 플레이리스트에 넣어 공유하면 → 링크 받은 사람이 듣는다
    const pl = await createPlaylist(owner, '공유', [id])
    await sharePlaylist(owner, pl.id)
    expect(await ensureTracks([-id], other)).toEqual([id])
    expect(await canReadTrackFile(other.id, id)).toBe(true)
    await setTracks(other, [id], 'replace')
    expect((await stateFor(other)).items.map((i) => [i.trackId, i.status])).toEqual([[id, 'ready']])

    // 끊으면 바로 막힌다: 큐에 남은 자리는 못 듣는 곡
    await unsharePlaylist(owner, pl.id)
    expect(await canReadTrackFile(other.id, id)).toBe(false)
    expect((await stateFor(other)).items.map((i) => [i.trackId, i.status])).toEqual([[id, 'failed']])
    expect((await blockedUploads(other.id, [id])).has(id)).toBe(true)

    // 남이 자기 플레이리스트에 넣어 공유해도 열리지 않는다 (올린 사람의 공유만)
    const theirs = await createPlaylist(other, '남의 공유', [id])
    await sharePlaylist(other, theirs.id)
    expect(await canReadTrackFile(other.id, id)).toBe(false)

    // 공개로 바꾸면 누구나, 검색·홈에도
    await updateUpload(owner, id, { isPublic: true })
    expect(await canReadTrackFile(other.id, id)).toBe(true)
    expect((await searchTracks(other, 'zzq비밀노래')).map((t) => t.trackId)).toContain(id)
    expect((await recentUploads(other)).map((t) => t.trackId)).toContain(id)
    // 남은 고치거나 지울 수 없다
    expect(await updateUpload(other, id, { title: 'x' })).toBeNull()
    expect(await deleteUpload(other, id)).toBe(false)
  })
})

describe('올리기: 받은 곡과 다른 점', () => {
  it('작업 큐·다시 시도·캐시 정리가 올린 곡을 건드리지 않는다', async () => {
    const u = await freshUser('up-cache')
    const made = await createUpload(u, await sample('cache.mp3', { codec: ['-c:a', 'libmp3lame'] }), 'c.mp3', true)
    const id = made.trackId!
    // 바꾸는 중에 큐 미리 받기가 불러도 작업이 생기지 않는다
    await enqueueIngest([id])
    await requeue(id)
    expect(await db.select().from(jobs).where(eq(jobs.trackId, id))).toEqual([])
    expect((await settled(u, id)).status).toBe('ready')
    while (await workOnce()) {}

    const max = env.mediaMaxBytes
    env.mediaMaxBytes = 1
    try {
      await evictIfNeeded()
    } finally {
      env.mediaMaxBytes = max
    }
    const [a] = await db.select().from(assets).where(eq(assets.trackId, id))
    expect(a!.status).toBe('ready')
    expect(existsSync(join(trackDir(id), 'index.m3u8'))).toBe(true)
  })

  it('지우면 음원·좋아요·플레이리스트에서 빠지고, 남의 큐엔 못 듣는 곡으로 남는다', async () => {
    const u = await freshUser('up-del')
    const other = await freshUser('up-del-other')
    const made = await createUpload(u, await sample('del.mp3', { codec: ['-c:a', 'libmp3lame'] }), 'd.mp3', true)
    const id = made.trackId!
    await settled(u, id)
    const [keep] = await ensureTracks([1001])
    const pl = await createPlaylist(u, '지울 곡 있음', [keep!, id])
    await setLike(other, -id, true)
    await setTracks(other, [keep!, id], 'replace')

    expect(await deleteUpload(u, id)).toBe(true)
    expect(existsSync(trackDir(id))).toBe(false)
    expect((await db.select().from(playlists).where(eq(playlists.id, pl.id)))[0]!.trackIds).toEqual([keep!])
    expect(await db.select().from(likes).where(eq(likes.trackId, id))).toEqual([])
    const st = await stateFor(other)
    expect(st.items.map((i) => [i.trackId, i.status])).toEqual([
      [keep!, st.items[0]!.status],
      [id, 'failed'],
    ])
    expect(await myUploads(u)).toEqual([])
    expect(await deleteUpload(u, id)).toBe(false)
  })
})

describe('올리기: 서버를 다시 켤 때', () => {
  test('바꾸다 만 곡은 실패로 (다시 올리라고)', async () => {
    const u = await freshUser('up-recover')
    const [t] = await db.insert(tracks).values({ source: 'upload', uploaderId: u.id, isPublic: false, title: '멈춘 곡', artist: u.name }).returning()
    await db.insert(assets).values({ trackId: t!.id, status: 'processing' })
    await recoverUploads()
    const [a] = await db.select().from(assets).where(eq(assets.trackId, t!.id))
    expect(a!.status).toBe('failed')
    expect(a!.error).toContain('다시 올려')
  })
})

describe('올리기: 못 듣는 곡은 다른 길로도 새지 않는다', () => {
  it('오프라인 파일·재생 기록·가사·추천·공유 목록', async () => {
    const owner = await freshUser('up-leak-owner')
    const other = await freshUser('up-leak-other')
    const pub = await createUpload(owner, await sample('leak-pub.mp3', { codec: ['-c:a', 'libmp3lame'], tags: { title: '공개곡', artist: 'LeakArtist' } }), 'a.mp3', true)
    await settled(owner, pub.trackId!)
    const sec = await createUpload(owner, await sample('leak-sec.mp3', { codec: ['-c:a', 'libmp3lame'], tags: { title: 'qqz비공개', artist: 'LeakArtist' } }), 'b.mp3', false)
    await settled(owner, sec.trackId!)
    const id = sec.trackId!

    // 맥 앱 재생·오프라인 저장 경로
    expect((await fetchAs(owner, `/api/offline/tracks/${id}/file`)).status).toBe(200)
    expect((await fetchAs(other, `/api/offline/tracks/${id}/file`)).status).toBe(404)
    expect((await fetchAs(other, `/api/offline/tracks/${pub.trackId}/file`)).status).toBe(200)
    // 가사 (제목·아티스트를 밖에 묻는 길)
    expect((await fetchAs(other, `/api/tracks/${id}/lyrics`)).status).toBe(404)
    // 재생 기록으로 최근 들은 곡에 이름이 남지 않는다
    expect(await recordPlay(other, { trackId: id, listenedSec: 200, completed: true })).toBe(false)
    expect((await recentTracks(other)).map((t) => t.trackId)).not.toContain(id)
    // 같은 아티스트 추천에 남의 '나만' 곡이 끼지 않는다. 못 듣는 곡은 시드도 안 된다
    const recs = await recommend(other, { seeds: [pub.trackId!], limit: 20, itunes: 'cache' })
    expect(recs.map((r) => r.trackId)).not.toContain(id)
    expect(await recommend(other, { seeds: [id], limit: 5, itunes: 'cache' })).toBeDefined()

    // 남이 자기 공유 플레이리스트에 넣어도 보는 사람에겐 빠진다 (재생·복사도 같은 목록)
    const theirs = await createPlaylist(other, '섞인 공유', [pub.trackId!, id])
    const token = await sharePlaylist(other, theirs.id)
    const viewer = await freshUser('up-leak-viewer')
    const seen = await getShared(viewer, token!)
    expect(seen!.trackIds).toEqual([pub.trackId!])
    expect(seen!.tracks.map((t) => t.title)).not.toContain('qqz비공개')
    expect((await copyShared(viewer, token!))!.count).toBe(1)
    // 들을 곡이 하나도 없으면 큐를 비우지 않는다
    await setTracks(viewer, [pub.trackId!], 'replace')
    await setTracks(viewer, [id], 'replace')
    expect((await stateFor(viewer)).items.map((i) => i.trackId)).toEqual([pub.trackId!])
    // 좋아요는 나만으로 바뀐 뒤에도 뺄 수 있다
    expect(await setLike(other, -pub.trackId!, true)).toBe(true)
    await updateUpload(owner, pub.trackId!, { isPublic: false })
    expect(await setLike(other, -pub.trackId!, false)).toBe(true)
    expect(await db.select().from(likes).where(eq(likes.userId, other.id))).toEqual([])
  })

  it('바꾸는 중에 지우면 되살아나지 않는다 (총량 밖에 남는 파일 없음)', async () => {
    const u = await freshUser('up-del-mid')
    const made = await createUpload(u, await sample('mid.wav', { sec: 60 }), 'mid.wav', false)
    expect(await deleteUpload(u, made.trackId!)).toBe(true)
    // 뒤의 변환이 끝나 임시 폴더를 치울 때까지
    const tmp = join(env.mediaDir, 'tmp')
    for (let i = 0; i < 300; i++) {
      if (!(await Array.fromAsync(new Bun.Glob('upload-*').scan({ cwd: tmp, onlyFiles: false }))).length) break
      await Bun.sleep(50)
    }
    const [a] = await db.select().from(assets).where(eq(assets.trackId, made.trackId!))
    expect(a!.status).toBe('failed')
    expect(existsSync(trackDir(made.trackId!))).toBe(false)
  })
})
