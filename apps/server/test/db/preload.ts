/**
 * DB 통합 테스트 준비: 임시 폴더에 진짜 PostgreSQL(embedded-postgres)을 띄우고 마이그레이션까지 한다.
 * 외부망(iTunes/RSS/LRCLIB)은 가짜로, YouTube는 모듈째 가짜로 바꾼다 → 테스트는 오프라인·결정적으로 돈다.
 * src 모듈은 env를 import 시점에 읽으므로 환경변수를 먼저 정하고 동적 import 한다.
 */
import { afterAll, mock } from 'bun:test'
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startLocalPostgres } from '../../src/db/embedded.ts'
import { downloads, fakeLoudness, fakeRelated, fakeSearchVideos, installFakeNet, LOUDNESS } from './fake-net.ts'

/** 받을 때 응답에 실린 값 (채우기용 fakeLoudness와 달리 실패·호출 기록 없음) */
const LOUDNESS_AT_DOWNLOAD = (videoId: string) => (LOUDNESS.has(videoId) ? LOUDNESS.get(videoId)! : 7.5)

const root = await mkdtemp(join(tmpdir(), 'midify-dbtest-'))
const probe = Bun.serve({ port: 0, fetch: () => new Response() })
const port = probe.port!
probe.stop(true)

const local = await startLocalPostgres({ dir: join(root, 'pg'), port, database: 'midify_test', quiet: true })
process.env.DATABASE_URL = local.url
process.env.MEDIA_DIR = join(root, 'media')
process.env.MEDIA_MAX_GB = '0' // 캐시 정리는 테스트에서 직접 켠다
process.env.DEV_USER = 'local'
process.env.ITUNES_PER_MINUTE = '100000' // 가짜망이라 제한 없음

installFakeNet()

const FIXTURE = resolve(import.meta.dir, '../fixtures/tone-frag.m4a')
const youtube = resolve(import.meta.dir, '../../src/sources/youtube.ts')
mock.module(youtube, () => ({
  VIDEO_ID: /^[A-Za-z0-9_-]{11}$/,
  AUDIO_ITAG: 140,
  // 추천의 비슷한 아티스트(sources/ytmusic.ts)만 이걸 쓴다. 검색·다운로드는 아래 함수째 가짜
  yt: async () => ({ music: { getRelated: async (videoId: string) => fakeRelated(videoId) } }),
  searchVideos: async (q: string) => fakeSearchVideos(q),
  downloadAudio: async (videoId: string, outFile: string) => {
    downloads.push(videoId)
    await copyFile(FIXTURE, outFile)
    return { client: 'FAKE', bytes: (await stat(outFile)).size, mime: 'audio/mp4; codecs="mp4a.40.2"', title: videoId, author: 'fake', loudnessDb: LOUDNESS_AT_DOWNLOAD(videoId) }
  },
  // 음량 평준화 값 채우기(ingest/loudness.ts)용: 음원 없이 값만
  fetchLoudness: async (videoId: string) => fakeLoudness(videoId),
}))

const { runMigrations, pg } = await import('../../src/db/client.ts')
await runMigrations()
// 차트 RSS 재시도 간격: 가짜망이라 기다릴 필요 없음
const { chartFetch } = await import('../../src/discover/charts.ts')
chartFetch.delaysMs = chartFetch.delaysMs.map(() => 0)

afterAll(async () => {
  await pg.end({ timeout: 5 })
  await local.stop()
  await rm(root, { recursive: true, force: true })
})
