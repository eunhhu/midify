/**
 * HLS: 큐 스트림 + 트랙 세그먼트. 네이티브 플레이어가 직접 붙으므로 JSON 래핑 없음.
 * API와 똑같이 로그인한 사람만 (플레이어가 쿠키를 같이 보낸다: 웹은 같은 오리진, 맥 앱은 AVURLAsset 쿠키 옵션)
 */
import { join } from 'node:path'
import { Elysia, t } from 'elysia'
import { env } from '../env.ts'
import { contentType, TRACK_FILE, trackDir } from '../hls/store.ts'
import { QUEUE_ID, renderPlaylist, snapshotById } from '../queue/service.ts'
import { identity } from '../identity.ts'
import { canReadTrackFile } from '../library/uploads.ts'
import { denyAnonymous, Id, num } from './common.ts'

export const hlsRoutes = new Elysia({ prefix: '/hls' })
  .use(identity)
  .onBeforeHandle(denyAnonymous)
  .get(
    '/queue/:queueId/:version/:from/:count/index.m3u8',
    async ({ params, user, status }) => {
      if (!QUEUE_ID.test(params.queueId)) return status(404, 'not found')
      const snap = await snapshotById(params.queueId, user!.id)
      if (!snap) return status(404, 'not found')
      const m3u8 = await renderPlaylist(snap, num(params.version), num(params.from), num(params.count))
      if (m3u8 === null) return status(409, 'queue changed')
      return new Response(m3u8, { headers: { 'content-type': 'application/vnd.apple.mpegurl', 'cache-control': 'private, no-cache' } })
    },
    { params: t.Object({ queueId: t.String(), version: Id, from: Id, count: Id }) },
  )
  .get(
    '/tracks/:trackId/:file',
    async ({ params, query, user, status }) => {
      if (!TRACK_FILE.test(params.file)) return status(404, 'not found')
      // 올린 곡은 들을 수 있는 사람만 (library/uploads.ts). 없는 곡과 똑같이 404
      if (!(await canReadTrackFile(user!.id, num(params.trackId)))) return status(404, 'not found')
      const file = Bun.file(join(trackDir(num(params.trackId)), params.file))
      if (!(await file.exists())) return status(404, 'not found')
      return new Response(file, {
        headers: {
          'content-type': contentType(params.file),
          // ?r=rev 가 붙은 세그먼트는 내용이 절대 안 바뀐다 (재인제스트하면 rev가 바뀜) → 브라우저 영구 캐시.
          // private: 로그인한 사람만 받는 것이라 Cloudflare 같은 공유 캐시에 남기지 않는다
          'cache-control': query.r && !params.file.endsWith('.m3u8') ? 'private, max-age=31536000, immutable' : 'private, no-cache',
        },
      })
    },
    { params: t.Object({ trackId: Id, file: t.String() }), query: t.Object({ r: t.Optional(t.String({ pattern: '^[0-9]{1,6}$' })) }) },
  )
