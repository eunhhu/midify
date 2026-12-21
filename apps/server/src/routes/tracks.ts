import { identity } from '../identity.ts'
import { eq } from 'drizzle-orm'
import { blockedUploads } from '../library/uploads.ts'
import { Elysia, t } from 'elysia'
import { db } from '../db/client.ts'
import { assets, sources, tracks } from '../db/schema.ts'
import { requeue } from '../ingest/jobs.ts'
import { ensureLyrics } from '../library/lyrics.ts'
import { VIDEO_ID } from '../sources/youtube.ts'
import { Id, num, denyAnonymous, denyNonAdmin } from './common.ts'

export const trackRoutes = new Elysia({ prefix: '/api/tracks' }).use(identity).onBeforeHandle(denyAnonymous)
  .get(
    '/:trackId/lyrics',
    async ({ params, user, status }) =>
      // 못 듣는 올린 곡은 제목·아티스트를 밖(LRCLIB)에 묻지도, 알려 주지도 않는다
      (await blockedUploads(user!.id, [num(params.trackId)])).size ? status(404, 'track not found') : ((await ensureLyrics(num(params.trackId))) ?? status(404, 'track not found')),
    {
      params: t.Object({ trackId: Id }),
    },
  )
  /** 받기에 실패한 곡 다시 받기 (큐 화면의 버튼). 누구나 */
  .post(
    '/:trackId/retry',
    async ({ params }) => {
      const trackId = num(params.trackId)
      // 이미 받아 둔 곡은 그대로: 다시 받으면 그 곡을 듣고 있는 사람의 스트림 주소에서 다른 조각이 나온다
      const [asset] = await db.select({ status: assets.status }).from(assets).where(eq(assets.trackId, trackId))
      if (asset?.status !== 'ready') await requeue(trackId)
      return { ok: true }
    },
    { params: t.Object({ trackId: Id }) },
  )
  /**
   * 매칭이 틀렸을 때 YouTube 영상을 직접 지정 → 재인제스트. 모두가 같이 듣는 음원을 바꾸므로 관리자만
   * (다시 받는 동안 그 곡을 듣고 있던 스트림은 어긋날 수 있다: 지정하는 사람이 고른 때에)
   */
  .put(
    '/:trackId/source',
    async ({ params, body, status }) => {
      // 올린 곡은 YouTube 음원으로 바꾸지 않는다 (올린 파일이 곧 음원)
      const [t] = await db.select({ source: tracks.source }).from(tracks).where(eq(tracks.id, num(params.trackId)))
      if (!t || t.source === 'upload') return status(404, 'not found')
      const row = { trackId: num(params.trackId), videoId: body.videoId, title: '(manual)', artists: '', score: 100, manual: true }
      await db.insert(sources).values(row).onConflictDoUpdate({ target: sources.trackId, set: { ...row, matchedAt: new Date() } })
      await requeue(num(params.trackId))
      return { ok: true }
    },
    { beforeHandle: denyNonAdmin, params: t.Object({ trackId: Id }), body: t.Object({ videoId: t.String({ pattern: VIDEO_ID.source }) }) },
  )
