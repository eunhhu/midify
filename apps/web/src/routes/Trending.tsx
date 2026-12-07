/** 국가별 인기 차트 (Apple Music). 우리끼리의 재생 기록은 사생활이라 집계해서 보여주지 않는다 */
import { useNavigate, useSearch } from '@tanstack/solid-router'
import { keepPreviousData } from '@tanstack/solid-query'
import { createEffect, Show } from 'solid-js'
import { Chips, ErrorNote, PageTitle } from '../components/Shelf.tsx'
import { TrackList, TrackListSkeleton } from '../components/TrackRow.tsx'
import { api, unwrap } from '../lib/api.ts'
import { COUNTRIES } from '../lib/format.ts'
import { me } from '../lib/library.ts'
import { warmArt } from '../components/Artwork.tsx'
import { createQ, queryClient } from '../lib/query.ts'
import { playTracks } from '../lib/queue.ts'
import { onPrefetch } from '../lib/tabs.ts'

/** 마지막으로 본 국가: 다른 탭에 갔다 와도 그대로 (주소에 ?country=가 없을 때) */
let lastCountry: string | undefined

const chartQuery = (country: string) => ({
  queryKey: ['chart', country],
  queryFn: () => unwrap(api.charts({ country }).get()),
  // 빈 차트(서버가 아직 받는 중)는 다시 열면 바로 새로 받아본다
  staleTime: (q: { state: { data?: { entries: unknown[] } } }) => (q.state.data?.entries.length ? 10 * 60_000 : 0),
})

// 옆 탭(검색·보관함)에서 밀어 넘어오기 전에 미리
onPrefetch('/trending', () => {
  const q = chartQuery(lastCountry ?? me()?.settings.chartCountry ?? 'kr')
  void queryClient.prefetchQuery(q).then(() =>
    warmArt((queryClient.getQueryData<Awaited<ReturnType<typeof q.queryFn>>>(q.queryKey)?.entries ?? []).slice(0, 12).map((t) => t.artworkUrl), 120),
  )
})

export function TrendingPage() {
  const search = useSearch({ from: '/trending' })
  const navigate = useNavigate({ from: '/trending' })
  const country = () => search().country ?? lastCountry ?? me()?.settings.chartCountry ?? 'kr'
  createEffect(() => {
    const c = search().country
    if (c) lastCountry = c
  })

  const chart = createQ(() => ({ ...chartQuery(country()), placeholderData: keepPreviousData }))

  return (
    <div class="pb-10" data-tab="/trending">
      <PageTitle sub="Apple Music 국가별 많이 재생된 곡">트렌딩</PageTitle>
      <div class="flex flex-col gap-3 px-4 md:px-8">
        <Chips
          value={country()}
          options={Object.entries(COUNTRIES).map(([c, v]) => ({ value: c, label: `${v.flag} ${v.name}` }))}
          onChange={(v) => void navigate({ search: { country: v }, replace: true })}
        />
      </div>

      <div class="mt-4 px-2 md:px-6">
        <Show when={!chart.isError} fallback={<ErrorNote error={chart.error} />}>
          <Show when={chart.data} fallback={<TrackListSkeleton />}>
            <Show when={chart.data!.entries.length} fallback={<p class="px-4 pt-10 text-center text-dim">차트를 불러오지 못했어요. 잠시 후 다시 열어주세요</p>}>
              <div class={chart.isPlaceholderData ? 'opacity-60' : ''}>
                <TrackList
                  tracks={chart.data!.entries}
                  ranked
                  meta={(t) => (t as { genre?: string | null }).genre ?? ''}
                  onPlay={(i) => void playTracks(chart.data!.entries.map((e) => e.itunesId), i)}
                />
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  )
}
