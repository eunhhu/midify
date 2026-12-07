/**
 * 오프라인 저장 (library/offline.ts). 웹은 받은 파일을 Cache Storage에, 맥 앱은 Application Support에 둔다.
 * 파일은 기기가 직접 보관하므로 HTTP 캐시엔 남기지 않는다 (no-store): 같은 4MB가 브라우저 캐시에 한 번 더 쌓이지 않게
 */
import { Elysia, t } from 'elysia'
import { identity } from '../identity.ts'
import { offlineFile, offlineTracks } from '../library/offline.ts'
import { denyAnonymous, Id, ItunesIds, num } from './common.ts'

export const offlineRoutes = new Elysia({ prefix: '/api/offline' })
  .use(identity)
  .onBeforeHandle(denyAnonymous)
  /** 곡 키들의 준비 상태. ingest(기본 true)면 아직 서버에 없는 곡을 받기 시작한다 */
  .post('/tracks', ({ body }) => offlineTracks(body.itunesIds, body.ingest ?? true), {
    body: t.Object({ itunesIds: ItunesIds, ingest: t.Optional(t.Boolean()) }),
  })
  /** 곡 파일 하나 (m4a). 응답 헤더 x-midify-rev = 이 파일의 음원 버전 */
  .get(
    '/tracks/:trackId/file',
    async ({ params, status }) => {
      const f = await offlineFile(num(params.trackId))
      if (!f) return status(404, 'not ready')
      return new Response(f.bytes, {
        headers: { 'content-type': 'audio/mp4', 'cache-control': 'private, no-store', 'x-midify-rev': String(f.rev) },
      })
    },
    { params: t.Object({ trackId: Id }) },
  )
