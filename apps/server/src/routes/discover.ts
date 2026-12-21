import { identity } from '../identity.ts'
import { Elysia, t } from 'elysia'
import { recentUploads } from '../library/uploads.ts'
import { chart, CHART_COUNTRIES, type ChartCountry } from '../discover/charts.ts'
import { recommend } from '../discover/recommend.ts'
import { listPlaylists, recentTracks } from '../library/library.ts'
import { searchTracks } from '../library/search.ts'
import { attachKnown } from '../library/tracks.ts'
import { homeRecommendations } from '../queue/autofill.ts'
import { queueFor } from '../queue/service.ts'
import { albumPage, artistPage, trackLinks } from '../sources/itunes.ts'
import { Id, Key, num, denyAnonymous } from './common.ts'

const settle = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
  try {
    return await p
  } catch (e) {
    console.warn('[home]', e instanceof Error ? e.message : e)
    return fallback
  }
}

const country = (c: string): ChartCountry => ((CHART_COUNTRIES as readonly string[]).includes(c) ? (c as ChartCountry) : 'kr')

export const discoverRoutes = new Elysia({ prefix: '/api' }).use(identity).onBeforeHandle(denyAnonymous)
  /** iTunes 곡 + (설정 '유튜브 소스 사용'이면) YouTube 영상. library/search.ts */
  .get('/search', ({ user, query, request }) => searchTracks(user!, query.q, request.signal), {
    query: t.Object({ q: t.String({ minLength: 1, maxLength: 200 }) }),
  })
  /** 홈 화면을 한 번에: 요청 수를 줄이고, 일부가 실패해도 나머지는 보여준다 */
  .get('/home', async ({ user }) => {
    const [recent, recommendations, top, playlists, uploads] = await Promise.all([
      settle(recentTracks(user!, 12), []),
      settle(homeRecommendations(user!, 12), []),
      settle(chart(country(user!.settings.chartCountry), 12, { background: true }), null),
      settle(listPlaylists(user!), []),
      // 회원이 새로 올린 곡 (공개 + 내 곡): 추천 엔진은 iTunes·YouTube에서 고르므로 올린 곡은 여기로 보여 준다
      settle(recentUploads(user!, 12), []),
    ])
    return { recent, recommendations, chart: top, playlists, uploads }
  })
  /** 아티스트 화면: 인기곡 + 앨범 */
  .get(
    '/artists/:artistId',
    async ({ params, status }) => {
      const id = num(params.artistId)
      const p = await artistPage(id)
      if (!p.songs.length && !p.albums.length) return status(404, 'not found')
      return { artistId: id, name: p.name, songs: await attachKnown(p.songs), albums: p.albums }
    },
    { params: t.Object({ artistId: Id }) },
  )
  /** 앨범 화면: 앨범 정보 + 수록곡 */
  .get(
    '/albums/:collectionId',
    async ({ params, status }) => {
      const p = await albumPage(num(params.collectionId))
      if (!p) return status(404, 'not found')
      return { ...p.album, tracks: await attachKnown(p.songs) }
    },
    { params: t.Object({ collectionId: Id }) },
  )
  /** 곡 → 아티스트·앨범 id (곡 메뉴에서 그 화면으로 갈 때). YouTube 곡(음수 키)은 iTunes 정보가 없다 */
  .get('/links/:itunesId', ({ params }) => {
    const key = num(params.itunesId)
    return key > 0 ? trackLinks(key) : { artistId: null, collectionId: null }
  }, { params: t.Object({ itunesId: Key }) })
  .get('/charts/:country', ({ params }) => chart(country(params.country)), {
    params: t.Object({ country: t.String({ pattern: '^[a-z]{2}$' }) }),
  })
  /** seed 없으면 홈 추천, 있으면 "이 곡 다음에" */
  .get(
    '/recommendations',
    async ({ user, query }) => {
      if (!query.seed) return homeRecommendations(user!, 20)
      const q = await queueFor(user!)
      return recommend(user!, { seeds: [num(query.seed)], exclude: q.trackIds, limit: 20 })
    },
    { query: t.Object({ seed: t.Optional(Id) }) },
  )
