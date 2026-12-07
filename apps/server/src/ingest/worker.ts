/**
 * 인제스트 워커: 매칭(없으면) → 오디오 다운로드(youtubei.js) → fMP4 슬라이스(순수 TS) → 원자적 교체.
 * 외부 CLI 없음. 단일 프로세스 가정: 여러 프로세스로 돌리려면 lockedAt 기반 리스 만료 회수가 필요하다.
 */
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { db } from '../db/client.ts'
import { assets, jobs, sources, tracks } from '../db/schema.ts'
import { env } from '../env.ts'
import { writeHls } from '../hls/fmp4.ts'
import { dirSize, invalidateTrack, trackDir, tracksDir } from '../hls/store.ts'
import { ensureLyrics } from '../library/lyrics.ts'
import { MATCHER_VERSION, matchTrack } from '../match/index.ts'
import { downloadAudio } from '../sources/youtube.ts'
import { evictIfNeeded } from './evict.ts'

const MAX_ATTEMPTS = 3

class PermanentError extends Error {}

type Job = typeof jobs.$inferSelect
type Source = typeof sources.$inferSelect
type AssetStatus = (typeof assets.$inferSelect)['status']

const setAsset = (trackId: number, status: AssetStatus, extra: PgUpdateSetSource<typeof assets> = {}) =>
  db
    .update(assets)
    .set({ status, updatedAt: new Date(), ...extra })
    .where(eq(assets.trackId, trackId))

export async function claim(): Promise<Job | null> {
  const rows = await db.execute<{ id: number }>(sql`
    update ${jobs} set status = 'running', locked_at = now(), attempts = attempts + 1
    where id = (
      select id from ${jobs}
      where status = 'queued' and run_after <= now()
      order by priority, id
      limit 1
      for update skip locked
    )
    returning id`)
  const id = rows[0]?.id
  if (id === undefined) return null
  const [job] = await db.select().from(jobs).where(eq(jobs.id, id))
  return job ?? null
}

async function ensureSource(track: typeof tracks.$inferSelect): Promise<Source> {
  const [existing] = await db.select().from(sources).where(eq(sources.trackId, track.id))
  if (existing) return existing

  // YouTube 곡: 그 영상이 곧 음원. 찾지 않는다. manual이라 매칭 다시 하기(match/refresh.ts)도 건드리지 않는다
  if (track.source === 'youtube') {
    if (!track.videoId) throw new PermanentError('YouTube 곡인데 영상 id가 없음')
    await db
      .insert(sources)
      .values({
        trackId: track.id,
        videoId: track.videoId,
        title: track.title,
        artists: track.artist,
        durationSec: track.durationMs ? Math.round(track.durationMs / 1000) : null,
        score: 100,
        manual: true,
        matcherVersion: MATCHER_VERSION,
      })
      .onConflictDoNothing()
    const [saved] = await db.select().from(sources).where(eq(sources.trackId, track.id))
    if (!saved) throw new Error('failed to save source')
    return saved
  }

  await setAsset(track.id, 'matching')
  const best = await matchTrack(track)
  if (!best) throw new PermanentError('YouTube에서 맞는 곡을 못 찾음 (수동 지정 필요)')
  await db
    .insert(sources)
    .values({
      trackId: track.id,
      videoId: best.candidate.videoId,
      title: best.candidate.title,
      artists: best.candidate.artists.join(', '),
      durationSec: best.candidate.durationSec ?? null,
      channel: best.candidate.channel ?? null,
      score: best.score,
      matcherVersion: MATCHER_VERSION,
    })
    .onConflictDoNothing()
  const [saved] = await db.select().from(sources).where(eq(sources.trackId, track.id))
  if (!saved) throw new Error('failed to save source')
  return saved
}

/** 다운로드 → HLS. 개발 픽스처 스크립트도 같은 함수를 쓴다. */
export async function ingestVideo(videoId: string, trackId: number) {
  await mkdir(join(env.mediaDir, 'tmp'), { recursive: true })
  const tmp = await mkdtemp(join(env.mediaDir, 'tmp', `${trackId}-`))
  try {
    const file = join(tmp, 'source.m4a')
    const dl = await downloadAudio(videoId, file)
    const out = join(tmp, 'hls')
    const hls = await writeHls(new Uint8Array(await Bun.file(file).arrayBuffer()), out)

    await mkdir(tracksDir(), { recursive: true })
    await rm(trackDir(trackId), { recursive: true, force: true })
    await rename(out, trackDir(trackId))
    invalidateTrack(trackId)
    return { dl, hls, sizeBytes: await dirSize(trackDir(trackId)) }
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

async function process(job: Job) {
  const [track] = await db.select().from(tracks).where(eq(tracks.id, job.trackId))
  if (!track) throw new PermanentError('track not found')
  const source = await ensureSource(track)

  await setAsset(track.id, 'downloading')
  const { dl, hls, sizeBytes } = await ingestVideo(source.videoId, track.id)
  await setAsset(track.id, 'ready', {
    sourceCodec: dl.mime,
    durationSec: hls.duration,
    sizeBytes,
    loudnessDb: dl.loudnessDb,
    rev: sql`${assets.rev} + 1`,
    lastAccessAt: new Date(),
    error: null,
  })
  // 재생 화면에서 바로 보이도록 가사도 미리 (실패해도 무시)
  void ensureLyrics(track.id).catch(() => {})
  void evictIfNeeded().catch((e) => console.warn('[cache] evict failed:', e instanceof Error ? e.message : e))
}

async function runJob(job: Job) {
  try {
    await process(job)
    await db.update(jobs).set({ status: 'done', lastError: null }).where(eq(jobs.id, job.id))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const permanent = e instanceof PermanentError || job.attempts >= MAX_ATTEMPTS
    console.error(`[ingest] track ${job.trackId} attempt ${job.attempts} failed: ${msg}`)
    await db
      .update(jobs)
      .set(
        permanent
          ? { status: 'failed', lastError: msg }
          : { status: 'queued', lastError: msg, runAfter: new Date(Date.now() + 30_000 * job.attempts) },
      )
      .where(eq(jobs.id, job.id))
    await setAsset(job.trackId, permanent ? 'failed' : 'pending', { error: msg })
  }
}

/** 작업 하나를 처리한다. 할 일이 없으면 false (테스트·일회성 실행용) */
export async function workOnce(): Promise<boolean> {
  const job = await claim()
  if (!job) return false
  await runJob(job)
  return true
}

export async function startWorker() {
  // 이전 프로세스가 죽으면서 남긴 running 작업 회수 (단일 프로세스 가정)
  await db.update(jobs).set({ status: 'queued', lockedAt: null }).where(eq(jobs.status, 'running'))

  const loop = async () => {
    for (;;) {
      const worked = await workOnce().catch((e) => {
        console.error('[ingest] claim failed:', e instanceof Error ? e.message : e)
        return false
      })
      if (!worked) await Bun.sleep(1000)
    }
  }
  for (let i = 0; i < env.ingestConcurrency; i++) void loop()
  setInterval(() => void evictIfNeeded().catch(() => {}), 60 * 60_000)
  console.log(`[ingest] worker started (concurrency ${env.ingestConcurrency})`)
}
