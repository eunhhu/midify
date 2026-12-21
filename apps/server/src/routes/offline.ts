/**
 * 오프라인 저장 (library/offline.ts). 웹은 받은 파일을 Cache Storage에, 맥 앱은 Application Support에 둔다.
 * 파일은 기기가 직접 보관하므로 HTTP 캐시엔 남기지 않는다 (no-store): 같은 4MB가 브라우저 캐시에 한 번 더 쌓이지 않게
 */
import { Elysia, t } from 'elysia'
import { canReadTrackFile } from '../library/uploads.ts'
import { byteRange } from '../hls/range.ts'
import { identity } from '../identity.ts'
import { offlineFile, offlineTracks } from '../library/offline.ts'
import { denyAnonymous, Id, ItunesIds, num } from './common.ts'

export const offlineRoutes = new Elysia({ prefix: '/api/offline' })
  .use(identity)
  .onBeforeHandle(denyAnonymous)
  /** 곡 키들의 준비 상태. ingest(기본 true)면 아직 서버에 없는 곡을 받기 시작한다 */
  .post('/tracks', ({ user, body }) => offlineTracks(user!, body.itunesIds, body.ingest ?? true), {
    body: t.Object({ itunesIds: ItunesIds, ingest: t.Optional(t.Boolean()) }),
  })
  /**
   * 곡 파일 하나 (m4a). 응답 헤더 x-midify-rev = 이 파일의 음원 버전.
   * 오프라인 저장은 통째로 받고, 맥 앱 재생은 바이트 범위로 스트리밍한다 (AVPlayer는 HLS엔 소리 처리(EQ)를 끼울 수 없어서 곡 파일로 튼다)
   */
  .get(
    '/tracks/:trackId/file',
    async ({ params, status, request, user }) => {
      // 올린 곡은 들을 수 있는 사람만 (library/uploads.ts). 파일 캐시보다 먼저
      if (!(await canReadTrackFile(user!.id, num(params.trackId)))) return status(404, 'not ready')
      const f = await offlineFile(num(params.trackId))
      if (!f) return status(404, 'not ready')
      const size = f.bytes.length
      const headers = { 'content-type': 'audio/mp4', 'cache-control': 'private, no-store', 'x-midify-rev': String(f.rev), 'accept-ranges': 'bytes' }
      const range = byteRange(request.headers.get('range'), size)
      if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
      if (range) {
        return new Response(f.bytes.subarray(range.start, range.end + 1), {
          status: 206,
          headers: { ...headers, 'content-range': `bytes ${range.start}-${range.end}/${size}` },
        })
      }
      return new Response(f.bytes, { headers })
    },
    { params: t.Object({ trackId: Id }) },
  )
