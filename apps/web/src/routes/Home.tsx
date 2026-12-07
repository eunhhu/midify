import { Link } from '@tanstack/solid-router'
import { RouteLink } from '../components/RouteLink.tsx'
import { likedHref, playlistHref } from '../lib/nav.ts'
import Heart from 'lucide-solid/icons/heart'
import Play from 'lucide-solid/icons/play'
import { For, Show } from 'solid-js'
import { Mosaic, warmArt } from '../components/Artwork.tsx'
import { Logo } from '../components/Nav.tsx'
import { SavedSection } from '../components/Offline.tsx'
import { ErrorNote, Shelf, ShelfSkeleton, TrackCard } from '../components/Shelf.tsx'
import { TrackList } from '../components/TrackRow.tsx'
import { api, unwrap } from '../lib/api.ts'
import { COUNTRIES, greeting } from '../lib/format.ts'
import { me } from '../lib/library.ts'
import { offline } from '../lib/net.ts'
import { createQ, queryClient } from '../lib/query.ts'
import { playPlaylist, playTracks } from '../lib/queue.ts'
import { onPrefetch } from '../lib/tabs.ts'
import { playlistMenu, withMenu } from './Library.tsx'

const REASON = { flow: '자주 이어 들음', similar: '비슷한 분위기', artist: '같은 아티스트', chart: '인기' } as const

const homeQuery = () => ({ queryKey: ['home'], queryFn: () => unwrap(api.home.get()), staleTime: 60_000 })

// 옆 탭(검색)에서 밀어 넘어오기 전에 미리
onPrefetch('/', () =>
  void queryClient.prefetchQuery(homeQuery()).then(() => {
    const d = queryClient.getQueryData<Awaited<ReturnType<ReturnType<typeof homeQuery>['queryFn']>>>(['home'])
    if (!d) return
    warmArt([...d.recent.slice(0, 6), ...d.recommendations.slice(0, 6)].map((t) => t.artworkUrl), 400)
    warmArt((d.chart?.entries ?? []).slice(0, 10).map((t) => t.artworkUrl), 120)
  }),
)

