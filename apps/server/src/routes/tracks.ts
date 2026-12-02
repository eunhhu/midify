import { identity } from '../identity.ts'
import { Elysia, t } from 'elysia'
import { db } from '../db/client.ts'
import { sources } from '../db/schema.ts'
import { requeue } from '../ingest/jobs.ts'
import { ensureLyrics } from '../library/lyrics.ts'
import { VIDEO_ID } from '../sources/youtube.ts'
import { Id, num, denyAnonymous } from './common.ts'

export const trackRoutes = new Elysia({ prefix: '/api/tracks' }).use(identity).onBeforeHandle(denyAnonymous)
  .get('/:trackId/lyrics', async ({ params, status }) => (await ensureLyrics(num(params.trackId))) ?? status(404, 'track not found'), {
    params: t.Object({ trackId: Id }),
  })
  .post(
    '/:trackId/retry',
    async ({ params }) => {
      await requeue(num(params.trackId))
      return { ok: true }
    },
    { params: t.Object({ trackId: Id }) },
  )
  /** 매칭이 틀렸을 때 YouTube 영상을 직접 지정 → 재인제스트 */
  .put(
    '/:trackId/source',
    async ({ params, body }) => {
      const row = { trackId: num(params.trackId), videoId: body.videoId, title: '(manual)', artists: '', score: 100, manual: true }
      await db.insert(sources).values(row).onConflictDoUpdate({ target: sources.trackId, set: { ...row, matchedAt: new Date() } })
      await requeue(num(params.trackId))
      return { ok: true }
    },
    { params: t.Object({ trackId: Id }), body: t.Object({ videoId: t.String({ pattern: VIDEO_ID.source }) }) },
  )
