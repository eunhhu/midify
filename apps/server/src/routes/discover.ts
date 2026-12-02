import { identity } from '../identity.ts'
import { Elysia, t } from 'elysia'
import { chart, CHART_COUNTRIES, type ChartCountry } from '../discover/charts.ts'
import { recommend } from '../discover/recommend.ts'
import { listPlaylists, recentTracks } from '../library/library.ts'
import { attachKnown } from '../library/tracks.ts'
import { homeRecommendations } from '../queue/autofill.ts'
import { queueFor } from '../queue/service.ts'
import { searchSongs } from '../sources/itunes.ts'
import { Id, num, denyAnonymous } from './common.ts'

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
  .get('/search', async ({ query, request }) => attachKnown(await searchSongs(query.q, 30, request.signal)), {
    query: t.Object({ q: t.String({ minLength: 1, maxLength: 200 }) }),
  })
  /** 홈 화면을 한 번에: 요청 수를 줄이고, 일부가 실패해도 나머지는 보여준다 */
  .get('/home', async ({ user }) => {
    const [recent, recommendations, top, playlists] = await Promise.all([
      settle(recentTracks(user!, 12), []),
      settle(homeRecommendations(user!, 12), []),
      settle(chart(country(user!.settings.chartCountry), 12, { background: true }), null),
      settle(listPlaylists(user!), []),
    ])
    return { recent, recommendations, chart: top, playlists }
  })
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