export function HomePage() {
  const home = createQ(homeQuery)
  const d = () => home.data
  const ids = (l: { itunesId: number }[]) => l.map((t) => t.itunesId)

  return (
    <div class="flex flex-col gap-9 pb-10" data-tab="/">
      <header class="mt-[calc(-1*var(--safe-top))] bg-gradient-to-b from-violet-500/15 to-transparent px-4 pt-[calc(var(--safe-top)+16px)] pb-2 md:px-8 md:pt-12">
        {/* 모바일엔 사이드바가 없으니 설정(계정·로그아웃·비밀번호)으로 가는 입구를 여기에 */}
        <div class="mb-6 flex items-center justify-between md:hidden">
          <Logo class="!text-[28px]" />
          <Link to="/settings" aria-label="설정" class="grid size-9 place-items-center rounded-full bg-white/[0.1] text-sm font-semibold active:bg-white/[0.18]">
            {(me()?.name ?? '?').slice(0, 1).toUpperCase()}
          </Link>
        </div>
        <p class="text-sm text-dim">{me()?.name ? `${me()!.name}님,` : ''}</p>
        <h1 class="text-[28px] font-bold tracking-tight md:text-4xl">{greeting()}</h1>

        {/* 빠른 바로가기: 좋아요 + 플레이리스트 */}
        <div class="mt-6 grid grid-cols-2 gap-2 lg:grid-cols-4">
          <RouteLink href={likedHref} class="group flex items-center gap-3 overflow-hidden rounded-lg bg-white/[0.06] pr-3 transition-colors hover:bg-white/[0.1]">
            <div class="grid size-14 shrink-0 place-items-center bg-gradient-to-br from-violet-500 to-sky-400">
              <Heart class="size-5 text-white" fill="currentColor" />
            </div>
            <span class="truncate text-sm font-semibold">좋아요한 곡</span>
          </RouteLink>
          <For each={(d()?.playlists ?? []).slice(0, 7)}>
            {(pl) => (
              <RouteLink
                href={playlistHref(pl.id)}
                class="group relative flex items-center gap-3 overflow-hidden rounded-lg bg-white/[0.06] pr-3 transition-colors hover:bg-white/[0.1] active:bg-white/[0.1]"
                {...withMenu(() => playlistMenu(pl), () => pl.name)}
              >
                <Mosaic urls={pl.artwork} class="size-14" rounded="rounded-none" />
                <span class="min-w-0 flex-1 truncate text-sm font-semibold">{pl.name}</span>
                <button
                  class="hidden size-8 shrink-0 place-items-center rounded-full bg-fg text-bg shadow-lg group-hover:grid"
                  onClick={(e) => (e.preventDefault(), e.stopPropagation(), void playPlaylist(pl.id))}
                  aria-label={`${pl.name} 재생`}
                >
                  <Play class="size-3.5 translate-x-px" fill="currentColor" />
                </button>
              </RouteLink>
            )}
          </For>
        </div>
      </header>

      <Show when={home.isError && !d()}>
        <ErrorNote error={home.error} />
      </Show>

      {/* 오프라인이면 홈은 오지 않는다: 뼈대 대신 이 기기에 저장한 곡 */}
      <Show
        when={d()}
        fallback={
          <Show when={offline()} fallback={<For each={[1, 2, 3]}>{() => <ShelfSkeleton />}</For>}>
            <SavedSection class="mt-8 px-2 md:px-6" />
            <p class="px-4 pt-6 text-sm text-faint md:px-8">오프라인이에요. 다시 연결되면 추천과 최근 들은 곡이 돌아와요.</p>
          </Show>
        }
      >
        <Show when={d()!.recent.length}>
          <Shelf title="최근 들은 곡">
            <For each={d()!.recent}>{(t, i) => <TrackCard track={t} onPlay={() => void playTracks(ids(d()!.recent), i())} />}</For>
          </Shelf>
        </Show>

        <Show when={d()!.recommendations.length}>
          <Shelf title="추천" sub="최근 들은 곡과 좋아요로 골랐어요">
            <For each={d()!.recommendations}>
              {(t) => <TrackCard track={t} badge={REASON[t.reason]} onPlay={() => void playTracks([t.itunesId])} />}
            </For>
          </Shelf>
        </Show>

        <Show when={d()!.chart?.entries.length}>
          <section class="@container px-2 md:px-6">
            <div class="mb-2 flex items-end justify-between px-2">
              <h2 class="text-xl font-bold tracking-tight">
                {COUNTRIES[d()!.chart!.country]?.flag} {COUNTRIES[d()!.chart!.country]?.name ?? d()!.chart!.country} 인기 차트
              </h2>
              <Link to="/trending" search={{ country: d()!.chart!.country }} class="shrink-0 text-sm font-medium text-dim hover:text-fg">
                TOP 100
              </Link>
            </div>
            {/* 넓으면 두 단: 1~5위 왼쪽, 6~10위 오른쪽 */}
            <TrackList
              class="gap-x-6 @5xl:columns-2"
              tracks={d()!.chart!.entries}
              ranked
              onPlay={(i) => void playTracks(ids(d()!.chart!.entries), i)}
            />
          </section>
        </Show>

        <Show when={!d()!.recent.length}>
          <div class="mx-4 rounded-2xl border border-line bg-panel p-6 md:mx-8">
            <div class="text-lg font-semibold">처음 오셨네요 👋</div>
            <p class="mt-1 text-sm text-dim">곡을 검색해서 들어보세요. 들을수록 추천이 나에게 맞춰져요.</p>
            <Link to="/search" class="mt-4 inline-block rounded-full bg-fg px-5 py-2 text-sm font-semibold text-bg">
              검색하러 가기
            </Link>
          </div>
        </Show>
      </Show>
    </div>
  )
}
